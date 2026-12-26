import i18n from '../i18n';
import { getDaemonHttpUrl, getDaemonToken, withDaemonToken } from '../config/daemon';
import type {
  NetworkInfo,
  PlayerListState,
  BackupInfo,
  CatalogFilters,
  ModFacets,
  ModSearchHit,
  ModVersionInfo,
  ConfigEntry,
  ConfigPayload,
  ModConfigFile,
  DaemonErrorPayload,
  HealthResponse,
  InstanceInfo,
  InstancesResponse,
  ModFileInfo,
  InstanceSettings,
  GameDriverSummary,
  InstallFileInfo,
  FolderInspection,
  ConfigFileInfo,
  CatalogPack,
  GamePackInfo,
  ProvisionJobState
} from '../types/daemon';
import { toConfigPayload } from '../utils/configEntries';

export const UNKNOWN_ERROR_CODE = 'UNKNOWN';
export const NETWORK_ERROR_CODE = 'NETWORK_ERROR';
const NETWORK_ERROR_STATUS = 0;

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

/** Typed error raised for any failed daemon REST call. */
export class DaemonApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'DaemonApiError';
    this.code = code;
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function extractErrorPayload(body: unknown): DaemonErrorPayload | null {
  if (!isRecord(body) || !isRecord(body.error)) return null;
  const { code, message } = body.error;
  if (typeof code !== 'string') return null;
  return { code, message: typeof message === 'string' ? message : '' };
}

function parseJsonSafely(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Builds a DaemonApiError from a non-2xx response body `{ error: { code, message } }`. */
export async function parseErrorResponse(response: Response): Promise<DaemonApiError> {
  const body = parseJsonSafely(await response.text());
  const payload = extractErrorPayload(body);
  if (!payload) {
    return new DaemonApiError(UNKNOWN_ERROR_CODE, response.statusText, response.status);
  }
  return new DaemonApiError(payload.code, payload.message, response.status);
}

/** Normalizes any thrown value into a displayable `{ code, message }` payload. */
export function toErrorPayload(error: unknown): DaemonErrorPayload {
  if (error instanceof DaemonApiError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: UNKNOWN_ERROR_CODE, message: error.message };
  return { code: UNKNOWN_ERROR_CODE, message: String(error) };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    const token = getDaemonToken();
    const headers = new Headers(init?.headers);
    if (token) headers.set('x-hosty-token', token);
    response = await fetch(`${getDaemonHttpUrl()}${path}`, { ...init, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DaemonApiError(NETWORK_ERROR_CODE, message, NETWORK_ERROR_STATUS);
  }

  if (!response.ok) throw await parseErrorResponse(response);

  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
}

function deleteRequest<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE' });
}

/** App-wide defaults for new servers (Settings > Servers). */
export interface AppSettings {
  defaultMemoryMb: number | null;
  defaultJavaPath: string;
  defaultAutostart: boolean;
}

export type AppFolderId = 'instances' | 'games' | 'locales';

export interface AppSettingsResponse {
  settings: AppSettings;
  folders: Record<AppFolderId, string>;
}

export function fetchAppSettings(): Promise<AppSettingsResponse> {
  return request<AppSettingsResponse>('/api/settings');
}

export function updateAppSettings(patch: Partial<AppSettings>): Promise<AppSettingsResponse> {
  return request<AppSettingsResponse>('/api/settings', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) });
}

export function openAppFolder(id: AppFolderId): Promise<{ ok: boolean; dir: string }> {
  return postJson<{ ok: boolean; dir: string }>(`/api/settings/folders/${id}/open`, {});
}

export function fetchNetworkInfo(): Promise<NetworkInfo> {
  return request<NetworkInfo>('/api/system/network');
}

export function openFirewall(instanceId: string): Promise<{ ok: boolean; port: number }> {
  return postJson<{ ok: boolean; port: number }>(`/api/instances/${encodeURIComponent(instanceId)}/firewall`, {});
}

export function fetchBackups(instanceId: string): Promise<{ backups: BackupInfo[] }> {
  return request<{ backups: BackupInfo[] }>(`/api/instances/${encodeURIComponent(instanceId)}/backups`);
}

export function createBackup(instanceId: string): Promise<{ ok: boolean; backup: BackupInfo }> {
  return postJson<{ ok: boolean; backup: BackupInfo }>(`/api/instances/${encodeURIComponent(instanceId)}/backups`, {});
}

export function restoreBackup(instanceId: string, name: string): Promise<{ ok: boolean }> {
  return postJson<{ ok: boolean }>(
    `/api/instances/${encodeURIComponent(instanceId)}/backups/${encodeURIComponent(name)}/restore`,
    {}
  );
}

