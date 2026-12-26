import AdmZip from 'adm-zip';
import fs from 'fs';
import path from 'path';

export interface BackupInfo {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

export const BACKUPS_DIR_NAME = path.join('.hosty', 'backups');
export const DEFAULT_BACKUPS_KEPT = 5;
const BACKUP_NAME_PATTERN = /^backup-[0-9TZ-]+(-[a-z0-9]+)?\.zip$/;
/** Never part of a backup: backups themselves and Hosty's own runtime state. */
const EXCLUDED_TOP_LEVEL = new Set(['.hosty']);
const SYMLINK_MODE = 0o120000;
const FILE_TYPE_MASK = 0o170000;

const isInside = (parent: string, child: string): boolean => {
  const resolvedParent = path.resolve(parent);
  const resolvedChild = path.resolve(child);
  const relative = path.relative(resolvedParent, resolvedChild);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const isInsideReal = (parent: string, child: string): boolean => {
  if (!isInside(parent, child)) return false;
  try {
    const realParent = fs.realpathSync(parent);
    const realChild = fs.realpathSync(child);
    return isInside(realParent, realChild);
  } catch {
    return false;
  }
};

const renameWithFallback = (temp: string, target: string): void => {
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
    fs.copyFileSync(temp, target);
    fs.rmSync(temp, { force: true });
  }
};

export class BackupManager {
  constructor(private readonly instanceDir: string) {}

  private get backupsDir(): string {
    return path.join(this.instanceDir, BACKUPS_DIR_NAME);
  }

  public list(): BackupInfo[] {
    if (!fs.existsSync(this.backupsDir)) return [];
    return fs
      .readdirSync(this.backupsDir)
      .filter((name) => BACKUP_NAME_PATTERN.test(name))
      .map((name) => {
        const stat = fs.statSync(path.join(this.backupsDir, name));
        return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  }

  /** Zips the declared paths (or the whole instance) and prunes old backups beyond `keep`. */
  public create(paths: string[] | undefined, keep = DEFAULT_BACKUPS_KEPT, tag?: string): BackupInfo {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const cleanTag = tag ? tag.replace(/[^a-z0-9]/gi, '').toLowerCase() : '';
    const suffix = cleanTag ? `-${cleanTag}` : '';
    const name = `backup-${stamp}${suffix}.zip`;
    const finalPath = path.join(this.backupsDir, name);
    const tempPath = `${finalPath}.tmp`;

    const zip = new AdmZip();
    const targets = paths && paths.length > 0 ? paths : fs.readdirSync(this.instanceDir).filter((entry) => !EXCLUDED_TOP_LEVEL.has(entry));
    for (const relative of targets) {
      const absolute = path.resolve(this.instanceDir, relative);
      if (!fs.existsSync(absolute) || !isInsideReal(this.instanceDir, absolute)) continue;
      if (fs.lstatSync(absolute).isSymbolicLink()) continue;
      if (fs.statSync(absolute).isDirectory()) zip.addLocalFolder(absolute, relative.replace(/\\/g, '/'));
      else zip.addLocalFile(absolute, path.dirname(relative) === '.' ? '' : path.dirname(relative).replace(/\\/g, '/'));
    }
    try {
      zip.writeZip(tempPath);
      renameWithFallback(tempPath, finalPath);
    } catch (error) {
      fs.rmSync(tempPath, { force: true });
      throw error;
    }
    this.prune(keep);

    const stat = fs.statSync(finalPath);
    return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
  }

  /** Verifies a backup name is valid and exists without modifying anything. */
  public assertExists(name: string): string {
    return this.resolveBackup(name);
  }

  /** Extracts a backup over the instance; the server must be stopped by the caller. */
  public restore(name: string): void {
    const file = this.resolveBackup(name);
    const zip = new AdmZip(file);
    const base = path.resolve(this.instanceDir);
    for (const entry of zip.getEntries()) {
      const entryName = entry.entryName;
      if (entryName.includes('\0') || /^[a-zA-Z]:/.test(entryName) || entryName.startsWith('/') || entryName.startsWith('\\')) {
        throw new Error(`Backup contains unsafe path: ${entryName}`);
      }
      const mode = (entry.header.attr >>> 16) & FILE_TYPE_MASK;
      if (mode === SYMLINK_MODE) {
        throw new Error(`Backup contains a symlink entry: ${entryName}`);
      }
      const target = path.resolve(base, entryName);
      if (target !== base && !isInside(base, target)) {
        throw new Error(`Backup entry escapes server directory: ${entryName}`);
      }
    }
    zip.extractAllTo(base, true);
  }

  public remove(name: string): void {
    fs.rmSync(this.resolveBackup(name), { force: true });
  }

  private prune(keep: number): void {
    const safeKeep = Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : DEFAULT_BACKUPS_KEPT;
    for (const stale of this.list().slice(safeKeep)) {
      fs.rmSync(path.join(this.backupsDir, stale.name), { force: true });
    }
  }

  private resolveBackup(name: string): string {
    if (!BACKUP_NAME_PATTERN.test(name)) throw new Error('Invalid backup name.');
    const file = path.join(this.backupsDir, name);
    if (!fs.existsSync(file) || !isInsideReal(this.backupsDir, file)) {
      throw new Error(`Backup "${name}" does not exist.`);
    }
    return file;
  }
}
