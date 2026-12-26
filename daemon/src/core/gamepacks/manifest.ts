/**
 * Game pack manifest (`hosty-game.json`), API version 1.
 * The published, documented copy of these types lives in `packages/game-sdk`; keep them in sync.
 */

export const GAME_PACK_API_VERSION = 1;

export interface PackAuthor {
  name: string;
  url?: string;
}

export type LocalizedText = string | Record<string, string>;

export type PlatformValue = string | { win32?: string; linux?: string; darwin?: string; default?: string };

export type ManifestSetupField = {
  id: string;
  type: 'select' | 'text' | 'secret' | 'number' | 'toggle' | 'custom';
  label: LocalizedText;
  /** i18n key of the host app, used instead of `label` by built-in games. */
  labelKey?: string;
  /** For `custom` fields: id of a component registered by the client. */
  component?: string;
  description?: LocalizedText;
  options?: Array<{ value: string; label: LocalizedText }>;
  default?: string | number | boolean;
  required?: boolean;
};

export type ConfigFormat = 'properties' | 'ini' | 'json' | 'toml' | 'lines';

export interface ManifestConfigFile {
  path: string;
  format: ConfigFormat;
  label?: LocalizedText;
}

export type ProvisionSpec =
  | { type: 'none' }
  /** `branchField`: id of the setup field whose value is the Steam beta branch. */
  | { type: 'steamcmd'; appId: number; branchField?: string }
  /** One https file downloaded into the instance folder (optionally verified with `sha256`). */
  | { type: 'download'; url: string; filename?: string; sha256?: string };

/** An argument; objects are only included when `ifExists` (a path relative to the instance) exists. */
export type LaunchArg = string | { arg: string; ifExists: string };

/** How to find the real entry point when it is only known after installation (e.g. generated args files). */
export interface LaunchDiscovery {
  /** Relative glob; `*` matches within one path segment. */
  glob: string;
  platform?: 'win32' | 'linux' | 'darwin';
  /** Case-insensitive pattern of file names to skip (e.g. `installer`). */
  exclude?: string;
  /** `jar` runs `java -jar <match>`; the default `args` mode puts `{{match}}` only where the args say so. */
  mode?: 'args' | 'jar';
  args?: LaunchArg[];
  /**
   * Variants (loaders) this entry belongs to. When the server's variant is known, entries of other variants are
   * skipped, so files left behind by a previous loader never win over the installed one.
   */
  variants?: string[];
}

/** A command sent for every online player whose answer updates that player's state. */
export interface PlayerQuery {
  id: string;
  /** `{{player}}` is replaced with the player name. */
  command: string;
  /** Must define the named group `username`; other named groups become the fields below. */
  pattern: string;
  fields: Record<string, 'number' | 'string'>;
}

/** Keeps port / description / player limit of the instance in sync with a game config file. */
export interface ConfigSync {
  file: string;
  format: 'properties' | 'ini' | 'json' | 'toml';
  map: { port?: string; motd?: string; maxPlayers?: string };
}

export interface ManifestJvmFlagPreset {
  id: string;
  label: string;
  description: string;
  flags: string[];
  recommendedFor?: string[];
}

export interface ManifestModSource {
  id: string;
  name: string;
  type: 'modrinth';
  baseUrl: string;
  projectUrl?: string;
  loaderCategories?: Record<string, string[]>;
  projectTypes?: string[];
  installDir?: Record<string, string>;
  defaultInstallDir?: string;
}

export interface PlayerActionParam {
  id: string;
  label: LocalizedText;
  type: 'text' | 'number' | 'select';
  default?: string | number;
  options?: Array<{ value: string; label: LocalizedText }>;
}

/**
 * Something an operator can do to an online player, rendered generically by the UI and run by the daemon.
 * `command` (one or several console commands) is used unless the Telemetry Bridge is connected and advertises
 * `bridgeAction`; the bridge then receives `{ action: bridgeAction, username, ...param values }`.
 */
export interface PlayerActionSpec {
  id: string;
  label: LocalizedText;
  /** `{{player}}` and `{{<param id>}}` are replaced before each command is sent. */
  command?: string | string[];
  /** Telemetry Bridge action used instead of `command` when the bridge is connected. */
  bridgeAction?: string;
  params?: PlayerActionParam[];
  danger?: boolean;
  /** Shown as a button on each player card (and in the Overview); the rest live in the player's menu. */
  quick?: boolean;
  /** Icon name from the app's icon set (see PLAYER_ACTION_ICONS in the docs). */
  icon?: string;
}