export function deleteBackup(instanceId: string, name: string): Promise<{ ok: boolean }> {
  return deleteRequest<{ ok: boolean }>(
    `/api/instances/${encodeURIComponent(instanceId)}/backups/${encodeURIComponent(name)}`
  );
}

export async function fetchConsoleBuffer(instanceId: string): Promise<string[]> {
  const result = await request<{ lines: string[] }>(`/api/instances/${encodeURIComponent(instanceId)}/console`);
  return Array.isArray(result?.lines) ? result.lines : [];
}

export function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/api/health');
}

// Instances
export function fetchInstances(): Promise<InstancesResponse> {
  return request<InstancesResponse>('/api/instances');
}

export async function selectInstance(id: string): Promise<void> {
  await postJson<unknown>('/api/instances/select', { id });
}

export function createInstance(
  id: string,
  name?: string,
  settings?: Partial<InstanceSettings>
): Promise<{ ok: boolean; instance: InstanceInfo }> {
  return postJson<{ ok: boolean; instance: InstanceInfo }>('/api/instances/create', { id, name, settings });
}

export function fetchSupportedGames(): Promise<{ games: GameDriverSummary[] }> {
  return request<{ games: GameDriverSummary[] }>('/api/games');
}

/** Whether a TCP port is already bound on this machine. */
export async function isPortInUse(port: number): Promise<boolean> {
  const response = await request<{ port: number; inUse: boolean }>(`/api/system/ports/${port}`);
  return response.inUse;
}

/** Shows the server folder in the file manager of the machine running the daemon. */
export function openInstanceFolder(id: string): Promise<{ ok: boolean; dir: string }> {
  return postJson<{ ok: boolean; dir: string }>(`/api/instances/${encodeURIComponent(id)}/open-folder`, {});
}

/** Identifies the game and loader of an existing server folder. */
export function inspectFolder(folderPath: string, gameId?: string): Promise<FolderInspection> {
  return postJson<FolderInspection>('/api/instances/inspect-folder', { path: folderPath, gameId });
}

// Generic config files (declared by the game's driver)
export function fetchConfigFiles(): Promise<ConfigFileInfo[]> {
  return request<ConfigFileInfo[]>('/api/config-files');
}

export function fetchConfigEntries(filePath: string): Promise<ConfigEntry[]> {
  return request<ConfigEntry[]>(`/api/config-files/entries?path=${encodeURIComponent(filePath)}`);
}

export async function saveConfigEntries(filePath: string, entries: ConfigEntry[]): Promise<void> {
  await postJson<unknown>(`/api/config-files/entries?path=${encodeURIComponent(filePath)}`, toConfigPayload(entries));
}

/** Starts the SteamCMD installation of a Steam-based game for an existing instance. */
export function provisionInstance(id: string): Promise<InstallStarted> {
  return postJson<InstallStarted>(`/api/instances/${encodeURIComponent(id)}/provision`, {});
}

// Game packs
export function fetchGamePacks(): Promise<{ gamesDir: string; packs: GamePackInfo[] }> {
  return request<{ gamesDir: string; packs: GamePackInfo[] }>('/api/game-packs');
}

export function reloadGamePacks(): Promise<{ gamesDir: string; packs: GamePackInfo[] }> {
  return postJson<{ gamesDir: string; packs: GamePackInfo[] }>('/api/game-packs/reload', {});
}

export function trustGamePack(packId: string): Promise<{ ok: boolean; packs: GamePackInfo[] }> {
  return postJson<{ ok: boolean; packs: GamePackInfo[] }>(`/api/game-packs/${encodeURIComponent(packId)}/trust`, {});
}

export function openGamePacksFolder(): Promise<{ ok: boolean }> {
  return postJson<{ ok: boolean }>('/api/game-packs/open-folder', {});
}

export function createGamePackFromTemplate(
  id: string,
  name?: string
): Promise<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }> {
  return postJson<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }>('/api/game-packs/from-template', {
    id,
    name
  });
}

export function installGamePack(sourcePath: string): Promise<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }> {
  return postJson<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }>('/api/game-packs/install', {
    path: sourcePath
  });
}

export function setGamePackEnabled(
  packId: string,
  enabled: boolean
): Promise<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }> {
  return postJson<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }>(
    `/api/game-packs/${encodeURIComponent(packId)}/enabled`,
    { enabled }
  );
}

