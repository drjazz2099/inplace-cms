import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { createCmsHandler } from '../packages/http/src/index.mjs';
import { createAnalyticsAgent, createMockAnalyticsAdapter } from '../packages/analytics/src/index.mjs';
import { createHttpContentClient, isSafeUrl } from '../packages/react/src/client.mjs';

test('React HTTP client handles full CRUD, OCC conflict metadata, critique, hotspots, and version impact', async () => {
  assert.equal(isSafeUrl('https://example.com'), true);
  assert.equal(isSafeUrl('/local'), true);
  assert.equal(isSafeUrl('#top'), true);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('//evil.com'), false);

  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'Initial', expectedVersion: 0, author: 'seed' });

  const analytics = createAnalyticsAgent({
    store,
    adapter: createMockAnalyticsAdapter({
      pages: [{ path: '/', views: 1500, bounceRate: 0.68 }],
      rangeMetrics: { '/': { views: 300, uniqueVisitors: 250, bounceRate: 0.5 } }
    }),
    keyMap: { '/': ['hero.headline'] }
  });

  const handler = createCmsHandler({
    store,
    analytics,
    authorize: (req, action) => {
      if (action === 'read') return true;
      return req.headers['x-token'] === 'ok' ? { allowed: true, author: 'react-editor' } : false;
    }
  });

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const client = createHttpContentClient({
      basePath: `http://127.0.0.1:${port}/api/cms/`,
      headers: { 'x-token': 'ok' }
    });

    const items = await client.list();
    assert.equal(items['hero.headline'].value, 'Initial');

    const one = await client.get('hero.headline');
    assert.equal(one.version, 1);

    const v2 = await client.save({
      key: 'hero.headline',
      value: 'Updated via React client',
      expectedVersion: 1,
      note: 'Client save'
    });
    assert.equal(v2.version, 2);

    // Stale save surfaces structured 409 conflict details for the Conflict Modal
    await assert.rejects(
      () => client.save({ key: 'hero.headline', value: 'Stale', expectedVersion: 1 }),
      (err) => {
        assert.equal(err.status, 409);
        assert.equal(err.code, 'VERSION_CONFLICT');
        assert.equal(err.actualVersion, 2);
        assert.equal(err.current.value, 'Updated via React client');
        return true;
      }
    );

    const versions = await client.listVersions('hero.headline');
    assert.equal(versions.length, 2);

    const diff = await client.diff('hero.headline', 1, 2);
    assert.ok(diff.hunks.some((h) => h.type === 'add' && h.line === 'Updated via React client'));

    const rolled = await client.rollback({ key: 'hero.headline', targetVersion: 1, expectedVersion: 2 });
    assert.equal(rolled.version, 3);
    assert.equal(rolled.value, 'Initial');

    const critique = await client.critique('hero.headline', {
      value: 'Unlock the power of our seamless platform!'
    });
    assert.ok(critique.findings.some((f) => f.id === 'ai-cliche'));

    const hotspots = await client.getHotspots({ days: 14, limit: 10 });
    assert.equal(hotspots.hotspots[0].path, '/');

    const impact = await client.getVersionImpact('hero.headline', { path: '/', windowDays: 7, targetVersion: 2 });
    assert.equal(impact.version, 2);
    assert.equal(impact.verdict, 'neutral');
  } finally {
    server.close();
  }
});
