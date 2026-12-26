import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { IGameDriver } from '../drivers/IGameDriver';
import { DeclarativeGameDriver } from './DeclarativeDriver';
import { validateManifest, type GameManifest, type LocalizedText, type PackAuthor } from './manifest';
import { readJsonFile, writeJsonAtomic } from '../JsonStore';

export const MANIFEST_FILE = 'hosty-game.json';
export const DRIVER_FILE = 'driver.js';
const TRUST_FILE = '.trusted.json';

export interface PackInfo {
  id: string | null;
  name: string | null;
  version: string | null;
  /** Shown on the pack's card: who made it (with an optional https link), what it is and its category. */
  author: PackAuthor | null;
  description: LocalizedText | null;
  category: string | null;
  dir: string;
  /** The pack ships a `driver.js` that runs with full permissions. */
  hasCode: boolean;
  /** Code packs only run after the user approved this exact `driver.js` (by hash). */
  trusted: boolean;
  loaded: boolean;
  /** False when the user switched the game off: it is not registered and cannot be used for new servers. */
  enabled: boolean;
  errors: string[];
}

/** Context handed to a pack's `createDriver()` so it can extend the declarative base. */
export interface PackDriverContext {
  manifest: GameManifest;
  packDir: string;
  base: IGameDriver;
}

/** A pack may return only the methods it overrides, or a complete driver (e.g. a subclass of the declarative one). */
export type PackDriverFactory = (context: PackDriverContext) => Partial<IGameDriver> | IGameDriver | void;

interface TrustStore {
  [packId: string]: string;
}

const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const isPathInside = (dir: string, candidate: string): boolean => {
  const base = path.resolve(dir) + path.sep;
  const resolved = path.resolve(candidate);
  if (process.platform === 'win32') {
    return resolved.toLowerCase().startsWith(base.toLowerCase());
  }
  return resolved.startsWith(base);
};

const clearRequireCacheForPack = (req: NodeJS.Require, packDir: string, driverFile: string): void => {
  const resolvedDriver = path.resolve(driverFile);
  const normalizedDriver = process.platform === 'win32' ? resolvedDriver.toLowerCase() : resolvedDriver;
  for (const key of Object.keys(req.cache)) {
    const normalizedKey = process.platform === 'win32' ? path.resolve(key).toLowerCase() : path.resolve(key);
    if (normalizedKey === normalizedDriver || isPathInside(packDir, key)) {
      delete req.cache[key];
    }
  }
};

/** Scans a folder of game packs, validates them and turns them into drivers. */
export class PackLoader {
  constructor(private readonly gamesDir: string) {}

  private trustFile(): string {
    return path.join(this.gamesDir, TRUST_FILE);
  }

  private readTrust(): TrustStore {
    // An unreadable store only means nothing is trusted: code packs stay off until approved again.
    const stored = readJsonFile<TrustStore>(this.trustFile());
    return stored.status === 'ok' ? stored.value : {};
  }

  /** Records approval of the current `driver.js` of a pack. Returns false when there is nothing to trust. */
  public trust(packId: string): boolean {
    const dir = this.findPackDir(packId);
    if (!dir) return false;
    const driverFile = path.join(dir, DRIVER_FILE);
    if (!fs.existsSync(driverFile)) return false;

    const store = this.readTrust();
    store[packId] = sha256(driverFile);
    writeJsonAtomic(this.trustFile(), store);
    return true;
  }