/** One flavour of a game's server software the installer can set up (e.g. a mod loader). */
export interface InstallerVariant {
  id: string;
  name: string;
  /** Short grouping label shown under the name (e.g. "Modded"). */
  group?: LocalizedText;
  /** Hosty downloads it; otherwise the user supplies the server file (`url` says where to get it). */
  automatic: boolean;
  url?: string;
}

/**
 * Data for the generic installer step (variant, version, or the user's own file). The download and
 * install logic itself comes from the game's bundled extension (`IGameDriver.installer`).
 */
export interface InstallerSpec {
  variants: InstallerVariant[];
  defaultVariant?: string;
  /** File extensions accepted when the user brings their own server file. */
  fileTypes?: string[];
  /** Runtime (Java) major version needed per game version: the last entry whose `from` <= version wins. */
  javaRequirements?: { default: number; versions: Array<{ from: string; java: number }> };
}

/** A world/dimension players can be in: shown as a filter chip, label and icon. */
export interface DimensionSpec {
  id: string;
  label: LocalizedText;
  /** Other ids the game or its bridge reports for the same place (e.g. `minecraft:the_nether`, `world_nether`). */
  aliases?: string[];
  /** Image inside the pack folder. */
  icon?: string;
  /** Listed as a filter chip even when nobody is there. */
  primary?: boolean;
}

/** A creation-time choice written into one of the game's config files (shown in the wizard's customize step). */
export interface CreationSetting {
  id: string;
  label: LocalizedText;
  type: 'select' | 'text' | 'number';
  options?: Array<{ value: string; label: LocalizedText }>;
  default?: string | number;
  /** Config file (relative to the instance) and key the chosen value is saved to. */
  file: string;
  key: string;
}

/** Where a game keeps its mods/plugins and their configuration, relative to the instance. */
export interface ModLayout {
  modsDir?: string;
  configDir?: string;
  /** Extensions of mod files (e.g. `.jar`); empty or absent = any file. */
  fileTypes?: string[];
}

/** Where (and which packaged file) the Telemetry Bridge is installed per loader; `default` is the fallback. */
export type BridgeTargets = Record<string, { dir: string; asset: string }>;

export interface QuickCommand {
  label: string;
  command: string;
}

/**
 * A list of players (or addresses) the server keeps in a JSON file, e.g. a whitelist, operators or bans. Entries are
 * read from `file`; while the server runs, changes go through the game's own `add`/`remove` commands (which also
 * apply them at once), and while it is stopped a removal edits the file directly.
 */
export interface PlayerListSpec {
  id: string;
  label: LocalizedText;
  description?: LocalizedText;
  /** Icon name (same set as player actions). */
  icon?: string;
  /** JSON file (an array of objects) relative to the server folder. */
  file: string;
  /** Field of each entry that identifies it (the player name, the address...). */
  key: string;
  /** Other fields shown per entry (e.g. `reason`, `created`, `level`). */
  details?: string[];
  /** What an entry is: a player name (default) or an IP address. Decides how input is validated. */
  valueType?: 'player' | 'ip';
  /** Commands with `{{value}}` (and `{{reason}}` when `reason` is set). */
  add: string;
  remove: string;
  /** The add form asks for an optional reason. */
  reason?: boolean;
  /** Whether the list is enforced: a key in one of the declared config files plus the commands that switch it. */
  toggle?: { configFile: string; key: string; on: string; off: string };
}

/** What the generic player list shows for this game. */
export interface PlayerView {
  dimensions?: boolean;
  coordinates?: boolean;
  vitals?: boolean;
  /** Avatar image URL template (`{{player}}`); omitted = initials. */
  avatarUrl?: string;
  /**
   * Inventory item image URL templates tried in order (`{{item}}` = id without namespace, `{{namespace}}`).
   * Items whose namespace is not listed in `itemNamespaces` show their initials.
   */
  itemIconUrls?: string[];
  itemNamespaces?: string[];
  /** Id of the player action that empties an inventory (offered in the inventory viewer). */
  inventoryClearAction?: string;
}

export interface GameCapabilities {
  players: boolean;
  mods: boolean;
  configEditor: boolean;
  bridge: boolean;
}

