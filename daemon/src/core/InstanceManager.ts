import fs from 'fs';
import path from 'path';
import { DaemonError } from '../errors';
import { driverRegistry } from './drivers/GameDriverRegistry';
import { readSyncedValues, writeSyncedValues } from './ConfigSync';
import { TelemetryBridgeManager } from './bridge/TelemetryBridgeManager';
import { deleteInstanceIcon, findInstanceIcon, saveInstanceIcon, type GameIconResult } from './InstanceIcon';
import { readJsonFile, writeJsonAtomic } from './JsonStore';
import { isSafeRelativePath } from './gamepacks/manifest';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_SETTINGS_KEYS = new Set([
  'name',
  'motd',
  'port',
  'maxPlayers',
  'minRamMb',
  'maxRamMb',
  'jvmArgs',
  'javaPath',
  'forceSaveOnStop',
  'autostart',
  'autoRestart',
  'scheduledRestartHours',
  'backupsKept',
  'favorite',
  'loader',
  'loaderVersion',
  'gameId',
  'launchFile',
  'gameConfig'
]);

/** Validates an untrusted settings patch before creating or updating an instance. */
export function validateInstanceSettingsPatch(
  raw: unknown,
  existing?: { minRamMb: number; maxRamMb: number }
): Partial<InstanceSettings> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DaemonError('INVALID_PAYLOAD', 'Settings must be a JSON object.');
  }
  const input = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_SETTINGS_KEYS.has(key) || value === undefined) continue;
    switch (key) {
      case 'name':
      case 'motd':
      case 'javaPath':
      case 'loader':
      case 'loaderVersion':
      case 'gameId':
        if (typeof value !== 'string') throw new DaemonError('INVALID_PAYLOAD', `"${key}" must be a string.`);
        patch[key] = value;
        break;
      case 'launchFile':
        if (value !== '' && !isSafeRelativePath(value)) {
          throw new DaemonError('INVALID_FILENAME', 'launchFile must be a safe relative path.');
        }
        patch[key] = value === '' ? undefined : value;
        break;
      case 'port':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
          throw new DaemonError('INVALID_PAYLOAD', 'port must be an integer between 1 and 65535.');
        }
        patch[key] = value;
        break;
      case 'maxPlayers':
      case 'backupsKept':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          throw new DaemonError('INVALID_PAYLOAD', `${key} must be an integer >= 1.`);
        }
        patch[key] = value;
        break;
      case 'minRamMb':
      case 'maxRamMb':
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          throw new DaemonError('INVALID_PAYLOAD', `${key} must be a positive number.`);
        }
        patch[key] = Math.floor(value);
        break;
      case 'scheduledRestartHours':
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new DaemonError('INVALID_PAYLOAD', 'scheduledRestartHours must be a number >= 0.');
        }
        patch[key] = value;
        break;
      case 'forceSaveOnStop':
      case 'autostart':
      case 'autoRestart':
      case 'favorite':
        if (typeof value !== 'boolean') throw new DaemonError('INVALID_PAYLOAD', `"${key}" must be a boolean.`);
        patch[key] = value;
        break;
      case 'jvmArgs':
        if (!Array.isArray(value) || !value.every((arg) => typeof arg === 'string')) {
          throw new DaemonError('INVALID_PAYLOAD', 'jvmArgs must be an array of strings.');
        }
        patch[key] = value;
        break;
      case 'gameConfig': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new DaemonError('INVALID_PAYLOAD', 'gameConfig must be a JSON object.');
        }
        const cleaned: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          if (typeof v !== 'string' && typeof v !== 'boolean' && !(typeof v === 'number' && Number.isFinite(v))) {
            throw new DaemonError('INVALID_PAYLOAD', `gameConfig.${k} must be a string, number or boolean.`);
          }
          cleaned[k] = v;
        }
        patch[key] = cleaned;
        break;
      }
      default:
        break;
    }
  }

  const effectiveMin = (patch.minRamMb as number | undefined) ?? existing?.minRamMb;
  const effectiveMax = (patch.maxRamMb as number | undefined) ?? existing?.maxRamMb;
  if (effectiveMin !== undefined && effectiveMax !== undefined && effectiveMin > effectiveMax) {
    throw new DaemonError('INVALID_PAYLOAD', 'minRamMb cannot exceed maxRamMb.');
  }

  return patch as Partial<InstanceSettings>;
}

