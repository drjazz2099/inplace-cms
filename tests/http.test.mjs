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
    const v3 = await rollbackRes.json();
    assert.equal(v3.version, 3);
    assert.equal(v3.value, 'First');
  } finally {
    server.close();
  }
});
