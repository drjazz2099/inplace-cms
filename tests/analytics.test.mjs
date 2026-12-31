import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCmsStore } from '../packages/core/src/index.mjs';
import {
  classifyHotspots,
  createAnalyticsAgent,
  createMockAnalyticsAdapter,
  createPlausibleAdapter,
  createPostHogAdapter
} from '../packages/analytics/src/index.mjs';
import { createCmsHandler } from '../packages/http/src/index.mjs';
import { createCmsMcpServer } from '../packages/mcp/src/index.mjs';

test('classifyHotspots separates fix-first, surging, hidden-gem, performing, and stale pages', () => {
  const ranked = classifyHotspots([
    { path: '/', views: 5000, bounceRate: 0.72, deltaViewsPct: 5 },
    { path: '/events', views: 1200, bounceRate: 0.48, deltaViewsPct: 95 },
    { path: '/guides/parking', views: 300, bounceRate: 0.25, deltaViewsPct: 4 },
    { path: '/dine', views: 3200, bounceRate: 0.36, deltaViewsPct: 10 },
    { path: '/old-promo', views: 40, bounceRate: 0.85, deltaViewsPct: -30 }
  ]);

  const byPath = Object.fromEntries(ranked.map((r) => [r.path, r]));
  assert.equal(byPath['/'].quadrant, 'fix-first');
  assert.equal(byPath['/events'].quadrant, 'surging');
  assert.equal(byPath['/guides/parking'].quadrant, 'hidden-gem');
  assert.equal(byPath['/dine'].quadrant, 'performing');
  assert.equal(byPath['/old-promo'].quadrant, 'stale');
  assert.equal(ranked[0].path, '/', 'fix-first high-traffic page should rank highest');
});

test('createAnalyticsAgent maps hotspots to CMS keys and measures version impact before/after edit', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'Old headline', expectedVersion: 0, author: 'alice' });
  await store.save({ key: 'hero.headline', value: 'Sharper local headline', expectedVersion: 1, author: 'alice', note: 'Cut fluff' });

  let rangeCalls = 0;
  const adapter = createMockAnalyticsAdapter({
    pages: [
      { path: '/', views: 4200, uniqueVisitors: 3100, bounceRate: 0.67, deltaViewsPct: 8 },
      { path: '/events', views: 900, uniqueVisitors: 780, bounceRate: 0.45, deltaViewsPct: 60 }
    ],
    rangeMetrics: ({ path }) => {
      rangeCalls++;
      if (path !== '/') return { views: 0, uniqueVisitors: 0, bounceRate: 0 };
      // First call = before window, second call = after window
      return rangeCalls === 1
        ? { views: 1000, uniqueVisitors: 800, bounceRate: 0.72 }
        : { views: 1250, uniqueVisitors: 980, bounceRate: 0.56 };
    }
  });

  const analytics = createAnalyticsAgent({
    adapter,
    store,
    keyMap: { '/': ['hero.headline'] },
    complete: async () => '- Tighten / hero.headline first\n- Capitalize on /events surge'
  });

  const report = await analytics.analyzeHotspots({ days: 14 });
  assert.equal(report.quadrantCounts['fix-first'], 1);
  assert.equal(report.hotspots[0].path, '/');
  assert.equal(report.hotspots[0].contentKeys[0].key, 'hero.headline');
  assert.equal(report.hotspots[0].contentKeys[0].version, 2);
  assert.ok(report.editorialBrief.includes('hero.headline'));

  const impact = await analytics.measureVersionImpact({ key: 'hero.headline', windowDays: 7 });
  assert.equal(impact.version, 2);
  assert.equal(impact.verdict, 'improved');
  assert.equal(impact.delta.bounceDeltaPts, -16);
  assert.equal(impact.delta.viewsDeltaPct, 25);
});

test('PostHog and Plausible adapters query their APIs via injected fetch without external deps', async () => {
  const seen = [];
  const posthog = createPostHogAdapter({
    host: 'https://us.posthog.com',
    projectId: '42',
    apiKey: 'phx_test',
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.authorization });
      return {
        ok: true,
        json: async () => ({
          results: [
            ['/', 1000, 700, 0.65, 800],
            ['/events', 500, 420, 0.4, 200]
          ]
        })
      };
    }
  });

  const phMetrics = await posthog.getPageMetrics({ days: 14 });
  assert.equal(seen[0].url, 'https://us.posthog.com/api/projects/42/query/');
  assert.equal(seen[0].auth, 'Bearer phx_test');
  assert.equal(phMetrics[0].path, '/');
  assert.equal(phMetrics[0].deltaViewsPct, 25);
  assert.equal(phMetrics[1].deltaViewsPct, 150);

  const plausible = createPlausibleAdapter({
    siteId: 'gafferdistrict.com',
    apiKey: 'pl_test',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        results: [{ page: '/dine', pageviews: 640, visitors: 490, bounce_rate: 38, visit_duration: 142 }]
      })
    })
  });

  const plMetrics = await plausible.getPageMetrics({ days: 7 });
  assert.equal(plMetrics[0].path, '/dine');
  assert.equal(plMetrics[0].bounceRate, 0.38);
});

test('HTTP & MCP expose analytics hotspots and version impact with fail-closed auth', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'Hello', expectedVersion: 0, author: 'seed' });

  const analytics = createAnalyticsAgent({
    store,
    adapter: createMockAnalyticsAdapter({
      pages: [{ path: '/', views: 2000, bounceRate: 0.7 }],
      rangeMetrics: { '/': { views: 500, uniqueVisitors: 400, bounceRate: 0.6 } }
    }),
    keyMap: { '/': ['hero.headline'] }
  });

  // HTTP check
  const handler = createCmsHandler({
    store,
    analytics,
    authorize: (req, action) => (action === 'read' ? true : req.headers['x-token'] === 'ok')
  });
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const denied = await fetch(`${baseUrl}/api/cms/analytics/hotspots`);
    assert.equal(denied.status, 403);

    const ok = await fetch(`${baseUrl}/api/cms/analytics/hotspots?days=7`, {
      headers: { 'x-token': 'ok' }
    });
    assert.equal(ok.status, 200);
    const report = await ok.json();
    assert.equal(report.hotspots[0].path, '/');
    assert.equal(report.hotspots[0].contentKeys[0].key, 'hero.headline');

    const impactRes = await fetch(`${baseUrl}/api/cms/analytics/impact/hero.headline?windowDays=7`, {
      headers: { 'x-token': 'ok' }
    });
    assert.equal(impactRes.status, 200);
    const impact = await impactRes.json();
    assert.equal(impact.verdict, 'neutral');
  } finally {
    server.close();
  }

  // MCP check
  const mcp = createCmsMcpServer({ store, analytics, author: 'analytics-agent' });
  const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes('cms_analytics_hotspots'));
  assert.ok(names.includes('cms_version_impact'));

  const call = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'cms_analytics_hotspots', arguments: { days: 14 } }
  });
  assert.equal(call.result.isError, false);
  const parsed = JSON.parse(call.result.content[0].text);
  assert.equal(parsed.hotspots[0].quadrant, 'fix-first');
});