const defaultGameId = (): string => driverRegistry.getDefaultGameId();

/** Folder names any installed game creates inside an instance (never instances themselves). */
const declaredFolders = (): Set<string> =>
  new Set(driverRegistry.listDrivers().flatMap((summary) => summary.instanceFolders ?? []));

/** Pre-0.2.1 instances kept the Steam branch in `pzBranch`; it now lives in `gameConfig`. */
const legacyGameConfig = (settings: object): Record<string, string> | undefined => {
  const legacy = (settings as { pzBranch?: unknown }).pzBranch;
  return typeof legacy === 'string' ? { pzBranch: legacy } : undefined;
};

export interface InstanceSettings {
  name?: string;
  motd?: string;
  port?: number;
  maxPlayers?: number;
  minRamMb?: number;
  maxRamMb?: number;
  jvmArgs?: string[];
  javaPath?: string;
  forceSaveOnStop?: boolean;
  autostart?: boolean;
  /** Restart automatically after an unexpected exit. */
  autoRestart?: boolean;
  /** Restart every N hours while running (0 = off). */
  scheduledRestartHours?: number;
  /** Backups kept before the oldest is deleted. */
  backupsKept?: number;
  /** Pinned to the top of the server list. */
  favorite?: boolean;
  loader?: string;
  loaderVersion?: string;
  gameId?: string;
  /** File the user chose to start the server (renamed jar, custom script); default launch otherwise. */
  launchFile?: string;
  /** Values of the game's setup schema fields chosen at creation. */
  gameConfig?: Record<string, string | number | boolean>;
}

export interface InstanceInfo {
  id: string;
  name: string;
  dir: string;
  port: number;
  motd: string;
  hasJar: boolean;
  hasIcon: boolean;
  /** Changes whenever the icon file changes; clients append it to the icon URL so a new icon is not served from cache. */
  iconVersion?: number;
  isImported: boolean;
  createdAt: string;
  maxPlayers: number;
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string[];
  javaPath: string;
  forceSaveOnStop: boolean;
  autostart: boolean;
  autoRestart: boolean;
  scheduledRestartHours: number;
  backupsKept: number;
  favorite?: boolean;
  loader?: string;
  loaderVersion?: string;
  gameId: string;
  launchFile?: string;
  gameConfig?: Record<string, string | number | boolean>;
  /** A bridge jar exists in plugins/ or mods/ (independent of a live connection). */
  bridgeInstalled?: boolean;
  /** A bridge artifact exists for this instance's loader. */
  bridgeSupported?: boolean;
  /**
   * False when the server's game is not loaded (pack disabled, removed or broken) or its settings file is
   * damaged. Such servers are listed but cannot be started until the game is available again.
   */
  gameAvailable: boolean;
}

interface RegistryData {
  activeInstanceId: string;
  importedInstances: Record<string, { name: string; path: string; createdAt: string; gameId?: string }>;
}

const REGISTRY_FILE = 'instances_registry.json';
const INSTANCE_SETTINGS_FILE = 'instance.json';
const DEFAULT_MIN_RAM_MB = 1024;
const DEFAULT_MAX_RAM_MB = 4096;

/** App-wide defaults for new servers (Settings > Servers); explicit creation settings always win. */
export interface CreationDefaults {
  memoryMb?: number | null;
  javaPath?: string;
  autostart?: boolean;
}

export class InstanceManager {
  private activeId: string;
  private creationDefaults: () => CreationDefaults = () => ({});
  private readonly instancesBaseDir: string;
  private readonly registryFilePath: string;

  constructor(instancesBaseDir: string, defaultInstanceId = '') {
    this.instancesBaseDir = path.resolve(instancesBaseDir);
    this.registryFilePath = path.join(this.instancesBaseDir, REGISTRY_FILE);
    fs.mkdirSync(this.instancesBaseDir, { recursive: true });

    if (defaultInstanceId) {
      this.ensureDefaultInstance(defaultInstanceId);
    }

    const registry = this.loadRegistry();
    const existing = this.listInstances();
    if (registry.activeInstanceId && existing.some((inst) => inst.id === registry.activeInstanceId)) {
      this.activeId = registry.activeInstanceId;
    } else if (existing.length > 0) {
      this.activeId = existing[0].id;
    } else if (defaultInstanceId) {
      this.activeId = defaultInstanceId;
    } else {
      this.activeId = '';
    }
  }

