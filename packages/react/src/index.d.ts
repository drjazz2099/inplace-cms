import type { ReactNode } from 'react';
import type { ContentRecord, ContentType, ImageValue, LinkValue, VersionDiff } from '../../core/src/index.d.ts';

export interface ContentClient {
  list(): Promise<Record<string, ContentRecord>>;
  get(key: string): Promise<ContentRecord>;
  save(input: {
    key: string;
    type?: ContentType;
    value: unknown;
    expectedVersion: number;
    note?: string;
  }): Promise<ContentRecord>;
  listVersions(key: string): Promise<ContentRecord[]>;
  diff(key: string, from: number, to: number): Promise<VersionDiff>;
  rollback(input: {
    key: string;
    targetVersion: number;
    expectedVersion: number;
    note?: string;
  }): Promise<ContentRecord>;
}

export function createHttpContentClient(options?: {
  basePath?: string;
  headers?: Record<string, string>;
}): ContentClient;

export function ContentProvider(props: {
  client?: ContentClient;
  initialItems?: Record<string, ContentRecord>;
  editMode?: boolean;
  onConflict?: (err: Error & { expectedVersion: number; actualVersion: number; current: ContentRecord | null }) => void;
  children?: ReactNode;
}): ReactNode;

export function useContent<T = unknown>(key: string, fallback?: T): {
  value: T;
  version: number;
  editMode: boolean;
  record: ContentRecord<T> | null;
  save(nextValue: T, options?: { type?: ContentType; expectedVersion?: number; note?: string }): Promise<{
    ok: boolean;
    record?: ContentRecord<T>;
    conflict?: Error & { expectedVersion: number; actualVersion: number; current: ContentRecord | null };
  }>;
};

export function EditableText(props: {
  contentKey: string;
  fallback?: string;
  as?: keyof JSX.IntrinsicElements;
  className?: string;
  multiline?: boolean;
}): ReactNode;

export function EditableLink(props: {
  contentKey: string;
  fallback?: LinkValue;
  className?: string;
}): ReactNode;

export function EditableImage(props: {
  contentKey: string;
  fallback?: ImageValue;
  className?: string;
  onUpload?: (file: File) => Promise<string>;
}): ReactNode;

export function VersionHistoryPanel(props: { contentKey: string }): ReactNode;
