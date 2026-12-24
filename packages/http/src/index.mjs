import { CmsError, ValidationError } from '../../core/src/index.mjs';

const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8')
  });
  res.end(body);
}

function readJsonBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBodyBytes) {
        reject(new ValidationError(`Request body exceeds ${maxBodyBytes} bytes.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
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
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES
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

    try {
      // GET /content
      if (subPath === '/content' && method === 'GET') {
        const auth = await checkAuth(req, 'read', null);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const items = await store.list();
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

      // POST /content/:key/rollback
      const rollbackMatch = subPath.match(/^\/content\/([^/]+)\/rollback$/);
      if (rollbackMatch && method === 'POST') {
        const key = decodeURIComponent(rollbackMatch[1]);
        const auth = await checkAuth(req, 'write', key);
        if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
        const body = await readJsonBody(req, maxBodyBytes);
        const record = await store.rollback({
          key,
          targetVersion: body.targetVersion,
          expectedVersion: body.expectedVersion,
          author: body.author || auth.author,
          note: body.note
        });
        return sendJson(res, 200, record), true;
      }

      // GET | PUT /content/:key
      const keyMatch = subPath.match(/^\/content\/([^/]+)$/);
      if (keyMatch) {
        const key = decodeURIComponent(keyMatch[1]);

        if (method === 'GET') {
          const auth = await checkAuth(req, 'read', key);
          if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
          const record = await store.get(key);
          if (!record) return sendJson(res, 404, { error: `Content key "${key}" not found.` }), true;
          return sendJson(res, 200, record), true;
        }

        if (method === 'PUT') {
          const auth = await checkAuth(req, 'write', key);
          if (!auth.allowed) return sendJson(res, 403, { error: auth.reason }), true;
          const body = await readJsonBody(req, maxBodyBytes);
          const record = await store.save({
            key,
            type: body.type || 'text',
            value: body.value,
            expectedVersion: body.expectedVersion,
            author: body.author || auth.author,
            note: body.note || ''
          });
          return sendJson(res, 200, record), true;
        }
      }

      return sendJson(res, 404, { error: `No CMS route for ${method} ${subPath}` }), true;
    } catch (err) {
      if (err instanceof CmsError) {
        const status = err.status || 400;
        const payload = {
          error: err.message,
          code: err.code,
          ...(err.code === 'VERSION_CONFLICT'
            ? {
                key: err.key,
                expectedVersion: err.expectedVersion,
                actualVersion: err.actualVersion,
                current: err.current
              }
            : {})
        };
        return sendJson(res, status, payload), true;
      }
      return sendJson(res, 500, { error: 'Internal CMS error.' }), true;
    }
  };
}