export interface GameManifest {
  apiVersion: 1;
  id: string;
  name: string;
  version: string;
  logo?: string;
  description?: LocalizedText;
  /** Who made the pack; `url` (https) is shown as a link, usually to their GitHub profile or repository. */
  author?: PackAuthor;
  badge?: string;
  category?: 'voxel' | 'survival' | 'sandbox';
  status?: 'available' | 'beta' | 'coming_soon';
  defaults: {
    port: number;
    maxPlayers: number;
    memoryMb?: number;
    /**
     * Consecutive ports one server uses (e.g. 2 when it also listens on `port + 1`). New servers of any game are
     * given a port range that does not overlap another server's. Default 1.
     */
    portStride?: number;
  };
  provision?: ProvisionSpec;
  launch: {
    /** `native` runs the executable directly; `java` runs it as `java -jar <executable>` with RAM flags. */
    runtime?: 'native' | 'java';
    executable: PlatformValue;
    args?: string[];
    discover?: LaunchDiscovery[];
  };
  /** Folders created for a new instance (e.g. `mods`); none by default. */
  instanceFolders?: string[];
  modLayout?: ModLayout;
  bridgeTargets?: BridgeTargets;
  /** Bundled packs only: the game offered when nothing else is chosen. */
  default?: boolean;
  playerActions?: PlayerActionSpec[];
  creationSettings?: CreationSetting[];
  quickCommands?: QuickCommand[];
  playerLists?: PlayerListSpec[];
  playerView?: PlayerView;
  /** Worlds/dimensions players can be in (labels, icons, filter chips). */
  dimensions?: DimensionSpec[];
  /** Ticks per second the server targets; enables the TPS card when the bridge reports TPS. */
  performance?: { tickRate: number };
  /**
   * How the message of the day (mapped by `configSync.map.motd`) is shown: `colorCodes` = § / & formatting codes,
   * `preview` = a server-list style preview with the server icon.
   */
  motd?: { colorCodes?: boolean; preview?: boolean };
  /** Development only: JSON file in the pack with sample `players` (and `inventory`) for simulated telemetry. */
  devMock?: string;
  /** Variants the bundled installer offers (requires a `driver.js` that implements it). */
  installer?: InstallerSpec;
  playerQueries?: PlayerQuery[];
  configSync?: ConfigSync;
  /** Loaders (or variants) a Telemetry Bridge artifact exists for. */
  bridgeLoaders?: string[];
  jvmFlagPresets?: ManifestJvmFlagPreset[];
  modSources?: ManifestModSource[];
  /** Icon file the game itself shows (e.g. a server list); absent = the icon is only shown inside Hosty. */
  serverIcon?: ServerIconSpec;
  /** Files whose presence marks a valid installation (also used to recognise imported folders). */
  detect?: string[];
  logs?: {
    ready?: string | string[];
    /** Must expose the player name as the named group `username` (or capture group 1). */
    join?: string | string[];
    leave?: string | string[];
    /** Dimension / world label shown for players joined through log parsing. */
    dimension?: string;
  };
  /** `listPlayers`: console command that makes the server print who is online (offered as "refresh list"). */
  /** `broadcast`: console command that announces `{{message}}` to every player (used before scheduled restarts). */
  commands?: { stop?: string; save?: string | null; listPlayers?: string; broadcast?: string };
  /** Paths (relative to the instance) a backup contains. Without it the whole instance is zipped. */
  backup?: { paths: string[] };
  configFiles?: ManifestConfigFile[];
  setup?: ManifestSetupField[];
  capabilities?: Partial<GameCapabilities>;
  modFormat?: string;
  /** Extra translations merged into the UI: `{ en: { "my.key": "..." } }`. */
  i18n?: Record<string, Record<string, string>>;
}

/** A square PNG the game reads from the instance folder. */
export interface ServerIconSpec {
  /** Path relative to the instance folder, e.g. `server-icon.png`. */
  file: string;
  /** Exact width and height in pixels the game accepts. */
  size: number;
}

