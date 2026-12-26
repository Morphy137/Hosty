import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import AdmZip from 'adm-zip';
import { DaemonError } from '../errors';
import { killProcessTree } from '../core/ProcessSupervisor';
import { downloadFile, type ProvisionHooks } from './download';

const STEAMCMD_URL_WINDOWS = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip';
const STEAMCMD_URL_LINUX = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';
const BRANCH_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SYMLINK_MODE = 0o120000;
const FILE_TYPE_MASK = 0o170000;

export interface SteamCmdInstallOptions {
  appId: number;
  /** Optional beta branch name (e.g. `unstable`); omitted for the public branch. */
  branch?: string;
  installDir: string;
  /** Where SteamCMD itself is stored; shared by all installs. */
  toolsDir: string;
}

/** Arguments for an anonymous `app_update`. Exported for tests. */
export function buildSteamCmdArgs(options: Pick<SteamCmdInstallOptions, 'appId' | 'branch' | 'installDir'>): string[] {
  const update = ['+app_update', String(options.appId)];
  if (options.branch && options.branch !== 'stable') {
    if (!BRANCH_PATTERN.test(options.branch)) {
      throw new DaemonError('INVALID_PAYLOAD', `Invalid Steam branch name: "${options.branch}".`);
    }
    update.push('-beta', options.branch);
  }
  update.push('validate');
  return ['+force_install_dir', options.installDir, '+login', 'anonymous', ...update, '+quit'];
}

const assertSafeZipEntries = (zip: AdmZip, targetDir: string): void => {
  const base = path.resolve(targetDir);
  for (const entry of zip.getEntries()) {
    const name = entry.entryName;
    if (name.includes('\0') || /^[a-zA-Z]:/.test(name) || name.startsWith('/') || name.startsWith('\\')) {
      throw new DaemonError('UPSTREAM_ERROR', `Unsafe path in SteamCMD archive: ${name}`);
    }
    const mode = (entry.header.attr >>> 16) & FILE_TYPE_MASK;
    if (mode === SYMLINK_MODE) {
      throw new DaemonError('UPSTREAM_ERROR', `SteamCMD archive contains a symlink entry: ${name}`);
    }
    const resolved = path.resolve(base, name);
    const relative = path.relative(base, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new DaemonError('UPSTREAM_ERROR', `SteamCMD archive entry escapes target directory: ${name}`);
    }
  }
};

async function ensureSteamCmd(toolsDir: string, hooks: ProvisionHooks): Promise<string> {
  const isWindows = process.platform === 'win32';
  const executable = path.join(toolsDir, isWindows ? 'steamcmd.exe' : 'steamcmd.sh');
  if (fs.existsSync(executable)) return executable;

  if (process.platform === 'darwin') {
    throw new DaemonError('INVALID_PAYLOAD', 'Automatic SteamCMD setup is not available on macOS yet.');
  }

  fs.mkdirSync(toolsDir, { recursive: true });
  hooks.onLog('[Provisioner] Downloading SteamCMD...');
  const archive = path.join(toolsDir, isWindows ? 'steamcmd.zip' : 'steamcmd.tar.gz');
  try {
    await downloadFile(isWindows ? STEAMCMD_URL_WINDOWS : STEAMCMD_URL_LINUX, archive, hooks);

    if (isWindows) {
      const zip = new AdmZip(archive);
      assertSafeZipEntries(zip, toolsDir);
      zip.extractAllTo(toolsDir, true);
    } else {
      await new Promise<void>((resolve, reject) => {
        const tar = spawn('tar', ['-xzf', archive, '-C', toolsDir]);
        tar.on('error', reject);
        tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`))));
      });
    }
  } finally {
    fs.rmSync(archive, { force: true });
  }
  return executable;
}

function runSteamCmdOnce(
  steamcmd: string,
  args: string[],
  toolsDir: string,
  hooks: ProvisionHooks
): Promise<number | null> {
  if (hooks.signal?.aborted) {
    return Promise.reject(new DaemonError('INSTALL_CANCELLED', 'Installation cancelled.'));
  }

  return new Promise<number | null>((resolve, reject) => {
    const child = spawn(steamcmd, args, { cwd: toolsDir, detached: process.platform !== 'win32' });
    let settled = false;

    const forward = (stream: NodeJS.ReadableStream) => {
      let pending = '';
      if ('setEncoding' in stream && typeof stream.setEncoding === 'function') {
        stream.setEncoding('utf8');
      }
      stream.on('data', (chunk: Buffer | string) => {
        pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const lines = pending.split(/\r?\n|\r/);
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) hooks.onLog(`[SteamCMD] ${line}`);
      });
      stream.on('end', () => {
        if (pending.trim()) hooks.onLog(`[SteamCMD] ${pending}`);
        pending = '';
      });
    };
    forward(child.stdout);
    forward(child.stderr);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      reject(new DaemonError('INSTALL_CANCELLED', 'Installation cancelled.'));
    };

    const cleanup = () => {
      hooks.signal?.removeEventListener('abort', onAbort);
    };

    hooks.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(new DaemonError('INTERNAL_ERROR', `Could not run SteamCMD: ${error.message}`));
    });
    child.on('close', (code) => {
      cleanup();
      if (settled) return;
      if (hooks.signal?.aborted) {
        settled = true;
        reject(new DaemonError('INSTALL_CANCELLED', 'Installation cancelled.'));
        return;
      }
      settled = true;
      resolve(code);
    });
  });
}

/** Installs or updates a Steam dedicated server into `installDir` using an anonymous login. */
export async function installWithSteamCmd(options: SteamCmdInstallOptions, hooks: ProvisionHooks): Promise<void> {
  // Validate arguments early before downloading SteamCMD.
  const args = buildSteamCmdArgs(options);

  hooks.onPhase?.('download');
  const steamcmd = await ensureSteamCmd(options.toolsDir, hooks);

  fs.mkdirSync(options.installDir, { recursive: true });
  hooks.onPhase?.('install');
  hooks.onLog(`[Provisioner] Installing Steam app ${options.appId} (this can take a long time)...`);

  let code = await runSteamCmdOnce(steamcmd, args, options.toolsDir, hooks);
  // SteamCMD exits with 7 after its first self-update on some systems; one automatic rerun finishes the install.
  if (code === 7 && !hooks.signal?.aborted) {
    hooks.onLog('[Provisioner] SteamCMD updated itself (exit code 7); retrying installation once...');
    code = await runSteamCmdOnce(steamcmd, args, options.toolsDir, hooks);
  }
  if (code !== 0) {
    throw new DaemonError('INTERNAL_ERROR', `SteamCMD exited with code ${code}.`);
  }

  hooks.onPhase?.('configure');
}
