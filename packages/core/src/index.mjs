import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const KEY_PATTERN = /^[a-z0-9][a-z0-9._:/-]{0,127}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_VALUE_BYTES = 128 * 1024;

export class CmsError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'CmsError';
    this.code = code;
    Object.assign(this, details);
  }
}

export class ConflictError extends CmsError {
  constructor({ key, expectedVersion, actualVersion, current }) {
    super(
      `Version conflict for "${key}": expected v${expectedVersion}, current is v${actualVersion}.`,
      'VERSION_CONFLICT',
      { key, expectedVersion, actualVersion, current }
    );
    this.name = 'ConflictError';
    this.status = 409;
  }
}

export class ValidationError extends CmsError {
  constructor(message, details = {}) {
    super(message, 'VALIDATION_ERROR', details);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

export class NotFoundError extends CmsError {
  constructor(message, details = {}) {
    super(message, 'NOT_FOUND', details);
    this.name = 'NotFoundError';
    this.status = 404;
  }
}

export function validateKey(key) {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key) || key.includes('..')) {
    throw new ValidationError(`Invalid content key: "${String(key)}".`);
  }
  const segments = key.split(/[./:_-]/);
  for (const seg of segments) {
    if (FORBIDDEN_KEYS.has(seg)) {
      throw new ValidationError(`Forbidden content key segment: "${seg}".`);
    }
  }
  return key;
}

