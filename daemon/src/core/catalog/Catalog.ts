import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DaemonError } from '../../errors';

export const CATALOG_API_VERSION = 1;
const INDEX_FILE = 'index.json';
const SIGNATURE_FILE = 'index.json.sig';
const PACKS_DIR = 'packs';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PACK_FILE_BYTES = 64 * 1024 * 1024;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_SIGNATURE_BYTES = 4 * 1024;
const PACK_ID_PATTERN = /^[a-z0-9-]{2,40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MANIFEST_FILE = 'hosty-game.json';
const DRIVER_FILE = 'driver.js';
const USER_AGENT = { 'User-Agent': 'hosty (https://github.com/Morphy137/Hosty)' };

export interface CatalogFile {
  path: string;
  sha256: string;
  size: number;
}

export interface CatalogAuthor {
  name: string;
  url?: string;
}

export interface CatalogPack {
  id: string;
  name: string;
  version: string;
  author: CatalogAuthor | null;
  description: string | Record<string, string> | null;
  category: string | null;
  status: string;
  logo: string | null;
  /** The pack ships a `driver.js`; the signed index vouches for its hash. */
  hasCode: boolean;
  files: CatalogFile[];
}

export interface CatalogIndex {
  apiVersion: number;
  generatedAt: string;
  packs: CatalogPack[];
}

export interface CatalogSource {
  /** Base URL (no trailing slash needed) holding `index.json`, `index.json.sig` and `packs/<id>/...`. */
  baseUrl: string;
  /** PEM public key the index signature must verify against. */
  publicKey: string;
  fetchImpl?: typeof fetch;
}

const isSafePackPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !value.includes('\0') &&
  !path.isAbsolute(value) &&
  !value.includes('\\') &&
  !value.includes(':') &&
  value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');

/** True when `signature` (base64) is a valid Ed25519 signature of exactly `content` made by the key's owner. */
export function verifyCatalogSignature(content: Uint8Array, signature: string, publicKey: string): boolean {
  try {
    return crypto.verify(null, content, crypto.createPublicKey(publicKey), Buffer.from(signature.trim(), 'base64'));
  } catch {
    return false;
  }
}

const joinUrl = (baseUrl: string, ...segments: string[]): string =>
  [baseUrl.replace(/\/+$/, ''), ...segments.map((segment) => segment.split('/').map(encodeURIComponent).join('/'))].join('/');

export const catalogFileUrl = (baseUrl: string, packId: string, filePath: string): string =>
  joinUrl(baseUrl, PACKS_DIR, packId, filePath);

const upstreamError = (message: string): DaemonError => new DaemonError('UPSTREAM_ERROR', message);

async function fetchBytes(source: CatalogSource, url: string, maxBytes: number): Promise<Buffer> {
  let response: Response;
  try {
    response = await (source.fetchImpl ?? fetch)(url, { headers: USER_AGENT, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw upstreamError(`Could not reach the game catalog: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw upstreamError(`The game catalog answered ${response.status} for ${url}.`);

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw upstreamError(`The game catalog response exceeded the size limit (${maxBytes} bytes).`);
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw upstreamError(`The game catalog response exceeded the size limit (${maxBytes} bytes).`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) {
    throw upstreamError(`The game catalog response exceeded the size limit (${maxBytes} bytes).`);
  }
  return buffer;
}

function parseIndex(raw: unknown): CatalogIndex {
  const index = raw as Partial<CatalogIndex> | null;
  if (!index || index.apiVersion !== CATALOG_API_VERSION || !Array.isArray(index.packs)) {
    throw upstreamError('The game catalog has an unsupported format.');
  }
  const seenPackIds = new Set<string>();
  for (const pack of index.packs) {
    if (!pack || typeof pack !== 'object') {
      throw upstreamError('The game catalog lists an invalid pack.');
    }
    if (typeof pack.id !== 'string' || !PACK_ID_PATTERN.test(pack.id)) {
      throw upstreamError(`The game catalog lists an invalid pack (${String(pack.id)}).`);
    }
    if (seenPackIds.has(pack.id)) {
      throw upstreamError(`The game catalog lists duplicate pack "${pack.id}".`);
    }
    seenPackIds.add(pack.id);

    if (typeof pack.name !== 'string' || typeof pack.version !== 'string' || !Array.isArray(pack.files)) {
      throw upstreamError(`The game catalog lists an invalid pack (${pack.id}).`);
    }
    const seenPaths = new Set<string>();
    for (const file of pack.files) {
      if (
        !file ||
        typeof file !== 'object' ||
        !isSafePackPath(file.path) ||
        typeof file.sha256 !== 'string' ||
        !SHA256_PATTERN.test(file.sha256) ||
        !Number.isInteger(file.size) ||
        file.size < 0 ||
        file.size > MAX_PACK_FILE_BYTES
      ) {
        throw upstreamError(`The game catalog lists an invalid pack (${pack.id}): invalid file.`);
      }
      if (seenPaths.has(file.path)) {
        throw upstreamError(`The game catalog lists duplicate file "${file.path}" in pack "${pack.id}".`);
      }
      seenPaths.add(file.path);
    }
    if (!seenPaths.has(MANIFEST_FILE)) {
      throw upstreamError(`The game catalog pack "${pack.id}" is missing ${MANIFEST_FILE}.`);
    }
    if (pack.logo !== null && pack.logo !== undefined) {
      if (!isSafePackPath(pack.logo) || !seenPaths.has(pack.logo)) {
        throw upstreamError(`The game catalog pack "${pack.id}" has an invalid logo path.`);
      }
    }
    const shipsDriver = seenPaths.has(DRIVER_FILE);
    if (typeof pack.hasCode !== 'boolean' || pack.hasCode !== shipsDriver) {
      throw upstreamError(`The game catalog pack "${pack.id}" has inconsistent hasCode metadata.`);
    }
  }
  return index as CatalogIndex;
}

/** Downloads the catalog index and returns it only if its signature verifies with the app's public key. */
export async function fetchCatalog(source: CatalogSource): Promise<CatalogIndex> {
  const [indexBytes, signatureBytes] = await Promise.all([
    fetchBytes(source, joinUrl(source.baseUrl, INDEX_FILE), MAX_INDEX_BYTES),
    fetchBytes(source, joinUrl(source.baseUrl, SIGNATURE_FILE), MAX_SIGNATURE_BYTES)
  ]);
  if (!verifyCatalogSignature(indexBytes, signatureBytes.toString('utf-8'), source.publicKey)) {
    throw upstreamError('The game catalog signature is not valid; it was not trusted.');
  }
  try {
    return parseIndex(JSON.parse(indexBytes.toString('utf-8')));
  } catch (error) {
    if (error instanceof DaemonError) throw error;
    throw upstreamError('The game catalog is not valid JSON.');
  }
}

/**
 * Downloads every file of `pack` into `destDir`, rejecting any file whose size or SHA-256 differs from what the
 * signed index declares. Nothing is written outside `destDir`.
 */
export async function downloadCatalogPack(source: CatalogSource, pack: CatalogPack, destDir: string): Promise<void> {
  for (const file of pack.files) {
    const maxBytes = Math.min(file.size, MAX_PACK_FILE_BYTES);
    const content = await fetchBytes(source, catalogFileUrl(source.baseUrl, pack.id, file.path), maxBytes);
    const digest = crypto.createHash('sha256').update(content).digest('hex');
    if (content.length !== file.size || digest !== file.sha256) {
      throw upstreamError(`"${file.path}" of ${pack.id} does not match the signed catalog; the download was discarded.`);
    }
    const target = path.join(destDir, ...file.path.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}
