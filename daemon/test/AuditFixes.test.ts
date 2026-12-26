import AdmZip from 'adm-zip';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { BackupManager, BACKUPS_DIR_NAME } from '../src/core/BackupManager';
import { readConfigFile, writeConfigFile } from '../src/core/ConfigFileEditor';
import { validateInstanceSettingsPatch } from '../src/core/InstanceManager';
import { ModFileManager } from '../src/core/ModFileManager';
import { readPlayerList } from '../src/core/PlayerLists';
import { ProcessSupervisor } from '../src/core/ProcessSupervisor';
import { CATALOG_API_VERSION, fetchCatalog } from '../src/core/catalog/Catalog';
import { isSafeRelativePath } from '../src/core/gamepacks/manifest';
import { MANIFEST_FILE, PackLoader } from '../src/core/gamepacks/PackLoader';
import { buildSteamCmdArgs } from '../src/provisioning/SteamCmd';

const tempDirs: string[] = [];
const makeTemp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('isSafeRelativePath', () => {
  it('accepts clean relative paths', () => {
    expect(isSafeRelativePath('logo.png')).toBe(true);
    expect(isSafeRelativePath('assets/icon.png')).toBe(true);
    expect(isSafeRelativePath('config\\server.ini')).toBe(true);
  });

  it('rejects absolute, Windows root, UNC, null-byte and traversal paths', () => {
    expect(isSafeRelativePath('/etc/passwd')).toBe(false);
    expect(isSafeRelativePath('\\Windows\\System32')).toBe(false);
    expect(isSafeRelativePath('\\\\server\\share\\file')).toBe(false);
    expect(isSafeRelativePath('C:\\secret.txt')).toBe(false);
    expect(isSafeRelativePath('C:secret.txt')).toBe(false);
    expect(isSafeRelativePath('foo\0bar')).toBe(false);
    expect(isSafeRelativePath('../outside')).toBe(false);
    expect(isSafeRelativePath('a\\..\\b')).toBe(false);
    expect(isSafeRelativePath('')).toBe(false);
  });
});

describe('buildSteamCmdArgs', () => {
  it('allows valid beta branch names and omits stable', () => {
    const stable = buildSteamCmdArgs({ appId: 380870, branch: 'stable', installDir: '/srv' });
    expect(stable).not.toContain('-beta');
    const beta = buildSteamCmdArgs({ appId: 380870, branch: 'unstable_v1.2-rc1', installDir: '/srv' });
    expect(beta).toContain('-beta');
    expect(beta).toContain('unstable_v1.2-rc1');
  });

  it('rejects SteamCMD flag/command injection in branch', () => {
    expect(() => buildSteamCmdArgs({ appId: 380870, branch: 'beta +login attacker', installDir: '/srv' })).toThrow();
    expect(() => buildSteamCmdArgs({ appId: 380870, branch: '-betapassword', installDir: '/srv' })).toThrow();
  });
});

describe('BackupManager hardening', () => {
  it('creates a valid backup when tag contains only symbols and clamps NaN keep', () => {
    const dir = makeTemp('hosty-backup-');
    fs.writeFileSync(path.join(dir, 'world.dat'), 'hello');
    const manager = new BackupManager(dir);

    const first = manager.create(undefined, Number.NaN, '!!!');
    expect(first.name).toMatch(/^backup-[0-9TZ-]+\.zip$/);
    expect(manager.list().map((b) => b.name)).toContain(first.name);
  });

  it('rejects zip-slip entries during restore without writing outside instanceDir', () => {
    const dir = makeTemp('hosty-backup-slip-');
    const parent = path.dirname(dir);
    const escapedFile = path.join(parent, `hosty-escaped-${crypto.randomUUID()}.txt`);
    const backupsDir = path.join(dir, BACKUPS_DIR_NAME);
    fs.mkdirSync(backupsDir, { recursive: true });

    const name = 'backup-2026-01-01T00-00-00-000Z.zip';
    // AdmZip sanitizes `..` when adding entries; patch the stored filename bytes to simulate a malicious archive.
    const entryName = `a/../../../../../../${path.basename(escapedFile)}`;
    const safeName = `a/xxxxxxxxxxxxxxxxx/${path.basename(escapedFile)}`;
    const zip = new AdmZip();
    zip.addFile(safeName, Buffer.from('pwned'));
    const buf = zip.toBuffer();
    const from = Buffer.from(safeName);
    const to = Buffer.from(entryName);
    expect(from.length).toBe(to.length);
    for (let pos = buf.indexOf(from); pos >= 0; pos = buf.indexOf(from, pos + to.length)) {
      to.copy(buf, pos);
    }
    fs.writeFileSync(path.join(backupsDir, name), buf);

    const manager = new BackupManager(dir);
    expect(() => manager.restore(name)).toThrow(/escapes/i);
    expect(fs.existsSync(escapedFile)).toBe(false);
  });
});

