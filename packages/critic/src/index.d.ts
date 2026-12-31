import type { ContentRecord, ContentType } from '../../core/src/index.d.ts';

export type EditorialSlot = 'cta' | 'headline' | 'subhead' | 'alt' | 'body';
export type FindingSeverity = 'error' | 'warn' | 'info';
export type FindingDimension = 'humanness' | 'clarity' | 'impact';

export interface CriticFinding {
  id: string;
  severity: FindingSeverity;
  dimension: FindingDimension;
  message: string;
  match?: string;
  suggestion?: string;
}

export interface CriticScore {
  overall: number;
  humanness: number;
  clarity: number;
  impact: number;
}

export interface CriticStats {
  words: number;
  sentences: number;
  avgSentenceWords: number;
  clicheCount: number;
  passiveCount: number;
  hedgeCount: number;
}

export interface LintResult {
  key: string;
  slot: EditorialSlot;
  text: string;
  stats: CriticStats;
  score: CriticScore;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  findings: CriticFinding[];
}

export interface RewriteProposal<T = unknown> {
  key: string;
  type: ContentType;
  expectedVersion: number;
  suggestedValue: T;
  rationale: string;
}

export interface CritiqueReport<T = unknown> {
  key: string;
  type: ContentType;
  slot: EditorialSlot;
  expectedVersion: number;
  stage: 'deterministic' | 'hybrid';
  score: CriticScore;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  stats: CriticStats;
  findings: CriticFinding[];
  summary: string;
  strengths?: string[];
  llmIssues?: string[];
  llmWarning?: string;
  proposal: RewriteProposal<T> | null;
}

export type LlmCompleteFn = (
  prompt: string,
  context: { key: string; type: ContentType; slot: EditorialSlot; lint: LintResult }
) => Promise<string>;

export interface ContentCritic {
  lint: typeof lintContent;
  critiqueDraft<T = unknown>(input: {
    key?: string;
    type?: ContentType;
    value: T;
    expectedVersion?: number;
    slot?: EditorialSlot;
    brandVoice?: string;
  }): Promise<CritiqueReport<T>>;
  critiqueRecord<T = unknown>(
    record: ContentRecord<T>,
    options?: { slot?: EditorialSlot; brandVoice?: string }
  ): Promise<CritiqueReport<T>>;
}

export function extractPlainText(value: unknown, type?: ContentType): string;
export function inferSlot(key?: string, type?: ContentType): EditorialSlot;
export function lintContent(input?: {
  key?: string;
  type?: ContentType;
  value?: unknown;
  slot?: EditorialSlot;
  maxWords?: number;
  customCliches?: string[];
}): LintResult;

export function createContentCritic(options?: {
  complete?: LlmCompleteFn | null;
  brandVoice?: string;
  customCliches?: string[];
  maxWordsBySlot?: Partial<Record<EditorialSlot, number>>;
}): ContentCritic;