export interface ManifestValidation {
  ok: boolean;
  errors: string[];
  manifest?: GameManifest;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MAX_PORT_STRIDE = 10;
const FIELD_TYPES = new Set(['select', 'text', 'secret', 'number', 'toggle', 'custom']);
const CONFIG_FORMATS = new Set<ConfigFormat>(['properties', 'ini', 'json', 'toml', 'lines']);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isLocalized = (value: unknown): boolean =>
  typeof value === 'string' ||
  (isObject(value) && Object.values(value).every((entry) => typeof entry === 'string'));

const isStringList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isPlatformValue = (value: unknown): boolean =>
  typeof value === 'string' ||
  (isObject(value) && Object.values(value).every((entry) => typeof entry === 'string'));

export const isSafeRelativePath = (value: unknown): boolean =>
  typeof value === 'string' &&
  value.length > 0 &&
  !value.includes('\0') &&
  !value.startsWith('/') &&
  !value.startsWith('\\') &&
  !/^[a-zA-Z]:/.test(value) &&
  !value.split(/[\\/]/).includes('..');

const checkPatterns = (label: string, value: unknown, errors: string[]): void => {
  if (value === undefined) return;
  const list = typeof value === 'string' ? [value] : value;
  if (!isStringList(list)) {
    errors.push(`${label} must be a regular expression string or a list of strings`);
    return;
  }
  for (const pattern of list as string[]) {
    try {
      new RegExp(pattern, 'i');
    } catch {
      errors.push(`${label} contains an invalid regular expression: ${pattern}`);
    }
  }
};

/** Validates untrusted JSON against the manifest contract and returns every problem found. */
export function validateManifest(raw: unknown): ManifestValidation {
  const errors: string[] = [];
  if (!isObject(raw)) return { ok: false, errors: ['The manifest must be a JSON object'] };

  if (raw.apiVersion !== GAME_PACK_API_VERSION) {
    errors.push(`apiVersion must be ${GAME_PACK_API_VERSION} (got ${JSON.stringify(raw.apiVersion)})`);
  }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    errors.push('id must be 2-40 chars of lowercase letters, digits and dashes');
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) errors.push('name is required');
  if (typeof raw.version !== 'string' || !raw.version.trim()) errors.push('version is required');
  if (raw.logo !== undefined && !isSafeRelativePath(raw.logo)) errors.push('logo must be a relative path inside the pack');
  if (raw.description !== undefined && !isLocalized(raw.description)) errors.push('description must be text or a language map');
  if (raw.author !== undefined) {
    const author = raw.author;
    const validUrl = (value: unknown): boolean => {
      if (typeof value !== 'string') return false;
      try {
        return new URL(value).protocol === 'https:';
      } catch {
        return false;
      }
    };
    if (!isObject(author) || typeof author.name !== 'string' || !author.name.trim() || (author.url !== undefined && !validUrl(author.url))) {
      errors.push('author must be { name, url? } with an https url');
    }
  }
  if (raw.status !== undefined && !['available', 'beta', 'coming_soon'].includes(String(raw.status))) {
    errors.push('status must be available, beta or coming_soon');
  }

  const defaults = raw.defaults;
  if (
    !isObject(defaults) ||
    !Number.isInteger(defaults.port) ||
    (defaults.port as number) < 1 ||
    (defaults.port as number) > 65535 ||
    !Number.isInteger(defaults.maxPlayers) ||
    (defaults.maxPlayers as number) < 1
  ) {
    errors.push('defaults.port (1-65535) and defaults.maxPlayers (>= 1) are required integers');
  }
  if (
    isObject(defaults) &&
    defaults.portStride !== undefined &&
    (!Number.isInteger(defaults.portStride) || (defaults.portStride as number) < 1 || (defaults.portStride as number) > MAX_PORT_STRIDE)
  ) {
    errors.push(`defaults.portStride must be an integer between 1 and ${MAX_PORT_STRIDE}`);
  }

  const launch = raw.launch;
  if (!isObject(launch) || !isPlatformValue(launch.executable) || launch.executable === '') {
    errors.push('launch.executable is required');
  } else {
    if (launch.args !== undefined && !isStringList(launch.args)) errors.push('launch.args must be a list of strings');
    if (launch.runtime !== undefined && !['native', 'java'].includes(String(launch.runtime))) {
      errors.push('launch.runtime must be native or java');
    }
  }