describe('ConfigFileEditor and PlayerLists', () => {
  it('preserves large integer strings and leading zeros', () => {
    const dir = makeTemp('hosty-cfg-');
    const file = path.join(dir, 'server.properties');
    fs.writeFileSync(file, 'steamid=76561198012345678\ncode=007\nport=25565\n');
    const entries = Object.fromEntries(readConfigFile(file, 'properties').map((e) => [e.key, e.value]));
    expect(entries.steamid).toBe('76561198012345678');
    expect(entries.code).toBe('007');
    expect(entries.port).toBe(25565);
  });

  it('inserts missing dotted INI keys under their section', () => {
    const dir = makeTemp('hosty-ini-');
    const file = path.join(dir, 'game.ini');
    fs.writeFileSync(file, '[Server]\nPort=7777\n');
    writeConfigFile(file, 'ini', { 'Server.MaxPlayers': 32, 'Extra.Flag': true }, { createMissing: true });
    const content = fs.readFileSync(file, 'utf-8');
    expect(content).toContain('[Server]\nPort=7777\nMaxPlayers=32');
    expect(content).toContain('[Extra]\nFlag=true');
  });

  it('ignores prototype-pollution segments in JSON updates', () => {
    const dir = makeTemp('hosty-json-');
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ safe: true }));
    writeConfigFile(file, 'json', { '__proto__.polluted': true, 'constructor.prototype.polluted': true }, { createMissing: true });
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ safe: true });
  });

  it('returns null toggle when backing config file is corrupt', () => {
    const dir = makeTemp('hosty-pl-');
    fs.writeFileSync(path.join(dir, 'cfg.json'), '{not json');
    const state = readPlayerList(
      dir,
      {
        id: 'whitelist',
        label: 'Whitelist',
        file: 'wl.json',
        key: 'name',
        add: 'add {value}',
        remove: 'remove {value}',
        toggle: { configFile: 'cfg.json', key: 'enabled', on: 'on', off: 'off' }
      },
      { 'cfg.json': 'json' }
    );
    expect(state.enabled).toBeNull();
  });
});

describe('validateInstanceSettingsPatch', () => {
  it('rejects unsafe or inconsistent fields', () => {
    expect(() => validateInstanceSettingsPatch({ port: 0 })).toThrow();
    expect(() => validateInstanceSettingsPatch({ port: 70000 })).toThrow();
    expect(() => validateInstanceSettingsPatch({ minRamMb: 4096, maxRamMb: 2048 })).toThrow();
    expect(() => validateInstanceSettingsPatch({ minRamMb: 4096 }, { minRamMb: 1024, maxRamMb: 2048 })).toThrow();
    expect(() => validateInstanceSettingsPatch({ backupsKept: 0 })).toThrow();
    expect(() => validateInstanceSettingsPatch({ jvmArgs: '-Xmx2G' })).toThrow();
    expect(() => validateInstanceSettingsPatch({ launchFile: '../../evil.jar' })).toThrow();
    expect(() => validateInstanceSettingsPatch({ gameConfig: { nested: { bad: true } } })).toThrow();
  });
});

describe('ModFileManager', () => {
  it('rejects colons (Windows ADS) in mod filenames', () => {
    expect(() => ModFileManager.validateModFilename('mod.jar:hidden', { fileTypes: ['.jar'] })).toThrow();
  });
});

