// Verifies a built signed pack catalog directory.
// Usage: node catalog/scripts/verify-catalog.mjs --dir <catalog-dir> [--pubkey <pem-path>]
// Exits 0 on success and non-zero on any signature, manifest, hash, size, or unsigned-file error.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INDEX_API_VERSION,
  PACK_ID_PATTERN,
  SHA256_PATTERN,
  isSafeRelativePath,
  listPackFiles,
  validatePackManifest
} from './catalog-validate.mjs';

const DEFAULT_KEY_TS = resolve(dirname(fileURLToPath(import.meta.url)), '../../daemon/src/core/catalog/catalogKey.ts');

function parseArgs(argv) {
  const args = new Map();
  for (let index = 2; index < argv.length; index += 2) {
    args.set(argv[index], argv[index + 1]);
  }
  return args;
}

function loadDefaultPublicKey() {
  const source = readFileSync(DEFAULT_KEY_TS, 'utf-8');
  const match = /export const CATALOG_PUBLIC_KEY\s*=\s*`([\s\S]*?)`/.exec(source);
  if (!match || !match[1].includes('BEGIN PUBLIC KEY')) {
    throw new Error(`Could not extract CATALOG_PUBLIC_KEY from ${DEFAULT_KEY_TS}`);
  }
  return match[1].trim();
}