export function uninstallGamePack(packId: string): Promise<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }> {
  return deleteRequest<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }>(
    `/api/game-packs/${encodeURIComponent(packId)}`
  );
}

function catalogFilterParams(filters?: CatalogFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (!filters) return params;
  if (filters.sort) params.set('sort', filters.sort);
  if (filters.environment) params.set('environment', filters.environment);
  if (filters.categories.length > 0) params.set('categories', filters.categories.join(','));
  // 'instance' = the server's own loader / version, which is what the daemon assumes when omitted.
  if (filters.loader !== 'instance') params.set('loader', filters.loader);
  if (filters.gameVersion !== 'instance') params.set('gameVersion', filters.gameVersion);
  return params;
}

export function fetchCatalogFacets(
  instanceId: string,
  sourceId: string
): Promise<ModFacets & { instance: { loader: string | null; gameVersion: string | null } }> {
  const params = new URLSearchParams({ source: sourceId });
  return request(`/api/instances/${encodeURIComponent(instanceId)}/mods/facets?${params.toString()}`);
}

export function searchCatalogMods(
  instanceId: string,
  sourceId: string,
  query: string,
  offset = 0,
  filters?: CatalogFilters
): Promise<{ hits: ModSearchHit[]; total: number; offset: number }> {
  const params = catalogFilterParams(filters);
  params.set('source', sourceId);
  params.set('q', query);
  params.set('offset', String(offset));
  return request<{ hits: ModSearchHit[]; total: number; offset: number }>(
    `/api/instances/${encodeURIComponent(instanceId)}/mods/search?${params.toString()}`
  );
}

export async function fetchCatalogVersions(
  instanceId: string,
  sourceId: string,
  projectId: string,
  filters?: CatalogFilters
): Promise<ModVersionInfo[]> {
  const params = catalogFilterParams(filters);
  params.delete('sort');
  params.delete('categories');
  params.delete('environment');
  params.set('source', sourceId);
  params.set('project', projectId);
  const result = await request<{ versions: ModVersionInfo[] }>(
    `/api/instances/${encodeURIComponent(instanceId)}/mods/versions?${params.toString()}`
  );
  return result.versions;
}

/** Catalog images go through the daemon (the app's CSP does not allow third-party image hosts). */
export function getCatalogIconUrl(instanceId: string, sourceId: string, imageUrl: string): string {
  const params = new URLSearchParams({ source: sourceId, url: imageUrl });
  return withDaemonToken(
    `${getDaemonHttpUrl()}/api/instances/${encodeURIComponent(instanceId)}/mods/icon?${params.toString()}`
  );
}

export function installCatalogMod(
  instanceId: string,
  sourceId: string,
  projectId: string,
  versionId?: string
): Promise<{ ok: boolean; filename: string; restartRequired: boolean }> {
  return postJson<{ ok: boolean; filename: string; restartRequired: boolean }>(
    `/api/instances/${encodeURIComponent(instanceId)}/mods/install`,
    { source: sourceId, projectId, versionId }
  );
}

export function fetchCatalog(): Promise<{ url: string; packs: CatalogPack[] }> {
  return request<{ url: string; packs: CatalogPack[] }>('/api/catalog');
}

export function installCatalogPack(id: string): Promise<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }> {
  return postJson<{ ok: boolean; gamesDir: string; packs: GamePackInfo[] }>('/api/catalog/install', { id });
}

export function fetchGamePackManifest(packId: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/game-packs/${encodeURIComponent(packId)}/manifest`);
}

export interface LocaleInfo {
  code: string;
  name: string;
}

export function fetchLocales(): Promise<{ localesDir: string; locales: LocaleInfo[] }> {
  return request<{ localesDir: string; locales: LocaleInfo[] }>('/api/locales');
}

export function fetchLocale(code: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/locales/${encodeURIComponent(code)}`);
}

/** An image shipped inside a game pack (dimension icons, ...). */
export function getGameFileUrl(gameId: string, relativePath: string): string {
  return withDaemonToken(
    `${getDaemonHttpUrl()}/api/games/${encodeURIComponent(gameId)}/files?path=${encodeURIComponent(relativePath)}`
  );
}

export function getGameLogoUrl(gameId: string): string {
  return withDaemonToken(`${getDaemonHttpUrl()}/api/games/${encodeURIComponent(gameId)}/logo`);
}

export function importInstance(
  folderPath: string,
  name?: string,
  gameId?: string
): Promise<{ ok: boolean; instance: InstanceInfo }> {
  return postJson<{ ok: boolean; instance: InstanceInfo }>('/api/instances/import', {
    path: folderPath,
    name,
    gameId
  });
}

