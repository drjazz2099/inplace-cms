import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCmsStore, createJsonFileAdapter } from '../packages/core/src/index.mjs';
import { createCmsHandler } from '../packages/http/src/index.mjs';
import { createContentCritic } from '../packages/critic/src/index.mjs';
import { createAnalyticsAgent, createMockAnalyticsAdapter } from '../packages/analytics/src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4040);
const contentFile = process.env.CONTENT_FILE ? path.resolve(process.env.CONTENT_FILE) : path.join(__dirname, 'content.json');

const store = createCmsStore({ adapter: createJsonFileAdapter(contentFile) });
await store.seed([
  {
    key: 'hero.headline',
    type: 'text',
    value: 'Edit your real page, not a separate admin form.',
    author: 'seed',
    note: 'Initial headline'
  },
  {
    key: 'hero.subhead',
    type: 'text',
    value: 'Click any dashed block below to edit inline. Every save checks expectedVersion, keeps full history, and exposes the exact same keys over MCP.',
    author: 'seed',
    note: 'Initial subhead'
  },
  {
    key: 'hero.cta',
    type: 'link',
    value: { label: 'Read the architecture notes', href: 'https://github.com/drjazz2099/inplace-cms' },
    author: 'seed',
    note: 'Initial CTA'
  },
  {
    key: 'feature.note',
    type: 'text',
    value: 'Try clicking "Simulate concurrent edit" while editing the headline to see Optimistic Concurrency Control (HTTP 409) in action.',
    author: 'seed',
    note: 'Initial note'
  }
]);

const critic = createContentCritic({
  brandVoice: 'Direct, concrete, human, zero marketing fluff.'
});

const analytics = createAnalyticsAgent({
  store,
  adapter: createMockAnalyticsAdapter({
    pages: [
      { path: '/', views: 4820, uniqueVisitors: 3410, bounceRate: 0.68, deltaViewsPct: 12 },
      { path: '/events', views: 1960, uniqueVisitors: 1620, bounceRate: 0.54, deltaViewsPct: 86 },
      { path: '/guides/parking', views: 410, uniqueVisitors: 380, bounceRate: 0.28, deltaViewsPct: 9 },
      { path: '/archive-2023', views: 42, uniqueVisitors: 39, bounceRate: 0.81, deltaViewsPct: -22 }
    ]
  }),
  keyMap: {
    '/': ['hero.headline', 'hero.subhead', 'hero.cta'],
    '/events': ['feature.note']
  }
});

// Local demo only: allows writes without auth and trusts an x-demo-author header.
// In production, replace this with your session or token verification.
const cmsHandler = createCmsHandler({
  store,
  basePath: '/api/cms',
  critic,
  analytics,
  authorize: (req, action) => {
    if (action === 'read') return { allowed: true };
    const author = String(req.headers['x-demo-author'] || 'local-editor').slice(0, 64);
    return { allowed: true, author };
  }
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);

  if (url.pathname.startsWith('/api/cms')) {
    await cmsHandler(req, res);
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = await fs.readFile(path.join(__dirname, 'index.html'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`inplace-cms demo listening at http://localhost:${port}`);
  console.log(`content store: ${contentFile}`);
});