  if (isObject(launch) && launch.discover !== undefined) {
    const discover = launch.discover;
    const argOk = (arg: unknown) =>
      typeof arg === 'string' ||
      (isObject(arg) && typeof arg.arg === 'string' && isSafeRelativePath(arg.ifExists));
    if (
      !Array.isArray(discover) ||
      !discover.every(
        (entry) =>
          isObject(entry) &&
          isSafeRelativePath(entry.glob) &&
          (entry.platform === undefined || ['win32', 'linux', 'darwin'].includes(String(entry.platform))) &&
          (entry.mode === undefined || ['args', 'jar'].includes(String(entry.mode))) &&
          (entry.args === undefined || (Array.isArray(entry.args) && entry.args.every(argOk))) &&
          (entry.variants === undefined ||
            (Array.isArray(entry.variants) && entry.variants.every((variant) => typeof variant === 'string' && variant !== '')))
      )
    ) {
      errors.push('launch.discover must be a list of { glob (relative), platform?, exclude?, mode?, args?, variants? }');
    } else {
      for (const entry of discover as Array<Record<string, unknown>>) {
        if (entry.exclude !== undefined) checkPatterns('launch.discover.exclude', entry.exclude, errors);
      }
    }
  }

  if (raw.playerActions !== undefined) {
    const actions = raw.playerActions;
    const paramOk = (param: unknown) =>
      isObject(param) &&
      typeof param.id === 'string' &&
      isLocalized(param.label) &&
      ['text', 'number', 'select'].includes(String(param.type));
    if (
      !Array.isArray(actions) ||
      !actions.every(
        (action) =>
          isObject(action) &&
          typeof action.id === 'string' &&
          isLocalized(action.label) &&
          (typeof action.command === 'string' ||
            (isStringList(action.command) && (action.command as string[]).length > 0) ||
            (action.command === undefined && typeof action.bridgeAction === 'string')) &&
          (action.bridgeAction === undefined || typeof action.bridgeAction === 'string') &&
          (action.icon === undefined || typeof action.icon === 'string') &&
          (action.quick === undefined || typeof action.quick === 'boolean') &&
          (action.params === undefined || (Array.isArray(action.params) && action.params.every(paramOk)))
      )
    ) {
      errors.push('playerActions must be a list of { id, label, command (text or list) and/or bridgeAction, params?, quick?, icon? }');
    }
  }

  if (raw.devMock !== undefined && !isSafeRelativePath(raw.devMock)) errors.push('devMock must be a relative path inside the pack');

  if (raw.motd !== undefined) {
    const motd = raw.motd;
    if (
      !isObject(motd) ||
      (motd.colorCodes !== undefined && typeof motd.colorCodes !== 'boolean') ||
      (motd.preview !== undefined && typeof motd.preview !== 'boolean')
    ) {
      errors.push('motd must be { colorCodes?: boolean, preview?: boolean }');
    }
  }

  if (raw.installer !== undefined) {
    const installer = raw.installer;
    const variantOk = (variant: unknown) =>
      isObject(variant) &&
      typeof variant.id === 'string' &&
      typeof variant.name === 'string' &&
      typeof variant.automatic === 'boolean' &&
      (variant.group === undefined || isLocalized(variant.group)) &&
      (variant.url === undefined || typeof variant.url === 'string');
    const java = isObject(installer) ? installer.javaRequirements : undefined;
    if (
      !isObject(installer) ||
      !Array.isArray(installer.variants) ||
      installer.variants.length === 0 ||
      !installer.variants.every(variantOk) ||
      (installer.fileTypes !== undefined && !isStringList(installer.fileTypes)) ||
      (java !== undefined &&
        (!isObject(java) ||
          typeof java.default !== 'number' ||
          !Array.isArray(java.versions) ||
          !java.versions.every((entry) => isObject(entry) && typeof entry.from === 'string' && typeof entry.java === 'number')))
    ) {
      errors.push('installer must be { variants: [{ id, name, automatic, group?, url? }], defaultVariant?, fileTypes?, javaRequirements? }');
    }
  }

  if (raw.performance !== undefined) {
    const performance = raw.performance;
    if (!isObject(performance) || typeof performance.tickRate !== 'number' || performance.tickRate <= 0) {
      errors.push('performance must be { tickRate (> 0) }');
    }
  }

