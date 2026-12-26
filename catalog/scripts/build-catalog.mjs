// Builds the signed pack catalog.
// Usage: node catalog/scripts/build-catalog.mjs --packs <dir> --out <dir> --key <private-key-file>
//   (the key may instead come from the HOSTY_CATALOG_KEY environment variable, e.g. a CI secret)
// Output: <out>/index.json, <out>/index.json.sig (base64 Ed25519 over the exact bytes of index.json) and
// <out>/packs/<id>/... (the pack files, each listed in the index with its SHA-256 and size).
import { createHash, createPrivateKey, sign } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import {
  INDEX_API_VERSION,
  PACK_ID_PATTERN,
  isIgnoredName,
  listPackFiles,
  validatePackManifest
} from './catalog-validate.mjs';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index], process.argv[index + 1]);
const packsDir = args.get('--packs');
const outDir = args.get('--out');
const keyFile = args.get('--key');
const keyPem = process.env.HOSTY_CATALOG_KEY || (keyFile ? readFileSync(resolve(keyFile), 'utf-8') : '');
if (!packsDir || !outDir || !keyPem) {
  console.error('Usage: node build-catalog.mjs --packs <dir> --out <dir> --key <private-key-file>');
  process.exit(1);
}

const resolvedPacksDir = resolve(packsDir);
const out = resolve(outDir);
const seenIds = new Set();
const prepared = [];

for (const entry of readdirSync(resolvedPacksDir, { withFileTypes: true })) {
  const packDir = join(resolvedPacksDir, entry.name);
  const entryStat = lstatSync(packDir);
  if (entryStat.isSymbolicLink()) {
    throw new Error(`Symlink pack directory is not allowed: ${entry.name}`);
  }
  const manifestPath = join(packDir, 'hosty-game.json');
  if (!entryStat.isDirectory() || !existsSync(manifestPath)) continue;

  const manifestStat = lstatSync(manifestPath);
  if (manifestStat.isSymbolicLink()) {
    throw new Error(`Pack "${entry.name}": hosty-game.json must not be a symlink`);
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  } catch (error) {
    throw new Error(`Pack "${entry.name}": invalid hosty-game.json (${error.message})`);
  }

  const errors = validatePackManifest(manifest);
  if (errors.length > 0) {
    throw new Error(`Pack "${entry.name}": invalid manifest:\n  - ${errors.join('\n  - ')}`);
  }
  if (!PACK_ID_PATTERN.test(manifest.id) || manifest.id !== entry.name) {
    throw new Error(`Pack "${entry.name}": manifest id "${manifest.id}" must match folder name "${entry.name}"`);
  }
  if (seenIds.has(manifest.id)) {
    throw new Error(`Duplicate pack id "${manifest.id}"`);
  }
  seenIds.add(manifest.id);

  const files = listPackFiles(packDir, { skipIgnored: true }).map((file) => {
    const content = readFileSync(file);
    return {
      path: relative(packDir, file).split(sep).join('/'),
      sha256: createHash('sha256').update(content).digest('hex'),
      size: statSync(file).size
    };
  });
  files.sort((a, b) => a.path.localeCompare(b.path));

  const filePaths = new Set(files.map((file) => file.path));
  if (manifest.logo && !filePaths.has(manifest.logo.split('\\').join('/'))) {
    throw new Error(`Pack "${manifest.id}": declared logo "${manifest.logo}" was not found in pack files`);
  }

  const hasCode = filePaths.has('driver.js');
  prepared.push({
    packDir,
    entry: {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author ?? null,
      description: manifest.description ?? null,
      category: manifest.category ?? null,
      status: manifest.status ?? 'available',
      logo: manifest.logo ?? null,
      hasCode,
      files
    }
  });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'packs'), { recursive: true });

for (const { packDir, entry } of prepared) {
  const targetDir = join(out, 'packs', entry.id);
  const relToOut = relative(out, targetDir);
  if (relToOut.startsWith('..') || relToOut.includes(`..${sep}`)) {
    throw new Error(`Pack "${entry.id}": target path escapes output directory`);
  }
  cpSync(packDir, targetDir, {
    recursive: true,
    filter: (source) => source === packDir || !isIgnoredName(basename(source))
  });
}

const packs = prepared.map((item) => item.entry).sort((a, b) => a.id.localeCompare(b.id));
const indexJson = `${JSON.stringify({ apiVersion: INDEX_API_VERSION, generatedAt: new Date().toISOString(), packs }, null, 2).replace(/\r\n/g, '\n')}\n`;
const indexBytes = Buffer.from(indexJson, 'utf-8');
const signature = sign(null, indexBytes, createPrivateKey(keyPem)).toString('base64');
writeFileSync(join(out, 'index.json'), indexBytes);
writeFileSync(join(out, 'index.json.sig'), `${signature}\n`, 'utf-8');
console.log(`[catalog] ${packs.length} packs -> ${out}`);
