import readline from 'node:readline';
import { CmsError } from '../../core/src/index.mjs';
import { createContentCritic } from '../../critic/src/index.mjs';

const PROTOCOL_VERSION = '2025-03-26';

export const CMS_MCP_TOOLS = [
  {
    name: 'cms_list_keys',
    description: 'List all content keys currently stored in inplace-cms along with their latest version and author.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'cms_get_content',
    description: 'Read a single content key including its current version number for optimistic concurrency control.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: 'Content key (e.g. hero.headline)' } },
      required: ['key'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_update_content',
    description: 'Update a content key using optimistic concurrency control (expectedVersion). Returns a conflict payload if stale.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        type: { type: 'string', enum: ['text', 'markdown', 'link', 'image', 'json'] },
        value: {},
        expectedVersion: { type: 'integer', minimum: 0 },
        note: { type: 'string' }
      },
      required: ['key', 'value', 'expectedVersion'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_list_versions',
    description: 'List version history for a content key, newest first.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_diff_versions',
    description: 'Return a line-level diff between two versions of a content key.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        fromVersion: { type: 'integer', minimum: 1 },
        toVersion: { type: 'integer', minimum: 1 }
      },
      required: ['key', 'fromVersion', 'toVersion'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_rollback',
    description: 'Roll a content key back to a prior version by appending a new version (never erases history).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        targetVersion: { type: 'integer', minimum: 1 },
        expectedVersion: { type: 'integer', minimum: 0 },
        note: { type: 'string' }
      },
      required: ['key', 'targetVersion', 'expectedVersion'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_archive_content',
    description: 'Soft-delete a content key by appending an archived version (history is preserved).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        note: { type: 'string' }
      },
      required: ['key', 'expectedVersion'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_restore_content',
    description: 'Restore an archived content key by appending an active version.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        note: { type: 'string' }
      },
      required: ['key', 'expectedVersion'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_critique_content',
    description:
      'Critique a stored content key (or draft value) for humanness, clarity, AI clichés, and CTA impact. Never mutates the store.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        value: {},
        type: { type: 'string', enum: ['text', 'markdown', 'link', 'image', 'json'] },
        slot: { type: 'string', enum: ['cta', 'headline', 'subhead', 'alt', 'body'] },
        brandVoice: { type: 'string' }
      },
      required: ['key'],
      additionalProperties: false
    }
  },
  {
    name: 'cms_analytics_hotspots',
    description:
      'Identify high/low traffic and bounce-rate hotspots from the configured analytics provider, mapped to editable CMS keys.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365 },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'cms_version_impact',
    description:
      'Compare page views and bounce rate before vs. after a CMS version edit to measure whether copy changes improved performance.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        path: { type: 'string' },
        targetVersion: { type: 'integer', minimum: 1 },
        windowDays: { type: 'integer', minimum: 1, maximum: 90 }
      },
      required: ['key'],
      additionalProperties: false
    }
  }
];

function toolResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError
  };
}

/**
 * Creates a zero-dependency MCP JSON-RPC 2.0 request handler over any CmsStore.
 */
