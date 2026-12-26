use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::{Manager, RunEvent, State};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const PREFERRED_PORT: u16 = 4000;
/// The daemon waits up to its stop timeout (30 s) for Java servers; leave headroom on top.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(45);
const DEV_DAEMON_URL: &str = "http://localhost:4000";
const MAX_DAEMON_LOG_BYTES: u64 = 10 * 1024 * 1024;

/// Poison-safe mutex accessor so a single panic cannot brick IPC commands or shutdown.
fn lock_state<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Validates an external URL strictly before passing it to the OS launcher.
fn is_safe_http_url(url: &str) -> bool {
  let rest = if let Some(stripped) = url.strip_prefix("https://") {
    stripped
  } else if let Some(stripped) = url.strip_prefix("http://") {
    stripped
  } else {
    return false;
  };
  if rest.is_empty() || url.len() > 2048 {
    return false;
  }
  if url
    .chars()
    .any(|ch| ch.is_control() || ch.is_whitespace() || matches!(ch, '"' | '\'' | '\\' | '<' | '>' | '`'))
  {
    return false;
  }
  let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
  let authority = &rest[..authority_end];
  // Reject empty host or embedded userinfo credentials.
  if authority.is_empty() || authority.contains('@') {
    return false;
  }
  true
}

/// 256 random bits as hex; shared only with the sidecar and the UI of this run.
fn generate_api_token() -> Result<String, String> {
  let mut bytes = [0u8; 32];
  getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
  Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[derive(Default)]
struct DaemonState {
  url: Mutex<Option<String>>,
  api_token: Mutex<Option<String>>,
  start_error: Mutex<Option<String>>,
  log_dir: Mutex<Option<PathBuf>>,
  child: Mutex<Option<CommandChild>>,
  terminated: Mutex<Option<Receiver<()>>>,
  shutting_down: AtomicBool,
}

/// Prefers the default port and falls back to any free one when it is taken.
fn pick_port() -> u16 {
  if TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).is_ok() {
    return PREFERRED_PORT;
  }
  TcpListener::bind(("127.0.0.1", 0))
    .ok()
    .and_then(|listener| listener.local_addr().ok())
    .map(|addr| addr.port())
    .unwrap_or(PREFERRED_PORT)
}

fn rotate_daemon_log(log_path: &PathBuf) {
  let prev_path = log_path.with_file_name("daemon.log.prev");
  if log_path.exists() {
    let _ = fs::remove_file(&prev_path);
    let _ = fs::rename(log_path, &prev_path);
  }
}

fn start_daemon(app: &tauri::AppHandle) -> Result<(), String> {
  let state = app.state::<DaemonState>();

  let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
  fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
  *lock_state(&state.log_dir) = Some(log_dir.clone());

  // `tauri dev` uses the daemon started by `npm run dev:daemon`, not the bundled sidecar.
  if cfg!(debug_assertions) {
    let url = std::env::var("VITE_DAEMON_URL").unwrap_or_else(|_| DEV_DAEMON_URL.to_string());
    *lock_state(&state.url) = Some(url);
    return Ok(());
  }

  let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  let instance_dir = data_dir.join("instances").join("default");
  let assets_dir = app
    .path()
    .resource_dir()
    .map_err(|e| e.to_string())?
    .join("bridge");
  let games_dir = data_dir.join("games");
  fs::create_dir_all(&games_dir).map_err(|e| e.to_string())?;
  let locales_dir = data_dir.join("locales");
  fs::create_dir_all(&locales_dir).map_err(|e| e.to_string())?;
  let port = pick_port();
  let api_token = generate_api_token()?;

  let (mut rx, child) = app
    .shell()
    .sidecar("hosty-daemon")
    .map_err(|e| e.to_string())?
    .env("NODE_ENV", "production")
    .env("MC_NEXUS_PORT", port.to_string())
    .env("MC_NEXUS_HOST", "127.0.0.1")
    .env("MC_NEXUS_INSTANCE_DIR", instance_dir.to_string_lossy().to_string())
    .env("MC_NEXUS_ASSETS_DIR", assets_dir.to_string_lossy().to_string())
    .env("MC_NEXUS_GAMES_DIR", games_dir.to_string_lossy().to_string())
    .env("MC_NEXUS_LOCALES_DIR", locales_dir.to_string_lossy().to_string())
    .env("MC_NEXUS_PARENT_SUPERVISED", "1")
    .env("MC_NEXUS_API_TOKEN", api_token.clone())
    .spawn()
    .map_err(|e| e.to_string())?;

  *lock_state(&state.url) = Some(format!("http://127.0.0.1:{port}"));
  *lock_state(&state.api_token) = Some(api_token);
  *lock_state(&state.child) = Some(child);

  let (terminated_tx, terminated_rx) = mpsc::channel::<()>();
  *lock_state(&state.terminated) = Some(terminated_rx);

  let log_path = log_dir.join("daemon.log");
  rotate_daemon_log(&log_path);
  let app_handle = app.clone();
  tauri::async_runtime::spawn(async move {
    let mut written: u64 = 0;
    let mut log_file = OpenOptions::new()
      .create(true)
      .write(true)
      .truncate(true)
      .open(&log_path)
      .ok();
    while let Some(event) = rx.recv().await {
      match event {
        CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
          if log_file.is_some() {
            if written >= MAX_DAEMON_LOG_BYTES {
              drop(log_file.take());
              rotate_daemon_log(&log_path);
              log_file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&log_path)
                .ok();
              written = 0;
            }
            if let Some(active) = log_file.as_mut() {
              let _ = active.write_all(&line);
              let _ = active.write_all(b"\n");
              written = written.saturating_add(line.len() as u64 + 1);
            }
          }
        }
        CommandEvent::Error(message) => {
          if let Some(file) = log_file.as_mut() {
            let _ = writeln!(file, "[sidecar error] {message}");
          }
        }
        CommandEvent::Terminated(payload) => {
          if let Some(file) = log_file.as_mut() {
            let _ = writeln!(file, "[sidecar exited] code={:?}", payload.code);
          }
          let state = app_handle.state::<DaemonState>();
          if !state.shutting_down.load(Ordering::SeqCst) {
            let mut err_slot = lock_state(&state.start_error);
            if err_slot.is_none() {
              *err_slot = Some(format!("Daemon exited unexpectedly (code {:?})", payload.code));
            }
          }
          let _ = terminated_tx.send(());
          break;
        }
        _ => {}
      }
    }
  });

  Ok(())
}

