import readline from 'node:readline';
import { CmsError } from '../../core/src/index.mjs';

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
export function createCmsMcpServer({ store, author = 'mcp-agent', serverName = 'inplace-cms', version = '0.1.0' }) {
  if (!store) throw new Error('createCmsMcpServer requires a store.');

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
      return { jsonrpc: '2.0', id, result: { tools: CMS_MCP_TOOLS } };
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