  public getActiveInstanceId(): string {
    return this.activeId;
  }

  public getActiveInstanceDir(): string {
    const instance = this.getInstance(this.activeId);
    if (!instance) {
      return this.instancesBaseDir;
    }
    return instance.dir;
  }

  public setActiveInstanceId(id: string): InstanceInfo {
    const instance = this.getInstance(id);
    if (!instance) {
      throw new DaemonError('CONFIG_NOT_FOUND', `Instance "${id}" does not exist.`);
    }

    this.activeId = id;
    const registry = this.loadRegistry();
    registry.activeInstanceId = id;
    this.saveRegistry(registry);

    return instance;
  }

  public listInstances(): InstanceInfo[] {
    const list: InstanceInfo[] = [];
    const registry = this.loadRegistry();

    // 1. Scan subdirectories in instancesBaseDir
    if (fs.existsSync(this.instancesBaseDir)) {
      const entries = fs.readdirSync(this.instancesBaseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const id = entry.name;
        const dir = path.join(this.instancesBaseDir, id);
        // Folders a game declares (`mods`, `config`...) at the root are leftovers of routes run without an
        // active instance, not servers.
        if (declaredFolders().has(id) && !fs.existsSync(path.join(dir, INSTANCE_SETTINGS_FILE))) continue;
        if (!this.isConfiguredDirectory(dir)) continue;
        list.push(this.inspectInstance(id, dir, false));
      }
    }

    // 2. Include registered external/imported instances
    for (const [id, data] of Object.entries(registry.importedInstances)) {
      if (fs.existsSync(data.path) && !list.some((inst) => inst.id === id)) {
        list.push(this.inspectInstance(id, data.path, true, data.name, data.createdAt, data.gameId));
      }
    }

    return list;
  }