#[tauri::command]
fn get_daemon_url(state: State<'_, DaemonState>) -> Result<String, String> {
  if let Some(error) = lock_state(&state.start_error).clone() {
    return Err(error);
  }
  lock_state(&state.url)
    .clone()
    .ok_or_else(|| "Daemon has not been started".to_string())
}

/// Empty in `tauri dev`, where the daemon is started by hand without authentication.
#[tauri::command]
fn get_daemon_token(state: State<'_, DaemonState>) -> String {
  lock_state(&state.api_token).clone().unwrap_or_default()
}

/// Opens an http(s) link in the user's default browser (webview links with target=_blank do nothing).
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
  if !is_safe_http_url(&url) {
    return Err("Only safe http(s) links can be opened".to_string());
  }

  #[cfg(target_os = "windows")]
  let result = std::process::Command::new("rundll32")
    .args(["url.dll,FileProtocolHandler", &url])
    .spawn();
  #[cfg(target_os = "macos")]
  let result = std::process::Command::new("open").arg(&url).spawn();
  #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
  let result = std::process::Command::new("xdg-open").arg(&url).spawn();

  result.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_daemon_logs(state: State<'_, DaemonState>) -> Result<(), String> {
  let dir = lock_state(&state.log_dir)
    .clone()
    .ok_or_else(|| "Log directory is not available".to_string())?;

  #[cfg(target_os = "windows")]
  let opener = "explorer";
  #[cfg(target_os = "macos")]
  let opener = "open";
  #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
  let opener = "xdg-open";

  std::process::Command::new(opener)
    .arg(dir)
    .spawn()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Asks the daemon to stop its game servers gracefully, then terminates it and exits the app.
fn shutdown_daemon_and_exit(app: &tauri::AppHandle, api: &tauri::ExitRequestApi) {
  let state = app.state::<DaemonState>();
  if state.shutting_down.swap(true, Ordering::SeqCst) {
    return;
  }

  let child = lock_state(&state.child).take();
  let terminated = lock_state(&state.terminated).take();
  let Some(mut child) = child else {
    return;
  };

  api.prevent_exit();
  for window in app.webview_windows().values() {
    let _ = window.hide();
  }
  let _ = child.write(b"shutdown\n");

  let handle = app.clone();
  std::thread::spawn(move || {
    let exited_cleanly = terminated
      .map(|rx| rx.recv_timeout(SHUTDOWN_GRACE).is_ok())
      .unwrap_or(false);
    if !exited_cleanly {
      #[cfg(target_os = "windows")]
      {
        let pid = child.pid();
        let _ = std::process::Command::new("taskkill")
          .args(["/pid", &pid.to_string(), "/T", "/F"])
          .status();
      }
      let _ = child.kill();
    }
    handle.exit(0);
  });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default();

  #[cfg(desktop)]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
    if let Some(window) = app.get_webview_window("main") {
      let _ = window.unminimize();
      let _ = window.show();
      let _ = window.set_focus();
    }
  }));

  builder
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_dialog::init())
    .manage(DaemonState::default())
    .invoke_handler(tauri::generate_handler![get_daemon_url, get_daemon_token, open_daemon_logs, open_external])
    .setup(|app| {
      #[cfg(desktop)]
      {
        app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
        app.handle().plugin(tauri_plugin_process::init())?;
        // Settings > General > "Start Hosty with Windows" (registry Run key on Windows).
        app.handle().plugin(tauri_plugin_autostart::init(
          tauri_plugin_autostart::MacosLauncher::LaunchAgent,
          None,
        ))?;
      }

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      if let Err(error) = start_daemon(app.handle()) {
        log::error!("failed to start daemon: {error}");
        *lock_state(&app.state::<DaemonState>().start_error) = Some(error);
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if let RunEvent::ExitRequested { api, .. } = &event {
        shutdown_daemon_and_exit(app, api);
      }
    });
}
