import type { Readable, Writable } from 'node:stream';
import type { CmsStore } from '../../core/src/index.d.ts';
import type { ContentCritic } from '../../critic/src/index.d.ts';
import type { AnalyticsAgent } from '../../analytics/src/index.d.ts';

export const CMS_MCP_TOOLS: Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}>;

export function createCmsMcpServer(options: {
  store: CmsStore;
  author?: string;
  serverName?: string;
  version?: string;
  critic?: ContentCritic | false | null;
  analytics?: AnalyticsAgent | null;
}): {
  tools: typeof CMS_MCP_TOOLS;
  handleMessage(message: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  startStdio(input?: Readable, output?: Writable): unknown;
};
