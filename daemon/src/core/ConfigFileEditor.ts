import fs from 'fs';
import path from 'path';
import TOML from '@iarna/toml';
import { DaemonError } from '../errors';

export type EditableFormat = 'properties' | 'ini' | 'json' | 'toml' | 'lines';
export type ConfigScalar = string | number | boolean;

export interface ConfigEntry {
  key: string;
  value: ConfigScalar;
  type: 'boolean' | 'number' | 'string';
}

const entryType = (value: ConfigScalar): ConfigEntry['type'] =>
  typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const writeTextAtomic = (file: string, content: string): void => {
  const temp = `${file}.tmp`;
  const fd = fs.openSync(temp, 'w');
  try {
    fs.writeSync(fd, content, null, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
    fs.copyFileSync(temp, file);
    fs.rmSync(temp, { force: true });
  }
};

const coerce = (raw: string): ConfigScalar => {
  const trimmed = raw.trim();
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
  if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    const unsigned = trimmed.startsWith('-') ? trimmed.slice(1) : trimmed;
    // Keep strings with leading zeros (e.g. "007") intact.
    if (unsigned.length > 1 && unsigned.startsWith('0') && !unsigned.startsWith('0.')) return raw;
    const num = Number(trimmed);
    if (!trimmed.includes('.') && !Number.isSafeInteger(num)) return raw;
    if (Number.isFinite(num)) return num;
  }
  return raw;
};

/** Resolves a declared config file inside an instance, refusing anything that escapes it. */
export function resolveConfigPath(instanceDir: string, relative: string): string {
  const base = path.resolve(instanceDir);
  const target = path.resolve(base, relative);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new DaemonError('INVALID_FILENAME', `Config path "${relative}" is outside the server folder.`);
  }
  return target;
}

// ---- properties / ini (line based so comments, order and sections survive edits) -----------------

interface KeyValueLine {
  index: number;
  section: string;
  key: string;
  value: string;
}

const SECTION = /^\s*\[([^\]]+)\]\s*$/;

function scanKeyValues(lines: string[]): KeyValueLine[] {
  const found: KeyValueLine[] = [];
  let section = '';
  lines.forEach((line, index) => {
    const sectionMatch = SECTION.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      return;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//')) return;
    const separator = line.indexOf('=');
    if (separator <= 0) return;
    found.push({ index, section, key: line.slice(0, separator).trim(), value: line.slice(separator + 1) });
  });
  return found;
}

const displayKey = (item: KeyValueLine) => (item.section ? `${item.section}.${item.key}` : item.key);

function readKeyValueFile(content: string): ConfigEntry[] {
  return scanKeyValues(content.split(/\r?\n/)).map((item) => {
    const value = coerce(item.value);
    return { key: displayKey(item), value, type: entryType(value) };
  });
}

function writeKeyValueFile(content: string, updates: Record<string, ConfigScalar>): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const remaining = new Map(Object.entries(updates));

  for (const item of scanKeyValues(lines)) {
    const name = displayKey(item);
    if (remaining.has(name)) {
      lines[item.index] = `${item.key}=${String(remaining.get(name))}`;
      remaining.delete(name);
    }
  }
  // Insert missing keys: dotted keys go under their [section] (creating it if absent); top-level keys append.
  const sectionInserts = new Map<string, string[]>();
  for (const [key, value] of remaining) {
    const dot = key.indexOf('.');
    if (dot > 0) {
      const section = key.slice(0, dot);
      const subKey = key.slice(dot + 1);
      if (subKey) {
        const list = sectionInserts.get(section) ?? [];
        list.push(`${subKey}=${String(value)}`);
        sectionInserts.set(section, list);
        continue;
      }
    }
    lines.push(`${key}=${String(value)}`);
  }
  for (const [section, newLines] of sectionInserts) {
    let sectionEnd = -1;
    let inTarget = false;
    for (let i = 0; i < lines.length; i += 1) {
      const match = SECTION.exec(lines[i]);
      if (match) {
        if (inTarget) {
          sectionEnd = i;
          break;
        }
        if (match[1].trim() === section) inTarget = true;
      }
    }
    if (inTarget) {
      let insertAt = sectionEnd >= 0 ? sectionEnd : lines.length;
      while (insertAt > 0 && lines[insertAt - 1] === '') insertAt -= 1;
      lines.splice(insertAt, 0, ...newLines);
    } else {
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
      lines.push(`[${section}]`, ...newLines);
    }
  }
  return lines.join(eol);
}