  /** Copies a pack folder into the games folder after validating its manifest. Code is never auto-trusted. */
  public install(sourceDir: string): { id: string; dir: string } {
    const source = path.resolve(sourceDir);
    const manifestPath = path.join(source, MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`"${source}" does not contain ${MANIFEST_FILE}.`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (error) {
      throw new Error(`${MANIFEST_FILE} is not valid JSON: ${(error as Error).message}`);
    }
    const validation = validateManifest(raw);
    if (!validation.ok || !validation.manifest) throw new Error(validation.errors.join('; '));

    const id = validation.manifest.id;
    const target = path.join(this.gamesDir, id);
    fs.mkdirSync(this.gamesDir, { recursive: true });
    if (path.resolve(target) === source) throw new Error('This pack is already installed.');
    const suffix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const staging = path.join(this.gamesDir, `.installing-${id}-${suffix}`);
    const backup = path.join(this.gamesDir, `.replacing-${id}-${suffix}`);
    try {
      fs.cpSync(source, staging, {
        recursive: true,
        filter: (entry) => !['node_modules', '.git'].includes(path.basename(entry))
      });
      const hadExisting = fs.existsSync(target);
      if (hadExisting) fs.renameSync(target, backup);
      try {
        fs.renameSync(staging, target);
      } catch (error) {
        if (hadExisting && fs.existsSync(backup)) fs.renameSync(backup, target);
        throw error;
      }
      if (hadExisting) fs.rmSync(backup, { recursive: true, force: true });
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    // A replaced driver.js must be approved again.
    this.revoke(id);
    return { id, dir: target };
  }

  /** Removes an installed pack folder (never anything outside the games folder). */
  public uninstall(packId: string): boolean {
    const dir = this.findPackDir(packId);
    if (!dir) return false;
    const relative = path.relative(this.gamesDir, dir);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    this.revoke(packId);
    return true;
  }

  public revoke(packId: string): void {
    const store = this.readTrust();
    delete store[packId];
    if (fs.existsSync(this.gamesDir)) writeJsonAtomic(this.trustFile(), store);
  }

  private findPackDir(packId: string): string | null {
    if (!fs.existsSync(this.gamesDir)) return null;
    for (const entry of fs.readdirSync(this.gamesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(this.gamesDir, entry.name, MANIFEST_FILE);
      try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { id?: string };
        if (parsed.id === packId) return path.join(this.gamesDir, entry.name);
      } catch {
        // Not a readable pack folder
      }
    }
    return null;
  }

  /** Loads every pack under the games folder. Invalid or untrusted packs are reported, never executed. */
  public load(): Array<{ info: PackInfo; driver: IGameDriver | null }> {
    if (!fs.existsSync(this.gamesDir)) return [];

    const trust = this.readTrust();
    const results: Array<{ info: PackInfo; driver: IGameDriver | null }> = [];

    for (const entry of fs.readdirSync(this.gamesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(this.gamesDir, entry.name);
      const manifestPath = path.join(dir, MANIFEST_FILE);
      if (!fs.existsSync(manifestPath)) continue;

      const info: PackInfo = {
        id: null,
        name: null,
        version: null,
        author: null,
        description: null,
        category: null,
        dir,
        hasCode: fs.existsSync(path.join(dir, DRIVER_FILE)),
        trusted: false,
        loaded: false,
        enabled: true,
        errors: []
      };

      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      } catch (error) {
        info.errors.push(`${MANIFEST_FILE} is not valid JSON: ${(error as Error).message}`);
        results.push({ info, driver: null });
        continue;
      }

      const validation = validateManifest(raw);
      if (!validation.ok || !validation.manifest) {
        info.errors.push(...validation.errors);
        results.push({ info, driver: null });
        continue;
      }

      const manifest = validation.manifest;
      info.id = manifest.id;
      info.name = manifest.name;
      info.version = manifest.version;
      info.author = manifest.author ?? null;
      info.description = manifest.description ?? null;
      info.category = manifest.category ?? null;

      const base = new DeclarativeGameDriver(manifest, dir);
      let driver: IGameDriver = base;

      if (info.hasCode) {
        const driverFile = path.join(dir, DRIVER_FILE);
        info.trusted = trust[manifest.id] === sha256(driverFile);
        if (info.trusted) {
          try {
            const req = createRequire(driverFile);
            clearRequireCacheForPack(req, dir, driverFile);
            const required = req(driverFile) as
              | { createDriver?: PackDriverFactory; default?: PackDriverFactory }
              | PackDriverFactory;
            const factory = typeof required === 'function' ? required : (required.createDriver ?? required.default);
            const overrides = factory?.({ manifest, packDir: dir, base });
            if (overrides) driver = isCompleteDriver(overrides) ? overrides : mergeDriver(base, overrides);
          } catch (error) {
            info.errors.push(`${DRIVER_FILE} failed to load: ${(error as Error).message}`);
            results.push({ info, driver: null });
            continue;
          }
        }
        // Untrusted code is skipped, but the declarative part still works on its own.
      }

      info.loaded = true;
      results.push({ info, driver });
    }

    return results;
  }
}

const isCompleteDriver = (value: Partial<IGameDriver>): value is IGameDriver => 'id' in value && 'summary' in value;

/** Lets a pack override individual driver methods while inheriting the declarative behaviour. */
function mergeDriver(base: DeclarativeGameDriver, overrides: Partial<IGameDriver>): IGameDriver {
  const merged = Object.create(base) as IGameDriver;
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'id' || key === 'summary') continue; // identity comes from the manifest
    (merged as unknown as Record<string, unknown>)[key] =
      typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(merged) : value;
  }
  return merged;
}
