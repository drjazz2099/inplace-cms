import type { StorageAdapter } from '../../core/src/index.d.ts';

export interface PgClientLike {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  release(): void;
}

export interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  connect(): Promise<PgClientLike>;
}

export function loadPostgresSchema(options?: {
  keysTable?: string;
  versionsTable?: string;
}): Promise<string>;

export function createPostgresAdapter(options: {
  pool: PgPoolLike;
  keysTable?: string;
  versionsTable?: string;
}): StorageAdapter & { ensureSchema(): Promise<void> };