export function isSafeUrl(url) {
  if (typeof url !== 'string' || url.trim() === '') return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (trimmed.startsWith('#')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateContentValue(type, value) {
  if (type === 'text' || type === 'markdown') {
    if (typeof value !== 'string') {
      throw new ValidationError(`Content of type "${type}" must be a string.`);
    }
    if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) {
      throw new ValidationError(`Content exceeds ${MAX_VALUE_BYTES} bytes.`);
    }
    return value;
  }

  if (type === 'link') {
    if (!value || typeof value !== 'object' || typeof value.label !== 'string' || typeof value.href !== 'string') {
      throw new ValidationError('Content of type "link" must be { label, href }.');
    }
    if (!isSafeUrl(value.href)) {
      throw new ValidationError(`Unsafe link URL: "${value.href}". Only http:, https:, /, or # URLs are allowed.`);
    }
    return {
      label: value.label,
      href: value.href.trim(),
      ...(typeof value.external === 'boolean' ? { external: value.external } : {})
    };
  }

  if (type === 'image') {
    if (!value || typeof value !== 'object' || typeof value.src !== 'string' || typeof value.alt !== 'string') {
      throw new ValidationError('Content of type "image" must be { src, alt }.');
    }
    if (!isSafeUrl(value.src)) {
      throw new ValidationError(`Unsafe image URL: "${value.src}". Only http:, https:, or / URLs are allowed.`);
    }
    return {
      src: value.src.trim(),
      alt: value.alt,
      ...(typeof value.caption === 'string' ? { caption: value.caption } : {})
    };
  }

  if (type === 'json') {
    const serialised = JSON.stringify(value);
    if (serialised === undefined || Buffer.byteLength(serialised, 'utf8') > MAX_VALUE_BYTES) {
      throw new ValidationError('Content of type "json" must be JSON-serialisable and under the size limit.');
    }
    return JSON.parse(serialised);
  }

  throw new ValidationError(`Unsupported content type: "${String(type)}".`);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function serialiseForDiff(value) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/**
 * Simple line-level LCS diff returning ordered hunks with type: 'equal' | 'add' | 'remove'.
 */
export function diffValues(fromValue, toValue) {
  const a = serialiseForDiff(fromValue).split('\n');
  const b = serialiseForDiff(toValue).split('\n');
  const m = a.length;
  const n = b.length;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const hunks = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      hunks.push({ type: 'equal', line: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      hunks.push({ type: 'remove', line: a[i] });
      i += 1;
    } else {
      hunks.push({ type: 'add', line: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    hunks.push({ type: 'remove', line: a[i] });
    i += 1;
  }
  while (j < n) {
    hunks.push({ type: 'add', line: b[j] });
    j += 1;
  }
  return hunks;
}

/**
 * In-memory storage adapter. Useful for tests, sandboxes, and SSR previews.
 */
export function createMemoryAdapter(initialEntries = {}) {
  const state = new Map();
  for (const [key, versions] of Object.entries(initialEntries)) {
    state.set(key, clone(versions));
  }

  return {
    async readAll() {
      const out = {};
      for (const [key, versions] of state.entries()) {
        out[key] = clone(versions);
      }
      return out;
    },
    async readKey(key) {
      return state.has(key) ? clone(state.get(key)) : [];
    },
    async writeKey(key, versions) {
      state.set(key, clone(versions));
    }
  };
}

/**
 * Atomic JSON file storage adapter. Writes to a temporary sibling file and renames it into place.
 */
export function createJsonFileAdapter(filePath) {
  const resolved = path.resolve(filePath);
  let writeChain = Promise.resolve();

  async function loadFile() {
    try {
      const raw = await fs.readFile(resolved, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      if (err && err.code === 'ENOENT') return {};
      throw err;
    }
  }

  async function saveFile(data) {
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    const tmp = `${resolved}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, resolved);
  }

  return {
    filePath: resolved,
    async readAll() {
      await writeChain;
      return clone(await loadFile());
    },
    async readKey(key) {
      await writeChain;
      const data = await loadFile();
      return Object.prototype.hasOwnProperty.call(data, key) ? clone(data[key]) : [];
    },
    async writeKey(key, versions) {
      const op = writeChain.then(async () => {
        const data = await loadFile();
        data[key] = clone(versions);
        await saveFile(data);
      });
      writeChain = op.catch(() => {});
      return op;
    }
  };
}

/**
 * Creates a versioned, OCC-guarded CMS store around any storage adapter.
 */
export function createCmsStore({ adapter = createMemoryAdapter(), now = () => new Date().toISOString() } = {}) {
  const keyLocks = new Map();

  function withKeyLock(key, fn) {
    const prev = keyLocks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => {},
      () => {}
    );
    keyLocks.set(key, tail);
    tail.then(() => {
      if (keyLocks.get(key) === tail) keyLocks.delete(key);
    });
    return next;
  }

  return {
    async list() {
      const all = await adapter.readAll();
      const out = {};
      for (const key of Object.keys(all).sort()) {
        const versions = all[key];
        if (Array.isArray(versions) && versions.length > 0) {
          out[key] = clone(versions[versions.length - 1]);
        }
      }
      return out;
    },

    async get(key) {
      validateKey(key);
      const versions = await adapter.readKey(key);
      if (!versions.length) return null;
      return clone(versions[versions.length - 1]);
    },

    async save({ key, type = 'text', value, expectedVersion, author = 'unknown', note = '' }) {
      validateKey(key);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
        throw new ValidationError('expectedVersion must be a non-negative integer (use 0 when creating a new key).');
      }
      const cleanValue = validateContentValue(type, value);

      if (typeof adapter.saveAtomic === 'function') {
        return adapter.saveAtomic({
          key,
          type,
          value: cleanValue,
          expectedVersion,
          author: typeof author === 'string' && author.trim() ? author.trim() : 'unknown',
          note: typeof note === 'string' ? note.slice(0, 280) : '',
          updatedAt: now()
        });
      }

      return withKeyLock(key, async () => {
        const versions = await adapter.readKey(key);
        const current = versions.length ? versions[versions.length - 1] : null;
        const actualVersion = current ? current.version : 0;

        if (expectedVersion !== actualVersion) {
          throw new ConflictError({ key, expectedVersion, actualVersion, current: clone(current) });
        }

        const record = {
          key,
          type,
          value: cleanValue,
          version: actualVersion + 1,
          author: typeof author === 'string' && author.trim() ? author.trim() : 'unknown',
          note: typeof note === 'string' ? note.slice(0, 280) : '',
          updatedAt: now()
        };

        versions.push(record);
        await adapter.writeKey(key, versions);
        return clone(record);
      });
    },

    async listVersions(key) {
      validateKey(key);
      const versions = await adapter.readKey(key);
      return clone(versions).reverse();
    },

    async getVersion(key, version) {
      validateKey(key);
      if (!Number.isInteger(version) || version < 1) {
        throw new ValidationError('version must be a positive integer.');
      }
      const versions = await adapter.readKey(key);
      const found = versions.find((entry) => entry.version === version);
      if (!found) {
        throw new NotFoundError(`Version v${version} not found for "${key}".`, { key, version });
      }
      return clone(found);
    },

    async diff(key, fromVersion, toVersion) {
      const from = await this.getVersion(key, fromVersion);
      const to = await this.getVersion(key, toVersion);
      return {
        key,
        from: { version: from.version, author: from.author, updatedAt: from.updatedAt },
        to: { version: to.version, author: to.author, updatedAt: to.updatedAt },
        hunks: diffValues(from.value, to.value)
      };
    },

    async rollback({ key, targetVersion, expectedVersion, author = 'unknown', note }) {
      validateKey(key);
      const target = await this.getVersion(key, targetVersion);
      return this.save({
        key,
        type: target.type,
        value: target.value,
        expectedVersion,
        author,
        note: note ?? `Rollback to v${targetVersion}`
      });
    },

    async seed(entries = []) {
      for (const entry of entries) {
        const existing = await this.get(entry.key);
        if (!existing) {
          await this.save({
            key: entry.key,
            type: entry.type ?? 'text',
            value: entry.value,
            expectedVersion: 0,
            author: entry.author ?? 'seed',
            note: entry.note ?? 'Initial content'
          });
        }
      }
    }
  };
}