  if (raw.dimensions !== undefined) {
    const dimensions = raw.dimensions;
    if (
      !Array.isArray(dimensions) ||
      !dimensions.every(
        (dimension) =>
          isObject(dimension) &&
          typeof dimension.id === 'string' &&
          isLocalized(dimension.label) &&
          (dimension.aliases === undefined || isStringList(dimension.aliases)) &&
          (dimension.icon === undefined || isSafeRelativePath(dimension.icon))
      )
    ) {
      errors.push('dimensions must be a list of { id, label, aliases?, icon? (relative path) }');
    }
  }

  if (raw.instanceFolders !== undefined) {
    if (!isStringList(raw.instanceFolders) || !(raw.instanceFolders as string[]).every(isSafeRelativePath)) {
      errors.push('instanceFolders must be a list of relative folder names');
    }
  }
  if (raw.modLayout !== undefined) {
    const layout = raw.modLayout;
    if (
      !isObject(layout) ||
      (layout.modsDir !== undefined && !isSafeRelativePath(layout.modsDir)) ||
      (layout.configDir !== undefined && !isSafeRelativePath(layout.configDir)) ||
      (layout.fileTypes !== undefined && !isStringList(layout.fileTypes))
    ) {
      errors.push('modLayout must be { modsDir?, configDir?, fileTypes? } with relative paths');
    }
  }
  if (raw.bridgeTargets !== undefined) {
    const targets = raw.bridgeTargets;
    if (
      !isObject(targets) ||
      !Object.values(targets).every(
        (target) => isObject(target) && isSafeRelativePath(target.dir) && isSafeRelativePath(target.asset)
      )
    ) {
      errors.push('bridgeTargets must map loaders to { dir, asset } with relative paths');
    }
  }

  if (raw.creationSettings !== undefined) {
    const settings = raw.creationSettings;
    if (
      !Array.isArray(settings) ||
      !settings.every(
        (setting) =>
          isObject(setting) &&
          typeof setting.id === 'string' &&
          isLocalized(setting.label) &&
          ['select', 'text', 'number'].includes(String(setting.type)) &&
          isSafeRelativePath(setting.file) &&
          typeof setting.key === 'string'
      )
    ) {
      errors.push('creationSettings must be a list of { id, label, type, file (relative), key }');
    }
  }

  if (raw.quickCommands !== undefined) {
    const quick = raw.quickCommands;
    if (
      !Array.isArray(quick) ||
      !quick.every((item) => isObject(item) && typeof item.label === 'string' && typeof item.command === 'string')
    ) {
      errors.push('quickCommands must be a list of { label, command }');
    }
  }

  if (raw.playerLists !== undefined) {
    const lists = raw.playerLists;
    const listIds = new Set<string>();
    const commandOk = (value: unknown) => typeof value === 'string' && value.includes('{{value}}');
    const listOk = (list: unknown): boolean => {
      if (!isObject(list) || typeof list.id !== 'string' || !ID_PATTERN.test(list.id) || listIds.has(list.id)) return false;
      listIds.add(list.id);
      const toggle = list.toggle;
      return (
        isLocalized(list.label) &&
        (list.description === undefined || isLocalized(list.description)) &&
        (list.icon === undefined || typeof list.icon === 'string') &&
        isSafeRelativePath(list.file) &&
        typeof list.key === 'string' &&
        list.key !== '' &&
        (list.details === undefined || (Array.isArray(list.details) && list.details.every((field) => typeof field === 'string'))) &&
        (list.valueType === undefined || list.valueType === 'player' || list.valueType === 'ip') &&
        commandOk(list.add) &&
        commandOk(list.remove) &&
        (list.reason === undefined || typeof list.reason === 'boolean') &&
        (toggle === undefined ||
          (isObject(toggle) &&
            isSafeRelativePath(toggle.configFile) &&
            typeof toggle.key === 'string' &&
            typeof toggle.on === 'string' &&
            typeof toggle.off === 'string'))
      );
    };
    if (!Array.isArray(lists) || !lists.every(listOk)) {
      errors.push(
        'playerLists must be a list of { id (unique), label, file (relative), key, add and remove (with {{value}}), description?, icon?, details?, valueType?, reason?, toggle? }'
      );
    }
  }

  if (raw.playerView !== undefined && !isObject(raw.playerView)) errors.push('playerView must be an object');

