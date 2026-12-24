import test from 'node:test';
import assert from 'node:assert/strict';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { createCmsMcpServer } from '../packages/mcp/src/index.mjs';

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
});