describe('PackLoader cache eviction', () => {
  it('reloads updated driver.js code without stale require.cache', () => {
    const gamesDir = makeTemp('hosty-games-');
    const packDir = path.join(gamesDir, 'cache-test');
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(
      path.join(packDir, MANIFEST_FILE),
      JSON.stringify({
        apiVersion: 1,
        id: 'cache-test',
        name: 'Cache Test',
        version: '1.0.0',
        defaults: { port: 25565, maxPlayers: 10 },
        launch: { executable: 'server.exe' }
      })
    );
    const driverFile = path.join(packDir, 'driver.js');
    fs.writeFileSync(driverFile, 'exports.createDriver = () => ({ buildStopCommand: () => "stop-v1\\n" });');

    const loader = new PackLoader(gamesDir);
    expect(loader.trust('cache-test')).toBe(true);
    const first = loader.load()[0];
    expect(first.driver?.buildStopCommand()).toBe('stop-v1\n');

    fs.writeFileSync(driverFile, 'exports.createDriver = () => ({ buildStopCommand: () => "stop-v2\\n" });');
    expect(loader.trust('cache-test')).toBe(true);
    const second = loader.load()[0];
    expect(second.driver?.buildStopCommand()).toBe('stop-v2\n');
  });
});

describe('ProcessSupervisor console log rotation & tail read', () => {
  it('rotates console.log past 5 MB and reads only the tail', () => {
    const dir = makeTemp('hosty-sup-');
    const logDir = path.join(dir, '.hosty');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'console.log');
    fs.writeFileSync(logFile, `${'x'.repeat(5 * 1024 * 1024)}\nlast-line\n`);

    const sup = new ProcessSupervisor({
      id: 'test',
      workingDir: dir,
      jarFile: 'server.jar',
      javaPath: 'java',
      minRamMb: 512,
      maxRamMb: 1024,
      stopTimeoutMs: 1000,
      metricsIntervalMs: 1000,
      positionPollIntervalMs: 1000
    });
    expect(sup.getConsoleBuffer().at(-1)).toBe('last-line\r\n');

    sup.log('after-rotate');
    sup.flushConsoleLog();
    expect(fs.existsSync(`${logFile}.prev`)).toBe(true);
    expect(fs.readFileSync(logFile, 'utf-8')).toContain('after-rotate');
  });
});

describe('Catalog strict validation', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const signedFetch = (indexObj: unknown): typeof fetch => {
    const payload = Buffer.from(JSON.stringify(indexObj));
    const sig = crypto.sign(null, payload, privateKey).toString('base64');
    return (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith('index.json.sig')) return new Response(sig, { status: 200 });
      return new Response(payload, { status: 200 });
    }) as typeof fetch;
  };

  const validFile = (filePath: string) => ({
    path: filePath,
    sha256: 'a'.repeat(64),
    size: 10
  });

  it('rejects duplicate ids, invalid logo, and inconsistent hasCode', async () => {
    const dup = {
      apiVersion: CATALOG_API_VERSION,
      generatedAt: '2026-01-01T00:00:00Z',
      packs: [
        { id: 'alpha', name: 'A', version: '1.0.0', hasCode: false, logo: null, files: [validFile('hosty-game.json')] },
        { id: 'alpha', name: 'A2', version: '1.0.0', hasCode: false, logo: null, files: [validFile('hosty-game.json')] }
      ]
    };
    await expect(fetchCatalog({ baseUrl: 'https://example.test', publicKey: pubPem, fetchImpl: signedFetch(dup) })).rejects.toThrow(/duplicate/i);

    const badLogo = {
      apiVersion: CATALOG_API_VERSION,
      generatedAt: '2026-01-01T00:00:00Z',
      packs: [
        { id: 'alpha', name: 'A', version: '1.0.0', hasCode: false, logo: 'missing.png', files: [validFile('hosty-game.json')] }
      ]
    };
    await expect(fetchCatalog({ baseUrl: 'https://example.test', publicKey: pubPem, fetchImpl: signedFetch(badLogo) })).rejects.toThrow(/logo/i);

    const badCode = {
      apiVersion: CATALOG_API_VERSION,
      generatedAt: '2026-01-01T00:00:00Z',
      packs: [
        {
          id: 'alpha',
          name: 'A',
          version: '1.0.0',
          hasCode: false,
          logo: null,
          files: [validFile('hosty-game.json'), validFile('driver.js')]
        }
      ]
    };
    await expect(fetchCatalog({ baseUrl: 'https://example.test', publicKey: pubPem, fetchImpl: signedFetch(badCode) })).rejects.toThrow(/hasCode/i);
  });
});
