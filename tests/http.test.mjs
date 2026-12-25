import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { createCmsHandler } from '../packages/http/src/index.mjs';

async function startServer(handler) {
  const server = http.createServer(async (req, res) => {
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end('miss');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

test('default handler allows reads and fails closed on writes', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'Hello', expectedVersion: 0 });
  const handler = createCmsHandler({ store });
  const { server, baseUrl } = await startServer(handler);

  try {
    const getRes = await fetch(`${baseUrl}/api/cms/content/hero.headline`);
    assert.equal(getRes.status, 200);

    const putRes = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'text', value: 'Hack', expectedVersion: 1 })
    });
    assert.equal(putRes.status, 403);
  } finally {
    server.close();
  }
});

test('supports full GET, PUT, 409 conflict, diff, and rollback flow', async () => {
  const store = createCmsStore();
  const handler = createCmsHandler({
    store,
    authorize: (req, action) => {
      if (action === 'read') return true;
      return req.headers['x-token'] === 'secret' ? { allowed: true, author: 'tester' } : false;
    }
  });
  const { server, baseUrl } = await startServer(handler);

  try {
    const createRes = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ type: 'text', value: 'First', expectedVersion: 0 })
    });
    assert.equal(createRes.status, 200);
    const v1 = await createRes.json();
    assert.equal(v1.version, 1);

    const updateRes = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ type: 'text', value: 'Second', expectedVersion: 1 })
    });
    assert.equal(updateRes.status, 200);

    const conflictRes = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ type: 'text', value: 'Stale', expectedVersion: 1 })
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, 'VERSION_CONFLICT');
    assert.equal(conflictBody.current.value, 'Second');

    const diffRes = await fetch(`${baseUrl}/api/cms/content/hero.headline/diff?from=1&to=2`);
    assert.equal(diffRes.status, 200);
    const diffBody = await diffRes.json();
    assert.ok(diffBody.hunks.some((h) => h.type === 'add' && h.line === 'Second'));

    const rollbackRes = await fetch(`${baseUrl}/api/cms/content/hero.headline/rollback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ targetVersion: 1, expectedVersion: 2 })
    });
    assert.equal(rollbackRes.status, 200);
    assert.equal(rollbackRes.headers.get('etag'), '"v3"');
    const v3 = await rollbackRes.json();
    assert.equal(v3.version, 3);
    assert.equal(v3.value, 'First');

    // ETag + If-Match returns 412 Precondition Failed on stale header
    const staleIfMatch = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret', 'if-match': '"v2"' },
      body: JSON.stringify({ type: 'text', value: 'Via stale If-Match' })
    });
    assert.equal(staleIfMatch.status, 412);
    assert.equal(staleIfMatch.headers.get('etag'), '"v3"');
    const precondBody = await staleIfMatch.json();
    assert.equal(precondBody.code, 'PRECONDITION_FAILED');

    const okIfMatch = await fetch(`${baseUrl}/api/cms/content/hero.headline`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret', 'if-match': '"v3"' },
      body: JSON.stringify({ type: 'text', value: 'Via fresh If-Match' })
    });
    assert.equal(okIfMatch.status, 200);
    assert.equal(okIfMatch.headers.get('etag'), '"v4"');

    // Archive hides key from default list, restore brings it back
    const archRes = await fetch(`${baseUrl}/api/cms/content/hero.headline/archive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 'secret', 'if-match': '"v4"' },
      body: JSON.stringify({ note: 'Retiring banner' })
    });
    assert.equal(archRes.status, 200);
    const listDefault = await fetch(`${baseUrl}/api/cms/content`).then((r) => r.json());
    assert.equal('hero.headline' in listDefault.items, false);
    const listAll = await fetch(`${baseUrl}/api/cms/content?includeArchived=true`).then((r) => r.json());
    assert.equal('hero.headline' in listAll.items, true);

    const restRes = await fetch(`${baseUrl}/api/cms/content/hero.headline/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 'secret', 'if-match': '"v5"' },
      body: JSON.stringify({})
    });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.headers.get('etag'), '"v6"');

    // Locale fallback query params
    await fetch(`${baseUrl}/api/cms/content/hero.cta@en`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-token': 'secret' },
      body: JSON.stringify({ type: 'text', value: 'Start', expectedVersion: 0 })
    });
    const locRes = await fetch(`${baseUrl}/api/cms/content/hero.cta?locale=de&fallbackLocale=en`);
    assert.equal(locRes.status, 200);
    const locBody = await locRes.json();
    assert.equal(locBody.value, 'Start');
  } finally {
    server.close();
  }
});