  public getInstance(id: string): InstanceInfo | null {
    if (!id || id.includes('/') || id.includes('\\') || id.includes('\0') || id === '.' || id === '..') {
      return null;
    }
    const localDir = path.resolve(this.instancesBaseDir, id);
    const relative = path.relative(this.instancesBaseDir, localDir);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative) && fs.existsSync(localDir)) {
      try {
        if (fs.statSync(localDir).isDirectory()) {
          const isDeclaredLeftover =
            declaredFolders().has(id) && !fs.existsSync(path.join(localDir, INSTANCE_SETTINGS_FILE));
          if (!isDeclaredLeftover && this.isConfiguredDirectory(localDir)) {
            return this.inspectInstance(id, localDir, false);
          }
        }
      } catch {
        // Fall through to imported registry lookup
      }
    }

    const registry = this.loadRegistry();
    const imported = Object.prototype.hasOwnProperty.call(registry.importedInstances, id)
      ? registry.importedInstances[id]
      : undefined;
    if (imported && fs.existsSync(imported.path)) {
      return this.inspectInstance(id, imported.path, true, imported.name, imported.createdAt, imported.gameId);
    }
    return null;
  }

  public createInstance(id: string, name?: string, customSettings?: Partial<InstanceSettings>): InstanceInfo {
    const safeId = this.sanitizeInstanceId(id);
    const validated = customSettings ? validateInstanceSettingsPatch(customSettings) : {};
    const targetDir = path.join(this.instancesBaseDir, safeId);

    if (fs.existsSync(targetDir)) {
      throw new DaemonError('INVALID_PAYLOAD', `Instance "${safeId}" already exists.`);
    }

    const gameId = validated.gameId || defaultGameId();
    const driver = driverRegistry.getDriver(gameId);

    fs.mkdirSync(targetDir, { recursive: true });
    for (const folder of driver.summary.instanceFolders ?? []) {
      fs.mkdirSync(path.join(targetDir, folder), { recursive: true });
    }

    const serverName = name?.trim() || safeId;
    const port = validated.port ?? this.findNextAvailablePort(driver.summary.defaultPort, driver.summary.portStride);
    const motd = validated.motd ?? `${driver.summary.name} - ${serverName}`;
    const maxPlayers = validated.maxPlayers ?? driver.summary.defaultMaxPlayers;

    // The driver creates the game's initial files (e.g. a default config), core stays game-agnostic.
    driver.scaffoldInstance?.(targetDir, { port, motd, maxPlayers });

    const defaults = this.creationDefaults();
    const maxRamMb = validated.maxRamMb ?? defaults.memoryMb ?? DEFAULT_MAX_RAM_MB;
    const settings: InstanceSettings = {
      name: serverName,
      motd,
      port,
      maxPlayers,
      minRamMb: validated.minRamMb ?? Math.min(DEFAULT_MIN_RAM_MB, maxRamMb),
      maxRamMb,
      jvmArgs: validated.jvmArgs ?? [],
      javaPath: validated.javaPath ?? defaults.javaPath ?? '',
      forceSaveOnStop: validated.forceSaveOnStop ?? true,
      autostart: validated.autostart ?? defaults.autostart ?? false,
      loader: validated.loader,
      loaderVersion: validated.loaderVersion,
      gameId,
      launchFile: validated.launchFile,
      gameConfig: validated.gameConfig
    };

    writeJsonAtomic(path.join(targetDir, INSTANCE_SETTINGS_FILE), settings);

    return this.inspectInstance(safeId, targetDir, false, serverName);
  }

  /** Source of the app-wide defaults applied by `createInstance`. */
  public setCreationDefaults(provider: () => CreationDefaults): void {
    this.creationDefaults = provider;
  }

  public updateInstanceSettings(id: string, patch: Partial<InstanceSettings>): InstanceInfo {
    const instance = this.getInstance(id);
    if (!instance) {
      throw new DaemonError('CONFIG_NOT_FOUND', `Instance "${id}" does not exist.`);
    }

    const stored = readJsonFile<InstanceSettings>(path.join(instance.dir, INSTANCE_SETTINGS_FILE));
    if (stored.status === 'corrupt') {
      // Writing the patch alone would silently drop the game, RAM, port... of this server.
      throw new DaemonError('SETTINGS_CORRUPT', `The settings of "${id}" are damaged and could not be recovered.`);
    }
    const existing = stored.status === 'ok' ? stored.value : {};
    const validated = validateInstanceSettingsPatch(patch, {
      minRamMb: existing.minRamMb ?? DEFAULT_MIN_RAM_MB,
      maxRamMb: existing.maxRamMb ?? DEFAULT_MAX_RAM_MB
    });
    if (validated.gameId && !driverRegistry.findDriver(validated.gameId)) {
      throw new DaemonError('GAME_UNAVAILABLE', `The game "${validated.gameId}" is not installed or failed to load.`);
    }

    const merged: InstanceSettings = {
      ...existing,
      ...validated
    };

    writeJsonAtomic(path.join(instance.dir, INSTANCE_SETTINGS_FILE), merged);

    // Keep the game's own config file in sync with the instance settings (declared by the driver).
    const sync = driverRegistry.findDriver(merged.gameId || defaultGameId())?.summary.configSync;
    if (sync) {
      writeSyncedValues(instance.dir, sync, { port: validated.port, motd: validated.motd, maxPlayers: validated.maxPlayers });
    }

    return this.getInstance(id)!;
  }

  /** Removes an instance folder created by Hosty. Imported (external) folders are only unregistered. */
  public deleteInstance(id: string): void {
    const instance = this.getInstance(id);
    if (!instance) return;

    if (instance.isImported) {
      const registry = this.loadRegistry();
      delete registry.importedInstances[id];
      this.saveRegistry(registry);
    } else {
      fs.rmSync(instance.dir, { recursive: true, force: true });
    }

    if (this.activeId === id) {
      this.activeId = this.listInstances()[0]?.id ?? '';
      const registry = this.loadRegistry();
      registry.activeInstanceId = this.activeId;
      this.saveRegistry(registry);
    }
  }

  public getInstanceIconPath(id: string): string | null {
    const instance = this.getInstance(id);
    if (!instance) return null;
    return findInstanceIcon(instance.dir, driverRegistry.findDriver(instance.gameId)?.summary.serverIcon);
  }

  /** Saves the app icon and, if the game declares a `serverIcon`, its in-game icon file too. */
  public saveInstanceIcon(id: string, buffer: Buffer): GameIconResult {
    const instance = this.getInstance(id);
    if (!instance) {
      throw new DaemonError('CONFIG_NOT_FOUND', `Instance "${id}" does not exist.`);
    }
    return saveInstanceIcon(instance.dir, buffer, driverRegistry.findDriver(instance.gameId)?.summary.serverIcon);
  }

  public deleteInstanceIcon(id: string): void {
    const instance = this.getInstance(id);
    if (!instance) {
      throw new DaemonError('CONFIG_NOT_FOUND', `Instance "${id}" does not exist.`);
    }
    deleteInstanceIcon(instance.dir, driverRegistry.findDriver(instance.gameId)?.summary.serverIcon);
  }

  public importInstance(externalPath: string, name?: string, gameId?: string): InstanceInfo {
    const resolvedPath = path.resolve(externalPath);
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
      throw new DaemonError('CONFIG_NOT_FOUND', `Directory "${resolvedPath}" does not exist.`);
    }

    const folderName = path.basename(resolvedPath);
    const registry = this.loadRegistry();
    const baseId = this.sanitizeInstanceId(folderName);
    let id = baseId;
    for (let n = 2; registry.importedInstances[id] && registry.importedInstances[id].path !== resolvedPath; n += 1) {
      id = `${baseId}-${n}`;
    }
    const serverName = name?.trim() || folderName;

    registry.importedInstances[id] = {
      name: serverName,
      path: resolvedPath,
      createdAt: new Date().toISOString(),
      gameId: gameId || defaultGameId()
    };
    this.saveRegistry(registry);

    return this.inspectInstance(id, resolvedPath, true, serverName, undefined, registry.importedInstances[id].gameId);
  }

  private inspectInstance(
    id: string,
    dir: string,
    isImported: boolean,
    customName?: string,
    customCreatedAt?: string,
    registeredGameId?: string
  ): InstanceInfo {
    const stored = readJsonFile<InstanceSettings>(path.join(dir, INSTANCE_SETTINGS_FILE));
    const settings: InstanceSettings = stored.status === 'ok' ? stored.value : {};

    const gameId = settings.gameId || registeredGameId || defaultGameId();
    // A damaged settings file or a game that is not loaded must never be run with another game's driver.
    const driver = stored.status === 'corrupt' ? null : driverRegistry.findDriver(gameId);

    let port = settings.port ?? driver?.summary.defaultPort ?? 0;
    let motd = settings.motd ?? id;
    let maxPlayers = settings.maxPlayers ?? driver?.summary.defaultMaxPlayers ?? 0;

    // The game's own config file wins over stored settings (it is what the server really uses).
    if (driver?.summary.configSync) {
      const synced = readSyncedValues(dir, driver.summary.configSync);
      port = synced.port ?? port;
      motd = synced.motd ?? motd;
      maxPlayers = synced.maxPlayers ?? maxPlayers;
    }

    const stat = fs.statSync(dir);
    const hasJar = driver?.validateInstallation(dir, settings.launchFile) ?? false;
    const iconPath = findInstanceIcon(dir, driver?.summary.serverIcon);
    const hasIcon = iconPath !== null;
    const iconVersion = iconPath ? Math.round(fs.statSync(iconPath).mtimeMs) : undefined;
    const bridgeTargets = driver?.summary.bridgeTargets ?? { default: { dir: 'mods' } };
    const bridgeLoaders = driver?.summary.bridgeLoaders ?? [];

    return {
      id,
      name: settings.name || customName || (motd !== id ? motd : id),
      dir,
      port,
      motd,
      hasJar,
      hasIcon,
      iconVersion,
      isImported,
      createdAt: customCreatedAt || stat.birthtime.toISOString(),
      maxPlayers,
      minRamMb: settings.minRamMb ?? DEFAULT_MIN_RAM_MB,
      maxRamMb: settings.maxRamMb ?? DEFAULT_MAX_RAM_MB,
      jvmArgs: settings.jvmArgs ?? [],
      javaPath: settings.javaPath ?? '',
      forceSaveOnStop: settings.forceSaveOnStop ?? true,
      autostart: settings.autostart ?? false,
      autoRestart: settings.autoRestart ?? false,
      scheduledRestartHours: settings.scheduledRestartHours ?? 0,
      backupsKept: settings.backupsKept ?? 5,
      favorite: settings.favorite ?? false,
      loader: settings.loader,
      loaderVersion: settings.loaderVersion,
      gameId,
      launchFile: settings.launchFile,
      // Instances created before `gameConfig` stored the Steam branch in a dedicated key.
      gameConfig: settings.gameConfig ?? legacyGameConfig(settings),
      bridgeInstalled: TelemetryBridgeManager.isBridgeInstalled(
        dir,
        Array.from(new Set(Object.values(bridgeTargets).map((target) => target.dir)))
      ),
      bridgeSupported: bridgeLoaders.length > 0 && (!settings.loader || bridgeLoaders.includes(settings.loader)),
      gameAvailable: driver !== null
    };
  }

  private sanitizeInstanceId(raw: string): string {
    const sanitized = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-');
    if (!sanitized) {
      throw new DaemonError('INVALID_PAYLOAD', 'Instance ID must contain alphanumeric characters.');
    }
    return sanitized;
  }

  /**
   * First port from `basePort` (moving in steps of `stride`) whose range `[port, port + stride)` does not overlap
   * any other server's range. Games that listen on several consecutive ports declare their `portStride`.
   */
  private findNextAvailablePort(basePort: number, stride = 1): number {
    const usedPorts = new Set<number>();
    for (const instance of this.listInstances()) {
      const instanceStride = driverRegistry.findDriver(instance.gameId)?.summary.portStride ?? 1;
      for (let offset = 0; offset < instanceStride; offset += 1) usedPorts.add(instance.port + offset);
    }
    const overlaps = (port: number) => Array.from({ length: stride }, (_, offset) => port + offset).some((p) => usedPorts.has(p));
    let candidate = basePort;
    while (overlaps(candidate)) {
      candidate += stride;
    }
    return candidate;
  }

  private isConfiguredDirectory(dir: string): boolean {
    if (fs.existsSync(path.join(dir, INSTANCE_SETTINGS_FILE))) return true;
    // Any installed game recognising the folder (its own markers) makes it a server.
    if (driverRegistry.listDrivers().some((summary) => driverRegistry.getDriver(summary.id).validateInstallation(dir))) {
      return true;
    }
    try {
      const declared = declaredFolders();
      return fs.readdirSync(dir).some((entry) => !declared.has(entry));
    } catch {
      return false;
    }
  }

  private ensureDefaultInstance(id: string): void {
    // No game installed yet: there is nothing to scaffold the default instance from.
    if (!defaultGameId()) return;
    const dir = path.join(this.instancesBaseDir, id);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      // The default game's own defaults (port, player limit, folders).
      const summary = driverRegistry.getDriver().summary;
      for (const folder of summary.instanceFolders ?? []) {
        fs.mkdirSync(path.join(dir, folder), { recursive: true });
      }
      const defaultSettings: InstanceSettings = {
        name: id,
        gameId: defaultGameId(),
        port: summary.defaultPort,
        maxPlayers: summary.defaultMaxPlayers,
        minRamMb: DEFAULT_MIN_RAM_MB,
        maxRamMb: DEFAULT_MAX_RAM_MB
      };
      writeJsonAtomic(path.join(dir, INSTANCE_SETTINGS_FILE), defaultSettings);
    }
  }

  private loadRegistry(): RegistryData {
    const stored = readJsonFile<RegistryData>(this.registryFilePath);
    if (stored.status === 'ok') {
      return { activeInstanceId: stored.value.activeInstanceId ?? '', importedInstances: stored.value.importedInstances ?? {} };
    }
    if (stored.status === 'corrupt') {
      // Keep the damaged file for manual recovery instead of overwriting it with an empty registry.
      const keptAs = `${this.registryFilePath}.corrupt-${Date.now()}`;
      fs.renameSync(this.registryFilePath, keptAs);
      console.warn(`[InstanceManager] ${REGISTRY_FILE} was damaged; kept as ${path.basename(keptAs)}.`);
    }
    return { activeInstanceId: '', importedInstances: {} };
  }

  private saveRegistry(data: RegistryData): void {
    writeJsonAtomic(this.registryFilePath, data);
  }
}
