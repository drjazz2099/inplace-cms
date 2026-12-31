import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { createCmsMcpServer } from '../packages/mcp/src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, '../packages/mcp/src/cli.mjs');

test('MCP server handles initialize, tools/list, OCC updates, and rollback', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'Human headline', expectedVersion: 0, author: 'human' });
  const mcp = createCmsMcpServer({ store, author: 'review-agent' });

  const init = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'inplace-cms');

  const notif = await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notif, null);

  const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(list.result.tools.some((t) => t.name === 'cms_update_content'));

  const stale = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'cms_update_content',
      arguments: { key: 'hero.headline', value: 'Overwrite', expectedVersion: 0 }
    }
  });
  assert.equal(stale.result.isError, true);
  const stalePayload = JSON.parse(stale.result.content[0].text);
  assert.equal(stalePayload.code, 'VERSION_CONFLICT');
  assert.equal(stalePayload.actualVersion, 1);

  const ok = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'cms_update_content',
      arguments: { key: 'hero.headline', value: 'Agent refined headline', expectedVersion: 1, note: 'Tightened copy' }
    }
  });
  assert.equal(ok.result.isError, false);
  const okPayload = JSON.parse(ok.result.content[0].text);
  assert.equal(okPayload.version, 2);
  assert.equal(okPayload.author, 'review-agent');

  const rolled = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'cms_rollback',
      arguments: { key: 'hero.headline', targetVersion: 1, expectedVersion: 2 }
    }
  });
  assert.equal(rolled.result.isError, false);
  const rolledPayload = JSON.parse(rolled.result.content[0].text);
  assert.equal(rolledPayload.version, 3);
  assert.equal(rolledPayload.value, 'Human headline');

  const archived = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'cms_archive_content', arguments: { key: 'hero.headline', expectedVersion: 3 } }
  });
  assert.equal(archived.result.isError, false);
  assert.equal(JSON.parse(archived.result.content[0].text).archived, true);

  const restored = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'cms_restore_content', arguments: { key: 'hero.headline', expectedVersion: 4 } }
  });
  assert.equal(restored.result.isError, false);
  assert.equal(JSON.parse(restored.result.content[0].text).archived, false);
});

test('MCP stdio CLI preserves strict request ordering over pipes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inplace-mcp-cli-'));
  const file = path.join(dir, 'content.json');

  try {
    const child = spawn(process.execPath, [cliPath, '--file', file, '--author', 'pipe-agent'], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const lines = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'cms_update_content',
          arguments: { key: 'hero.title', value: 'Ordered', expectedVersion: 0 }
        }
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'cms_get_content',
          arguments: { key: 'hero.title' }
        }
      })
    ];

    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stdin.write(`${lines.join('\n')}\n`);
    child.stdin.end();

    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0);

    const responses = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

    assert.deepEqual(
      responses.map((r) => r.id),
      [1, 2, 3]
    );
    assert.equal(responses[1].result.isError, false);
    assert.equal(responses[2].result.isError, false);
    const readRecord = JSON.parse(responses[2].result.content[0].text);
    assert.equal(readRecord.value, 'Ordered');
    assert.equal(readRecord.version, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('MCP server handles ping, list/versions/diff, unknown tools, disabled agents, and JSON-RPC error codes', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.headline', value: 'V1', expectedVersion: 0, author: 'alice' });
  await store.save({ key: 'hero.headline', value: 'V2', expectedVersion: 1, author: 'bob' });

  const mcp = createCmsMcpServer({ store, critic: null, analytics: null });

  assert.deepEqual(await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'ping' }), {
    jsonrpc: '2.0',
    id: 1,
    result: {}
  });

  const invalidReq = await mcp.handleMessage(null);
  assert.equal(invalidReq.error.code, -32600);

  const missingMethod = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'nope/method' });
  assert.equal(missingMethod.error.code, -32601);

  // Disabled critic & unconfigured analytics should be omitted from tools/list
  const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const toolNames = list.result.tools.map((t) => t.name);
  assert.equal(toolNames.includes('cms_critique_content'), false);
  assert.equal(toolNames.includes('cms_analytics_hotspots'), false);
  assert.equal(toolNames.includes('cms_version_impact'), false);

  // cms_list_keys, cms_list_versions, cms_diff_versions
  const keysRes = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'cms_list_keys', arguments: {} }
  });
  assert.equal(JSON.parse(keysRes.result.content[0].text).keys[0].key, 'hero.headline');

  const versionsRes = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'cms_list_versions', arguments: { key: 'hero.headline' } }
  });
  assert.equal(JSON.parse(versionsRes.result.content[0].text).versions.length, 2);

  const diffRes = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'cms_diff_versions', arguments: { key: 'hero.headline', fromVersion: 1, toVersion: 2 } }
  });
  assert.ok(JSON.parse(diffRes.result.content[0].text).hunks.some((h) => h.type === 'add' && h.line === 'V2'));

  // Missing key & unknown tool & disabled tools return isError: true
  const missingKey = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'cms_get_content', arguments: { key: 'missing.key' } }
  });
  assert.equal(missingKey.result.isError, true);

  const unknownTool = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'cms_nonexistent', arguments: {} }
  });
  assert.equal(unknownTool.result.isError, true);

  const disabledCritic = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'cms_critique_content', arguments: { key: 'hero.headline' } }
  });
  assert.equal(disabledCritic.result.isError, true);

  const disabledAnalytics = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'cms_analytics_hotspots', arguments: {} }
  });
  assert.equal(disabledAnalytics.result.isError, true);
});
