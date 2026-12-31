import { CmsError, ValidationError } from '../../core/src/index.mjs';
import { createContentCritic } from '../../critic/src/index.mjs';

const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
    ...extraHeaders
  });
  res.end(body);
}

function formatEtag(version) {
  return `"v${version}"`;
}

function parseIfMatch(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;
  const cleaned = headerValue.trim().replace(/^W\//i, '').replace(/^"|"$/g, '').replace(/^v/i, '');
  if (!/^\d+$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

function readJsonBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let oversized = false;
    req.on('data', (chunk) => {
      if (oversized) return;
      total += chunk.length;
      if (total > maxBodyBytes) {
        oversized = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) {
        reject(new CmsError(`Request body exceeds ${maxBodyBytes} bytes.`, 'PAYLOAD_TOO_LARGE', { status: 413 }));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ValidationError('Request body must be valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeBasePath(basePath = '/api/cms') {
  const trimmed = basePath.replace(/\/+$/, '');
  return trimmed === '' ? '' : trimmed;
}

/**
 * Default authorization hook: public reads allowed, writes fail closed until configured.
 */
export function defaultAuthorize(_req, action) {
  if (action === 'read') return { allowed: true };
  return { allowed: false, reason: 'No write authorizer configured.' };
}

/**
 * Creates a framework-agnostic (req, res) handler compatible with node:http and Express.
 * Returns true if it handled the request, false otherwise (when mounted inside a router).
 */
export function createCmsHandler({
  store,
  basePath = '/api/cms',
  authorize = defaultAuthorize,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  critic = createContentCritic(),
  analytics = null
}) {
  if (!store) throw new Error('createCmsHandler requires a store.');
  const prefix = normalizeBasePath(basePath);

  async function checkAuth(req, action, key) {
    const result = await authorize(req, action, key);
    if (result === true) return { allowed: true, author: 'editor' };
    if (result && typeof result === 'object' && result.allowed === true) {
      return { allowed: true, author: result.author || 'editor' };
    }
    return { allowed: false, reason: (result && result.reason) || 'Forbidden.' };
  }

  return async function cmsHandler(req, res, next) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (prefix && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      if (typeof next === 'function') next();
      return false;
    }

    const subPath = prefix ? pathname.slice(prefix.length) : pathname;
    const method = (req.method || 'GET').toUpperCase();

    let usedIfMatch = false;
    try {
      // GET /content
      if (subPath === '/content' && method === 'GET') {
        const auth = await checkAuth(req, 'read', null);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const includeArchived = url.searchParams.get('includeArchived') === 'true';
        const items = await store.list({ includeArchived });
        return sendJson(res, 200, { items }), true;
      }

      // GET /content/:key/versions
      const versionsMatch = subPath.match(/^\/content\/([^/]+)\/versions$/);
      if (versionsMatch && method === 'GET') {
        const key = decodeURIComponent(versionsMatch[1]);
        const auth = await checkAuth(req, 'read', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const versions = await store.listVersions(key);
        return sendJson(res, 200, { key, versions }), true;
      }

      // GET /content/:key/diff?from=1&to=2
      const diffMatch = subPath.match(/^\/content\/([^/]+)\/diff$/);
      if (diffMatch && method === 'GET') {
        const key = decodeURIComponent(diffMatch[1]);
        const auth = await checkAuth(req, 'read', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const from = Number(url.searchParams.get('from'));
        const to = Number(url.searchParams.get('to'));
        const diff = await store.diff(key, from, to);
        return sendJson(res, 200, diff), true;
      }

      // GET /analytics/hotspots?days=14&limit=20
      if (subPath === '/analytics/hotspots' && method === 'GET') {
        const auth = await checkAuth(req, 'write', null);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        if (!analytics) {
          return sendJson(res, 501, { error: 'No analytics agent configured on this CMS handler.' }), true;
        }
        const days = url.searchParams.get('days') ? Number(url.searchParams.get('days')) : 14;
        const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 20;
        const report = await analytics.analyzeHotspots({ days, limit });
        return sendJson(res, 200, report), true;
      }

      // GET /analytics/impact/:key?path=/&windowDays=7&targetVersion=2
      const impactMatch = subPath.match(/^\/analytics\/impact\/([^/]+)$/);
      if (impactMatch && method === 'GET') {
        const key = decodeURIComponent(impactMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        if (!analytics) {
          return sendJson(res, 501, { error: 'No analytics agent configured on this CMS handler.' }), true;
        }
        const pathParam = url.searchParams.get('path') || undefined;
        const windowDays = url.searchParams.get('windowDays') ? Number(url.searchParams.get('windowDays')) : 7;
        const targetVersion = url.searchParams.get('targetVersion')
          ? Number(url.searchParams.get('targetVersion'))
          : undefined;
        const report = await analytics.measureVersionImpact({
          key,
          path: pathParam,
          windowDays,
          targetVersion
        });
        return sendJson(res, 200, report), true;
      }

      // POST /content/:key/critique
      const critiqueMatch = subPath.match(/^\/content\/([^/]+)\/critique$/);
      if (critiqueMatch && method === 'POST') {
        const key = decodeURIComponent(critiqueMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        if (!critic) {
          return sendJson(res, 501, { error: 'Content critic is disabled on this CMS handler.' }), true;
        }
        const body = await readJsonBody(req, maxBodyBytes);
        const existing = await store.get(key);
        const hasDraftValue = Object.prototype.hasOwnProperty.call(body, 'value');
        if (!hasDraftValue && !existing) {
          return sendJson(res, 404, { error: `Content key "${key}" not found.` }), true;
        }
        const report = await critic.critiqueDraft({
          key,
          type: body.type || (existing ? existing.type : 'text'),
          value: hasDraftValue ? body.value : existing.value,
          expectedVersion: existing ? existing.version : 0,
          slot: body.slot,
          brandVoice: body.brandVoice
        });
        return sendJson(res, 200, report), true;
      }

      // POST /content/:key/rollback
      const rollbackMatch = subPath.match(/^\/content\/([^/]+)\/rollback$/);
      if (rollbackMatch && method === 'POST') {
        const key = decodeURIComponent(rollbackMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const body = await readJsonBody(req, maxBodyBytes);
        const ifMatch = parseIfMatch(req.headers?.['if-match']);
        if (Number.isNaN(ifMatch)) {
          return sendJson(res, 400, { error: 'Invalid If-Match header.' }), true;
        }
        usedIfMatch = ifMatch !== null;
        const record = await store.rollback({
          key,
          targetVersion: body.targetVersion,
          expectedVersion: ifMatch !== null ? ifMatch : body.expectedVersion,
          author: body.author || auth.author,
          note: body.note
        });
        return sendJson(res, 200, record, { etag: formatEtag(record.version) }), true;
      }

      // POST /content/:key/archive
      const archiveMatch = subPath.match(/^\/content\/([^/]+)\/archive$/);
      if (archiveMatch && method === 'POST') {
        const key = decodeURIComponent(archiveMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const body = await readJsonBody(req, maxBodyBytes);
        const ifMatch = parseIfMatch(req.headers?.['if-match']);
        if (Number.isNaN(ifMatch)) {
          return sendJson(res, 400, { error: 'Invalid If-Match header.' }), true;
        }
        usedIfMatch = ifMatch !== null;
        const record = await store.archive({
          key,
          expectedVersion: ifMatch !== null ? ifMatch : body.expectedVersion,
          author: body.author || auth.author,
          note: body.note
        });
        return sendJson(res, 200, record, { etag: formatEtag(record.version) }), true;
      }

      // POST /content/:key/restore
      const restoreMatch = subPath.match(/^\/content\/([^/]+)\/restore$/);
      if (restoreMatch && method === 'POST') {
        const key = decodeURIComponent(restoreMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const body = await readJsonBody(req, maxBodyBytes);
        const ifMatch = parseIfMatch(req.headers?.['if-match']);
        if (Number.isNaN(ifMatch)) {
          return sendJson(res, 400, { error: 'Invalid If-Match header.' }), true;
        }
        usedIfMatch = ifMatch !== null;
        const record = await store.restore({
          key,
          expectedVersion: ifMatch !== null ? ifMatch : body.expectedVersion,
          author: body.author || auth.author,
          note: body.note
        });
        return sendJson(res, 200, record, { etag: formatEtag(record.version) }), true;
      }

      // GET | PUT /content/:key
      const keyMatch = subPath.match(/^\/content\/([^/]+)$/);
      if (keyMatch) {
        const key = decodeURIComponent(keyMatch[1]);

        if (method === 'GET') {
          const auth = await checkAuth(req, 'read', key);
          if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
          const locale = url.searchParams.get('locale');
          const fallbackLocale = url.searchParams.get('fallbackLocale') || 'en';
          const record = locale
            ? await store.resolveLocale({ key, locale, fallbackLocale })
            : await store.get(key);
          if (!record) return sendJson(res, 404, { error: `Content key "${key}" not found.` }), true;
          return sendJson(res, 200, record, { etag: formatEtag(record.version) }), true;
        }

        if (method === 'PUT') {
          const auth = await checkAuth(req, 'write', key);
          if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
          const body = await readJsonBody(req, maxBodyBytes);
          const ifMatch = parseIfMatch(req.headers?.['if-match']);
          if (Number.isNaN(ifMatch)) {
            return sendJson(res, 400, { error: 'Invalid If-Match header.' }), true;
          }
          usedIfMatch = ifMatch !== null;
          const record = await store.save({
            key,
            type: body.type || 'text',
            value: body.value,
            expectedVersion: ifMatch !== null ? ifMatch : body.expectedVersion,
            author: body.author || auth.author,
            note: body.note || ''
          });
          return sendJson(res, 200, record, { etag: formatEtag(record.version) }), true;
        }
      }

      return sendJson(res, 404, { error: `No CMS route for ${method} ${subPath}` }), true;
    } catch (err) {
      if (err instanceof CmsError) {
        const isPrecondition = err.code === 'VERSION_CONFLICT' && usedIfMatch;
        const status = isPrecondition ? 412 : err.status || 400;
        const payload = {
          error: err.message,
          code: isPrecondition ? 'PRECONDITION_FAILED' : err.code,
          ...(err.code === 'VERSION_CONFLICT'
            ? {
                key: err.key,
                expectedVersion: err.expectedVersion,
                actualVersion: err.actualVersion,
                current: err.current
              }
            : {})
        };
        const headers =
          err.code === 'VERSION_CONFLICT' && err.current ? { etag: formatEtag(err.current.version) } : {};
        return sendJson(res, status, payload, headers), true;
      }
      return sendJson(res, 500, { error: 'Internal CMS error.' }), true;
    }
  };
}