function fail(errors) {
  console.error(`[catalog:verify] FAILED (${errors.length} error${errors.length === 1 ? '' : 's'}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

const args = parseArgs(process.argv);
const dirArg = args.get('--dir');
const pubkeyArg = args.get('--pubkey');
if (!dirArg) {
  console.error('Usage: node verify-catalog.mjs --dir <catalog-dir> [--pubkey <pem-path>]');
  process.exit(1);
}

const catalogDir = resolve(dirArg);
const pubkeyPem = pubkeyArg ? readFileSync(resolve(pubkeyArg), 'utf-8') : loadDefaultPublicKey();

const indexPath = join(catalogDir, 'index.json');
const sigPath = join(catalogDir, 'index.json.sig');
const packsRoot = join(catalogDir, 'packs');

if (!existsSync(indexPath) || !existsSync(sigPath)) {
  fail([`Missing index.json or index.json.sig in ${catalogDir}`]);
}

const indexBytes = readFileSync(indexPath);
const sigText = readFileSync(sigPath, 'utf-8').trim();
const sigBytes = Buffer.from(sigText, 'base64');
let sigValid = false;
try {
  sigValid = sigText.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(sigText) && verify(null, indexBytes, createPublicKey(pubkeyPem), sigBytes);
} catch {
  sigValid = false;
}
if (!sigValid) {
  fail(['Ed25519 signature verification failed for index.json']);
}

let index;
try {
  index = JSON.parse(indexBytes.toString('utf-8'));
} catch (error) {
  fail([`Invalid JSON in index.json: ${error.message}`]);
}

const errors = [];
if (index?.apiVersion !== INDEX_API_VERSION) {
  errors.push(`index.json apiVersion must be ${INDEX_API_VERSION} (got ${JSON.stringify(index?.apiVersion)})`);
}
if (!Array.isArray(index?.packs)) {
  fail(['index.json packs must be an array']);
}
if (!existsSync(packsRoot) || !statSync(packsRoot).isDirectory()) {
  fail([`Missing packs/ directory in ${catalogDir}`]);
}

const seenIds = new Set();
for (const pack of index.packs) {
  if (!pack || typeof pack.id !== 'string' || !PACK_ID_PATTERN.test(pack.id)) {
    errors.push(`Invalid pack id in index.json: ${JSON.stringify(pack?.id)}`);
    continue;
  }
  if (seenIds.has(pack.id)) {
    errors.push(`Duplicate pack id in index.json: "${pack.id}"`);
    continue;
  }
  seenIds.add(pack.id);

  if (typeof pack.name !== 'string' || !pack.name.trim()) errors.push(`Pack "${pack.id}": missing name in index.json`);
  if (typeof pack.version !== 'string' || !pack.version.trim()) errors.push(`Pack "${pack.id}": missing version in index.json`);
  if (!Array.isArray(pack.files) || pack.files.length === 0) {
    errors.push(`Pack "${pack.id}": files must be a non-empty array`);
    continue;
  }

  const packDir = join(packsRoot, pack.id);
  if (!existsSync(packDir)) {
    errors.push(`Pack "${pack.id}": folder missing at ${packDir}`);
    continue;
  }
  if (lstatSync(packDir).isSymbolicLink() || !statSync(packDir).isDirectory()) {
    errors.push(`Pack "${pack.id}": pack path must be a real directory`);
    continue;
  }

  const listed = new Map();
  for (const file of pack.files) {
    if (!file || !isSafeRelativePath(file.path) || file.path.includes('\\')) {
      errors.push(`Pack "${pack.id}": invalid file path in index.json: ${JSON.stringify(file?.path)}`);
      continue;
    }
    if (listed.has(file.path)) {
      errors.push(`Pack "${pack.id}": duplicate file entry "${file.path}"`);
      continue;
    }
    if (typeof file.sha256 !== 'string' || !SHA256_PATTERN.test(file.sha256)) {
      errors.push(`Pack "${pack.id}": invalid sha256 for "${file.path}"`);
    }
    if (!Number.isInteger(file.size) || file.size < 0) {
      errors.push(`Pack "${pack.id}": invalid size for "${file.path}"`);
    }
    listed.set(file.path, file);
  }

  const expectedHasCode = listed.has('driver.js');
  if (typeof pack.hasCode === 'boolean' && pack.hasCode !== expectedHasCode) {
    errors.push(`Pack "${pack.id}": hasCode (${pack.hasCode}) does not match driver.js presence (${expectedHasCode})`);
  }
  if (pack.logo && !listed.has(pack.logo)) {
    errors.push(`Pack "${pack.id}": logo "${pack.logo}" is not listed in files`);
  }
  if (!listed.has('hosty-game.json')) {
    errors.push(`Pack "${pack.id}": hosty-game.json is not listed in files`);
  }

  let actualPaths;
  try {
    actualPaths = listPackFiles(packDir, { skipIgnored: false }).map((file) => relative(packDir, file).split(sep).join('/'));
  } catch (error) {
    errors.push(`Pack "${pack.id}": ${error.message}`);
    continue;
  }

  for (const actual of actualPaths) {
    if (!listed.has(actual)) {
      errors.push(`Pack "${pack.id}": unexpected unsigned file "${actual}"`);
    }
  }

  for (const [relPath, expected] of listed) {
    const absPath = join(packDir, relPath);
    if (!existsSync(absPath)) {
      errors.push(`Pack "${pack.id}": listed file missing "${relPath}"`);
      continue;
    }
    const content = readFileSync(absPath);
    const actualSize = content.length;
    const actualHash = createHash('sha256').update(content).digest('hex');
    if (actualSize !== expected.size) {
      errors.push(`Pack "${pack.id}": size mismatch for "${relPath}" (expected ${expected.size}, got ${actualSize})`);
    }
    if (actualHash !== expected.sha256) {
      errors.push(`Pack "${pack.id}": sha256 mismatch for "${relPath}" (expected ${expected.sha256}, got ${actualHash})`);
    }
  }

  const manifestPath = join(packDir, 'hosty-game.json');
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      const manifestErrors = validatePackManifest(manifest);
      for (const err of manifestErrors) errors.push(`Pack "${pack.id}" manifest: ${err}`);
      if (manifest.id !== pack.id) {
        errors.push(`Pack "${pack.id}": manifest id "${manifest.id}" does not match index id`);
      }
      if (manifest.version !== pack.version) {
        errors.push(`Pack "${pack.id}": manifest version "${manifest.version}" does not match index version "${pack.version}"`);
      }
    } catch (error) {
      errors.push(`Pack "${pack.id}": invalid hosty-game.json (${error.message})`);
    }
  }
}

for (const entry of readdirSync(packsRoot, { withFileTypes: true })) {
  const full = join(packsRoot, entry.name);
  if (lstatSync(full).isSymbolicLink()) {
    errors.push(`Unexpected symlink in packs/: "${entry.name}"`);
    continue;
  }
  if (!seenIds.has(entry.name)) {
    errors.push(`Unexpected entry in packs/ not listed in index.json: "${entry.name}"`);
  }
}

if (errors.length > 0) fail(errors);

console.log(`[catalog:verify] OK — ${index.packs.length} pack${index.packs.length === 1 ? '' : 's'} verified in ${catalogDir}`);
for (const pack of index.packs) {
  console.log(`  - ${pack.id}@${pack.version} (${pack.status ?? 'available'}, ${pack.files.length} files${pack.hasCode ? ', code' : ''})`);
}
