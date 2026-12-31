import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CmsStore } from '../../core/src/index.d.ts';
import type { ContentCritic } from '../../critic/src/index.d.ts';
import type { AnalyticsAgent } from '../../analytics/src/index.d.ts';

export type AuthorizeResult =
  | boolean
  | { allowed: true; author?: string }
  | { allowed: false; reason?: string };

export type AuthorizeFn = (
  req: IncomingMessage,
  action: 'read' | 'write',
  key: string | null
) => AuthorizeResult | Promise<AuthorizeResult>;

export function defaultAuthorize(req: IncomingMessage, action: 'read' | 'write'): AuthorizeResult;

export function createCmsHandler(options: {
  store: CmsStore;
  basePath?: string;
  authorize?: AuthorizeFn;
  maxBodyBytes?: number;
  critic?: ContentCritic | false | null;
  analytics?: AnalyticsAgent | null;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<boolean>;