// ---- json / toml (flattened to dot paths) --------------------------------------------------------

function flatten(value: unknown, prefix = ''): ConfigEntry[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  const entries: ConfigEntry[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') {
      entries.push({ key: name, value: child, type: entryType(child) });
    } else if (child && typeof child === 'object' && !Array.isArray(child)) {
      entries.push(...flatten(child, name));
    }
  }
  return entries;
}

/** Sets a dotted path. Editing never creates structure; `createMissing` (config sync) does. */
function setByPath(target: Record<string, unknown>, dotted: string, value: ConfigScalar, createMissing = false): void {
  const parts = dotted.split('.');
  if (parts.some((part) => FORBIDDEN_KEYS.has(part))) return;
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const segment = parts[i];
    let next = Object.prototype.hasOwnProperty.call(cursor, segment) ? cursor[segment] : undefined;
    if (next === undefined && createMissing) {
      next = {};
      cursor[segment] = next;
    }
    if (next === null || typeof next !== 'object' || Array.isArray(next)) return;
    cursor = next as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (Object.prototype.hasOwnProperty.call(cursor, leaf) || createMissing) cursor[leaf] = value;
}

// ---- public API ----------------------------------------------------------------------------------

export function readConfigFile(file: string, format: EditableFormat): ConfigEntry[] {
  if (!fs.existsSync(file)) throw new DaemonError('CONFIG_NOT_FOUND', `Config file "${path.basename(file)}" does not exist yet.`);
  const content = fs.readFileSync(file, 'utf-8');

  switch (format) {
    case 'properties':
    case 'ini':
      return readKeyValueFile(content);
    case 'json':
      try {
        return flatten(JSON.parse(content));
      } catch (error) {
        throw new DaemonError('INVALID_PAYLOAD', `Invalid JSON in ${path.basename(file)}: ${(error as Error).message}`);
      }
    case 'toml':
      try {
        return flatten(TOML.parse(content));
      } catch (error) {
        throw new DaemonError('INVALID_PAYLOAD', `Invalid TOML in ${path.basename(file)}: ${(error as Error).message}`);
      }
    default:
      throw new DaemonError('INVALID_PAYLOAD', `Files in "${format}" format cannot be edited here.`);
  }
}

export function writeConfigFile(
  file: string,
  format: EditableFormat,
  updates: Record<string, ConfigScalar>,
  options: { createMissing?: boolean } = {}
): void {
  if (!fs.existsSync(file)) throw new DaemonError('CONFIG_NOT_FOUND', `Config file "${path.basename(file)}" does not exist yet.`);
  const content = fs.readFileSync(file, 'utf-8');

  switch (format) {
    case 'properties':
    case 'ini':
      writeTextAtomic(file, writeKeyValueFile(content, updates));
      return;
    case 'json': {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(content) as Record<string, unknown>;
      } catch (error) {
        throw new DaemonError('INVALID_PAYLOAD', `Invalid JSON in ${path.basename(file)}: ${(error as Error).message}`);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new DaemonError('INVALID_PAYLOAD', `Invalid JSON object in ${path.basename(file)}.`);
      }
      for (const [key, value] of Object.entries(updates)) setByPath(data, key, value, options.createMissing);
      writeTextAtomic(file, JSON.stringify(data, null, 2));
      return;
    }
    case 'toml': {
      let data: Record<string, unknown>;
      try {
        data = TOML.parse(content) as unknown as Record<string, unknown>;
      } catch (error) {
        throw new DaemonError('INVALID_PAYLOAD', `Invalid TOML in ${path.basename(file)}: ${(error as Error).message}`);
      }
      for (const [key, value] of Object.entries(updates)) setByPath(data, key, value, options.createMissing);
      writeTextAtomic(file, TOML.stringify(data as TOML.JsonMap));
      return;
    }
    default:
      throw new DaemonError('INVALID_PAYLOAD', `Files in "${format}" format cannot be edited here.`);
  }
}