export function fetchInstanceSettings(id: string): Promise<InstanceInfo> {
  return request<InstanceInfo>(`/api/instances/${encodeURIComponent(id)}/settings`);
}

export function deleteInstance(id: string): Promise<{ ok: boolean; keptFiles: boolean }> {
  return deleteRequest<{ ok: boolean; keptFiles: boolean }>(`/api/instances/${encodeURIComponent(id)}`);
}

export function updateInstanceSettings(
  id: string,
  settings: Partial<InstanceSettings>
): Promise<{ ok: boolean; instance: InstanceInfo }> {
  return postJson<{ ok: boolean; instance: InstanceInfo }>(
    `/api/instances/${encodeURIComponent(id)}/settings`,
    settings
  );
}

export function restartInstance(id: string): Promise<{ ok: boolean }> {
  return postJson<{ ok: boolean }>(`/api/instances/${encodeURIComponent(id)}/restart`, {});
}

/** `gameIcon`: whether the game's own icon file was written too (`unsupported` = the game has none). */
export function uploadInstanceIcon(
  id: string,
  imageBase64: string
): Promise<{ ok: boolean; gameIcon: 'written' | 'unsupported' | 'wrong-size' }> {
  return postJson<{ ok: boolean; gameIcon: 'written' | 'unsupported' | 'wrong-size' }>(
    `/api/instances/${encodeURIComponent(id)}/icon`,
    { imageBase64 }
  );
}

export function deleteInstanceIcon(id: string): Promise<{ ok: boolean }> {
  return deleteRequest<{ ok: boolean }>(`/api/instances/${encodeURIComponent(id)}/icon`);
}

export function installInstanceBridge(id: string): Promise<{ ok: boolean; serverRunning: boolean }> {
  return postJson<{ ok: boolean; serverRunning: boolean }>(`/api/instances/${encodeURIComponent(id)}/bridge/install`, {});
}

export function removeInstanceBridge(id: string): Promise<{ ok: boolean; removed: number }> {
  return deleteRequest<{ ok: boolean; removed: number }>(`/api/instances/${encodeURIComponent(id)}/bridge`);
}

/** `version` (the instance's `iconVersion`) makes the URL change when the icon changes, defeating the image cache. */
// Player lists (whitelist, operators, bans...)
export async function fetchPlayerLists(id: string): Promise<PlayerListState[]> {
  const result = await request<{ lists: PlayerListState[] }>(`/api/instances/${encodeURIComponent(id)}/player-lists`);
  return result.lists;
}

export async function updatePlayerList(
  id: string,
  listId: string,
  action: 'add' | 'remove',
  value: string,
  reason?: string
): Promise<PlayerListState> {
  const result = await postJson<{ list: PlayerListState }>(
    `/api/instances/${encodeURIComponent(id)}/player-lists/${encodeURIComponent(listId)}`,
    { action, value, reason }
  );
  return result.list;
}

export async function togglePlayerList(id: string, listId: string, enabled: boolean): Promise<PlayerListState> {
  const result = await postJson<{ list: PlayerListState }>(
    `/api/instances/${encodeURIComponent(id)}/player-lists/${encodeURIComponent(listId)}/toggle`,
    { enabled }
  );
  return result.list;
}

export function getInstanceIconUrl(id: string, version?: number): string {
  const query = version ? `?v=${version}` : '';
  return withDaemonToken(`${getDaemonHttpUrl()}/api/instances/${encodeURIComponent(id)}/icon${query}`);
}

// Properties

// Mod files (types declared by the game: `modLayout.fileTypes`)
export function fetchModFiles(): Promise<ModFileInfo[]> {
  return request<ModFileInfo[]>('/api/mods/files');
}

export function toggleModFile(filename: string): Promise<{ ok: boolean; file: ModFileInfo }> {
  return postJson<{ ok: boolean; file: ModFileInfo }>('/api/mods/files/toggle', { filename });
}

export async function deleteModFile(filename: string): Promise<void> {
  await deleteRequest<unknown>(`/api/mods/files/${encodeURIComponent(filename)}`);
}

// Mod Configurations (/config)
export function fetchModConfigFiles(): Promise<string[]> {
  return request<string[]>('/api/mods/configs');
}

const modConfigUrl = (filePath: string, suffix = ''): string =>
  `/api/mods/config-file${suffix}?path=${encodeURIComponent(filePath)}`;

export function fetchModConfig(filePath: string): Promise<ModConfigFile> {
  return request<ModConfigFile>(modConfigUrl(filePath));
}