export function createCmsMcpServer({
  store,
  author = 'mcp-agent',
  serverName = 'inplace-cms',
  version = '0.3.0',
  critic = createContentCritic(),
  analytics = null
}) {
  if (!store) throw new Error('createCmsMcpServer requires a store.');
  const availableTools = CMS_MCP_TOOLS.filter((tool) => {
    if (tool.name === 'cms_critique_content' && !critic) return false;
    if ((tool.name === 'cms_analytics_hotspots' || tool.name === 'cms_version_impact') && !analytics) return false;
    return true;
  });

  async function callTool(name, args = {}) {
    try {
      if (name === 'cms_list_keys') {
        const items = await store.list();
        const summary = Object.values(items).map((entry) => ({
          key: entry.key,
          type: entry.type,
          version: entry.version,
          author: entry.author,
          updatedAt: entry.updatedAt
        }));
        return toolResult({ keys: summary });
      }

      if (name === 'cms_get_content') {
        const record = await store.get(args.key);
        if (!record) return toolResult({ error: `Key "${args.key}" not found.` }, true);
        return toolResult(record);
      }

      if (name === 'cms_update_content') {
        const record = await store.save({
          key: args.key,
          type: args.type || 'text',
          value: args.value,
          expectedVersion: args.expectedVersion,
          author,
          note: args.note || 'Updated via MCP'
        });
        return toolResult(record);
      }

      if (name === 'cms_list_versions') {
        const versions = await store.listVersions(args.key);
        return toolResult({ key: args.key, versions });
      }

      if (name === 'cms_diff_versions') {
        const diff = await store.diff(args.key, args.fromVersion, args.toVersion);
        return toolResult(diff);
      }

      if (name === 'cms_rollback') {
        const record = await store.rollback({
          key: args.key,
          targetVersion: args.targetVersion,
          expectedVersion: args.expectedVersion,
          author,
          note: args.note
        });
        return toolResult(record);
      }

      if (name === 'cms_archive_content') {
        const record = await store.archive({
          key: args.key,
          expectedVersion: args.expectedVersion,
          author,
          note: args.note
        });
        return toolResult(record);
      }

      if (name === 'cms_restore_content') {
        const record = await store.restore({
          key: args.key,
          expectedVersion: args.expectedVersion,
          author,
          note: args.note
        });
        return toolResult(record);
      }

      if (name === 'cms_critique_content') {
        if (!critic) return toolResult({ error: 'Content critic is disabled on this MCP server.' }, true);
        const existing = await store.get(args.key);
        const hasDraft = Object.prototype.hasOwnProperty.call(args, 'value');
        if (!hasDraft && !existing) {
          return toolResult({ error: `Key "${args.key}" not found.` }, true);
        }
        const report = await critic.critiqueDraft({
          key: args.key,
          type: args.type || (existing ? existing.type : 'text'),
          value: hasDraft ? args.value : existing.value,
          expectedVersion: existing ? existing.version : 0,
          slot: args.slot,
          brandVoice: args.brandVoice
        });
        return toolResult(report);
      }

      if (name === 'cms_analytics_hotspots') {
        if (!analytics) {
          return toolResult({ error: 'No analytics agent configured on this MCP server.' }, true);
        }
        const report = await analytics.analyzeHotspots({
          days: args.days ?? 14,
          limit: args.limit ?? 20
        });
        return toolResult(report);
      }

      if (name === 'cms_version_impact') {
        if (!analytics) {
          return toolResult({ error: 'No analytics agent configured on this MCP server.' }, true);
        }
        const report = await analytics.measureVersionImpact({
          key: args.key,
          path: args.path,
          targetVersion: args.targetVersion,
          windowDays: args.windowDays ?? 7
        });
        return toolResult(report);
      }

      return toolResult({ error: `Unknown tool: "${name}".` }, true);
    } catch (err) {
      if (err instanceof CmsError) {
        return toolResult(
          {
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
          },
          true
        );
      }
      return toolResult({ error: err.message || 'Tool execution failed.' }, true);
    }
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request.' } };
    }

    const { id, method, params } = message;

    // Notifications do not receive a response.
    if (id === undefined && typeof method === 'string') {
      return null;
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version }
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: availableTools } };
    }

    if (method === 'tools/call') {
      const result = await callTool(params?.name, params?.arguments);
      return { jsonrpc: '2.0', id, result };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: "${String(method)}".` }
    };
  }

  function startStdio(input = process.stdin, output = process.stdout) {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    let queue = Promise.resolve();
    rl.on('line', (line) => {
      if (!line.trim()) return;
      queue = queue
        .then(async () => {
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch {
            output.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } })}\n`
            );
            return;
          }
          const response = await handleMessage(parsed);
          if (response) {
            output.write(`${JSON.stringify(response)}\n`);
          }
        })
        .catch(() => {});
    });
    return rl;
  }

  return { handleMessage, startStdio, tools: CMS_MCP_TOOLS };
}
