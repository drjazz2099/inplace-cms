import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { createContentCritic, lintContent } from '../packages/critic/src/index.mjs';
import { createCmsHandler } from '../packages/http/src/index.mjs';
import { createCmsMcpServer } from '../packages/mcp/src/index.mjs';

test('lintContent flags AI clichés, weak CTAs, and rewards crisp human copy', () => {
  const sloppy = lintContent({
    key: 'hero.headline',
    type: 'text',
    value: 'Unlock the power of our vibrant tapestry to seamlessly elevate your unforgettable journey!'
  });
  assert.ok(sloppy.score.humanness < 60, `expected low humanness, got ${sloppy.score.humanness}`);
  assert.ok(sloppy.findings.some((f) => f.id === 'ai-cliche'));
  assert.ok(sloppy.findings.some((f) => f.id === 'length-budget'));

  const weakCta = lintContent({
    key: 'hero.cta',
    type: 'link',
    value: { label: 'Explore Now', href: '/events' }
  });
  assert.equal(weakCta.slot, 'cta');
  assert.ok(weakCta.findings.some((f) => f.id === 'weak-cta'));

  const crisp = lintContent({
    key: 'hero.headline',
    type: 'text',
    value: 'Edit your real page in 5 minutes.'
  });
  assert.equal(crisp.grade, 'A');
  assert.equal(crisp.findings.length, 0);
});

test('createContentCritic blends pluggable LLM review with deterministic lint and pins expectedVersion', async () => {
  const critic = createContentCritic({
    brandVoice: 'Plainspoken, specific, zero buzzwords.',
    complete: async () =>
      JSON.stringify({
        humanness: 55,
        clarity: 70,
        impact: 50,
        summary: 'Too generic for a local visitor.',
        strengths: ['Short'],
        issues: ['Generic CTA label'],
        suggestedValue: 'See this weekend\'s events',
        rationale: 'Tells visitors exactly what they will find.'
      })
  });

  const report = await critic.critiqueDraft({
    key: 'hero.cta',
    type: 'link',
    value: { label: 'Explore Now', href: '/events' },
    expectedVersion: 4
  });

  assert.equal(report.stage, 'hybrid');
  assert.ok(report.proposal);
  assert.equal(report.proposal.expectedVersion, 4);
  assert.deepEqual(report.proposal.suggestedValue, {
    label: 'See this weekend\'s events',
    href: '/events'
  });

  // Malformed LLM output falls back cleanly to deterministic stage
  const brokenCritic = createContentCritic({
    complete: async () => 'not valid json at all'
  });
  const fallback = await brokenCritic.critiqueDraft({
    key: 'hero.headline',
    value: 'Plain headline'
  });
  assert.equal(fallback.stage, 'deterministic');
  assert.ok(fallback.llmWarning);
});

test('HTTP POST /content/:key/critique fails closed without write auth and critiques drafts when authorized', async () => {
  const store = createCmsStore();
  await store.save({
    key: 'hero.headline',
    value: 'Delve into our vibrant seamless platform',
    expectedVersion: 0,
    author: 'seed'
  });

  const handler = createCmsHandler({
    store,
    authorize: (req, action) => {
      if (action === 'read') return true;
      return req.headers['x-token'] === 'editor-ok' ? { allowed: true, author: 'editor' } : false;
    }
  });

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Anonymous caller must be blocked (fail-closed)
    const denied = await fetch(`${baseUrl}/api/cms/content/hero.headline/critique`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(denied.status, 403);

    // Authorized editor gets critique of stored key
    const ok = await fetch(`${baseUrl}/api/cms/content/hero.headline/critique`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 'editor-ok' },
      body: JSON.stringify({})
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.expectedVersion, 1);
    assert.ok(body.findings.some((f) => f.id === 'ai-cliche'));
  } finally {
    server.close();
  }
});

test('MCP cms_critique_content critiques stored keys without mutating version history', async () => {
  const store = createCmsStore();
  await store.save({
    key: 'hero.cta',
    type: 'link',
    value: { label: 'Learn More', href: '/about' },
    expectedVersion: 0,
    author: 'seed'
  });
  const mcp = createCmsMcpServer({ store, author: 'critic-agent' });

  const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.ok(list.result.tools.some((t) => t.name === 'cms_critique_content'));

  const res = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'cms_critique_content', arguments: { key: 'hero.cta' } }
  });
  assert.equal(res.result.isError, false);
  const payload = JSON.parse(res.result.content[0].text);
  assert.ok(payload.findings.some((f) => f.id === 'weak-cta'));

  // Confirm store was never mutated
  const current = await store.get('hero.cta');
  assert.equal(current.version, 1);
});
