export type ContentType = 'text' | 'markdown' | 'link' | 'image' | 'json';

export interface LinkValue {
  label: string;
  href: string;
  external?: boolean;
}

export interface ImageValue {
  src: string;
  alt: string;
  caption?: string;
}

export interface ContentRecord<T = unknown> {
  key: string;
  type: ContentType;
  value: T;
  version: number;
  author: string;
  note: string;
  archived?: boolean;
  updatedAt: string;
}

export interface DiffHunk {
  type: 'equal' | 'add' | 'remove';
  line: string;
}

export interface VersionDiff {
  key: string;
  from: { version: number; author: string; updatedAt: string };
  to: { version: number; author: string; updatedAt: string };
  hunks: DiffHunk[];
}

export interface StorageAdapter {
  readAll(): Promise<Record<string, ContentRecord[]>>;
  readKey(key: string): Promise<ContentRecord[]>;
  writeKey(key: string, versions: ContentRecord[]): Promise<void>;
  saveAtomic?(input: {
    key: string;
    type: ContentType;
    value: unknown;
    expectedVersion: number;
    author: string;
    note: string;
    updatedAt: string;
  }): Promise<ContentRecord>;
}

export class CmsError extends Error {
  code: string;
  status?: number;
}

export class ConflictError extends CmsError {
  key: string;
  expectedVersion: number;
  actualVersion: number;
  current: ContentRecord | null;
  status: 409;
}

export class ValidationError extends CmsError {
  status: 400;
}

export class NotFoundError extends CmsError {
  status: 404;
}

export function validateKey(key: string): string;
export function isSafeUrl(url: string): boolean;
export function escapeHtml(input: unknown): string;
export function renderSafeMarkdown(markdown: string): string;
export function validateContentValue(type: ContentType, value: unknown): unknown;
export function diffValues(fromValue: unknown, toValue: unknown): DiffHunk[];

export function createMemoryAdapter(initialEntries?: Record<string, ContentRecord[]>): StorageAdapter;
export function createJsonFileAdapter(filePath: string): StorageAdapter & { filePath: string };

export interface CmsStore {
  list(options?: { includeArchived?: boolean }): Promise<Record<string, ContentRecord>>;
  resolveLocale<T = unknown>(input: {
    key: string;
    locale?: string;
    fallbackLocale?: string;
  }): Promise<ContentRecord<T> | null>;
  get<T = unknown>(key: string): Promise<ContentRecord<T> | null>;
  save<T = unknown>(input: {
    key: string;
    type?: ContentType;
    value: T;
    expectedVersion: number;
    author?: string;
    note?: string;
    archived?: boolean;
  }): Promise<ContentRecord<T>>;
  listVersions<T = unknown>(key: string): Promise<ContentRecord<T>[]>;
  getVersion<T = unknown>(key: string, version: number): Promise<ContentRecord<T>>;
  diff(key: string, fromVersion: number, toVersion: number): Promise<VersionDiff>;
  rollback<T = unknown>(input: {
    key: string;
    targetVersion: number;
    expectedVersion: number;
    author?: string;
    note?: string;
  }): Promise<ContentRecord<T>>;
  archive<T = unknown>(input: {
    key: string;
    expectedVersion: number;
    author?: string;
    note?: string;
  }): Promise<ContentRecord<T>>;
  restore<T = unknown>(input: {
    key: string;
    expectedVersion: number;
    author?: string;
    note?: string;
  }): Promise<ContentRecord<T>>;
  seed(entries?: Array<{
    key: string;
    type?: ContentType;
    value: unknown;
    author?: string;
    note?: string;
  }>): Promise<void>;
}

export function createCmsStore(options?: {
  adapter?: StorageAdapter;
  now?: () => string;
}): CmsStore;