export async function saveModConfig(filePath: string, entries: ConfigEntry[]): Promise<void> {
  const payload: ConfigPayload = toConfigPayload(entries);
  await postJson<unknown>(modConfigUrl(filePath), payload);
}

export async function saveModConfigText(filePath: string, content: string): Promise<void> {
  await postJson<unknown>(modConfigUrl(filePath, '/text'), { content });
}

// Provisioning (implemented by the game's extension: `installer`)
/** Versions the game's installer offers for a variant (empty when they cannot be listed). */
/** Builds of a variant for one game version, newest first (empty when the game has none to choose). */
export async function fetchInstallerBuilds(gameId: string, variant: string, version: string): Promise<string[]> {
  const data = await request<string[]>(
    `/api/games/${encodeURIComponent(gameId)}/installer/builds/${encodeURIComponent(variant)}/${encodeURIComponent(version)}`
  );
  return Array.isArray(data) ? data : [];
}

/** Versions the game's installer offers for a variant. Propagates network/daemon failures. */
export async function fetchInstallerVersions(gameId: string, variant: string): Promise<string[]> {
  const data = await request<string[]>(
    `/api/games/${encodeURIComponent(gameId)}/installer/versions/${encodeURIComponent(variant)}`
  );
  return Array.isArray(data) ? data : [];
}

export interface InstallStarted {
  jobId: string;
  instanceId: string;
}

/** Starts a background installation job; progress arrives over the socket and via `waitForProvisionJob`. */
export async function installServer(
  variant: string,
  version: string,
  instanceId?: string,
  instanceName?: string,
  settings?: Partial<InstanceSettings>,
  build?: string
): Promise<InstallStarted> {
  return postJson<InstallStarted>('/api/provisioning/install', {
    variant,
    version,
    build: build || undefined,
    instanceId,
    instanceName,
    settings
  });
}

export interface UploadResult {
  ok: boolean;
  instanceId: string;
  /** Present when the file was an installer that now runs as a background job. */
  jobId: string | null;
  inspection: InstallFileInfo;
}

export interface UploadOverrides {
  variant?: string;
  gameVersion?: string;
}

/** Uploads the user's own server file; settings are applied in the same request that creates the instance. */
export async function uploadServerFile(
  file: File,
  instanceId: string,
  instanceName?: string,
  settings?: Partial<InstanceSettings>,
  overrides?: UploadOverrides
): Promise<UploadResult> {
  const query = new URLSearchParams({ instanceId });
  if (instanceName) query.set('name', instanceName);
  if (settings) query.set('settings', JSON.stringify(settings));
  if (overrides?.variant) query.set('variant', overrides.variant);
  if (overrides?.gameVersion) query.set('gameVersion', overrides.gameVersion);

  return request<UploadResult>(`/api/instances/upload-server-file?${query.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file
  });
}

/** Asks the game's installer what a server file is (variant, game version, installer vs server). */
export async function inspectServerFile(gameId: string, file: File): Promise<InstallFileInfo> {
  return request<InstallFileInfo>(`/api/games/${encodeURIComponent(gameId)}/installer/inspect-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file
  });
}

export function fetchProvisionJob(jobId: string): Promise<ProvisionJobState> {
  return request<ProvisionJobState>(`/api/provisioning/jobs/${encodeURIComponent(jobId)}`);
}

export async function cancelProvisionJob(jobId: string): Promise<void> {
  await postJson<unknown>(`/api/provisioning/jobs/${encodeURIComponent(jobId)}/cancel`, {});
}

const JOB_POLL_INTERVAL_MS = 500;

/** Resolves when the job succeeds; rejects with the job error (or a cancellation error) otherwise. */
export async function waitForProvisionJob(
  jobId: string,
  onUpdate?: (job: ProvisionJobState) => void
): Promise<ProvisionJobState> {
  for (;;) {
    const job = await fetchProvisionJob(jobId);
    onUpdate?.(job);
    if (job.status === 'done') return job;
    if (job.status === 'cancelled') {
      throw new DaemonApiError('INSTALL_CANCELLED', i18n.t('errors.install_cancelled'), 409);
    }
    if (job.status === 'failed') {
      throw new DaemonApiError(
        job.error?.code ?? UNKNOWN_ERROR_CODE,
        job.error?.message ?? i18n.t('errors.install_failed'),
        500
      );
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS));
  }
}

export async function fetchSystemEnvironment(): Promise<import('../types/daemon').SystemEnvironmentResponse> {
  return request<import('../types/daemon').SystemEnvironmentResponse>('/api/system/environment');
}