  if (raw.playerQueries !== undefined) {
    const queries = raw.playerQueries;
    if (
      !Array.isArray(queries) ||
      !queries.every(
        (query) =>
          isObject(query) &&
          typeof query.id === 'string' &&
          typeof query.command === 'string' &&
          typeof query.pattern === 'string' &&
          isObject(query.fields) &&
          Object.values(query.fields).every((kind) => kind === 'number' || kind === 'string')
      )
    ) {
      errors.push('playerQueries must be a list of { id, command, pattern, fields }');
    } else {
      for (const query of queries as Array<Record<string, unknown>>) {
        checkPatterns(`playerQueries.${String(query.id)}.pattern`, query.pattern, errors);
        if (typeof query.pattern === 'string' && !query.pattern.includes('(?<username>')) {
          errors.push(`playerQueries.${String(query.id)}.pattern must define the named group "username"`);
        }
      }
    }
  }

  if (raw.configSync !== undefined) {
    const sync = raw.configSync;
    if (!isObject(sync) || !isSafeRelativePath(sync.file) || !['properties', 'ini', 'json', 'toml'].includes(String(sync.format)) || !isObject(sync.map)) {
      errors.push('configSync must be { file (relative), format (properties|ini|json|toml), map }');
    }
  }

  if (raw.serverIcon !== undefined) {
    const icon = raw.serverIcon;
    if (
      !isObject(icon) ||
      !isSafeRelativePath(icon.file) ||
      !String(icon.file).toLowerCase().endsWith('.png') ||
      !Number.isInteger(icon.size) ||
      (icon.size as number) < 16 ||
      (icon.size as number) > 1024
    ) {
      errors.push('serverIcon must be { file (relative .png), size (16-1024) }');
    }
  }
  if (raw.backup !== undefined) {
    const backup = raw.backup;
    if (!isObject(backup) || !Array.isArray(backup.paths) || !backup.paths.every(isSafeRelativePath)) {
      errors.push('backup must be { paths: list of relative paths }');
    }
  }
  if (raw.bridgeLoaders !== undefined && !isStringList(raw.bridgeLoaders)) {
    errors.push('bridgeLoaders must be a list of strings');
  }

  if (raw.provision !== undefined) {
    const provision = raw.provision;
    const valid =
      isObject(provision) &&
      (provision.type === 'none' ||
        (provision.type === 'steamcmd' &&
          Number.isInteger(provision.appId) &&
          (provision.branchField === undefined || typeof provision.branchField === 'string')) ||
        (provision.type === 'download' &&
          typeof provision.url === 'string' &&
          /^https:\/\//i.test(provision.url) &&
          (provision.filename === undefined || typeof provision.filename === 'string') &&
          (provision.sha256 === undefined || /^[a-f0-9]{64}$/i.test(String(provision.sha256)))));
    if (!valid) {
      errors.push(
        'provision must be { "type": "none" }, { "type": "steamcmd", "appId": <number> } or { "type": "download", "url": "https://...", "sha256"?: <hex> }'
      );
    }
  }

  if (raw.detect !== undefined && !(isStringList(raw.detect) && (raw.detect as string[]).every(isSafeRelativePath))) {
    errors.push('detect must be a list of relative file paths');
  }

  if (raw.logs !== undefined) {
    if (!isObject(raw.logs)) {
      errors.push('logs must be an object');
    } else {
      checkPatterns('logs.ready', raw.logs.ready, errors);
      checkPatterns('logs.join', raw.logs.join, errors);
      checkPatterns('logs.leave', raw.logs.leave, errors);
      if (raw.logs.dimension !== undefined && typeof raw.logs.dimension !== 'string') errors.push('logs.dimension must be a string');
    }
  }

  if (raw.configFiles !== undefined) {
    const files = raw.configFiles;
    if (
      !Array.isArray(files) ||
      !files.every((file) => isObject(file) && isSafeRelativePath(file.path) && CONFIG_FORMATS.has(file.format as ConfigFormat))
    ) {
      errors.push('configFiles must be a list of { path (relative), format (properties|ini|json|toml|lines) }');
    }
  }

  if (raw.setup !== undefined) {
    const fields = raw.setup;
    if (
      !Array.isArray(fields) ||
      !fields.every(
        (field) =>
          isObject(field) && typeof field.id === 'string' && FIELD_TYPES.has(String(field.type)) && isLocalized(field.label)
      )
    ) {
      errors.push('setup must be a list of { id, type, label }');
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors: [], manifest: raw as unknown as GameManifest };
}
