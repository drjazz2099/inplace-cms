import type { CmsStore } from '../../core/src/index.d.ts';

export type HotspotQuadrant = 'fix-first' | 'surging' | 'hidden-gem' | 'performing' | 'stale';

export interface PageMetricInput {
  path: string;
  views: number;
  uniqueVisitors?: number;
  visitors?: number;
  bounceRate: number;
  avgEngagementSec?: number;
  conversions?: number;
  deltaViewsPct?: number | null;
}

export interface ClassifiedHotspot {
  path: string;
  views: number;
  uniqueVisitors: number;
  bounceRate: number;
  avgEngagementSec: number | null;
  conversions: number | null;
  deltaViewsPct: number | null;
  quadrant: HotspotQuadrant;
  priorityScore: number;
  reason: string;
  recommendedAction: string;
}

export interface EnrichedHotspot extends ClassifiedHotspot {
  contentKeys: Array<{
    key: string;
    version: number | null;
    updatedAt: string | null;
    author: string | null;
  }>;
}

export interface RangeMetric {
  views: number;
  uniqueVisitors: number;
  bounceRate: number;
  avgEngagementSec?: number;
}

export interface AnalyticsAdapter {
  name?: string;
  getPageMetrics(options?: { days?: number }): Promise<PageMetricInput[]>;
  getRangeMetrics?(options: {
    path: string;
    startDate: string;
    endDate: string;
  }): Promise<RangeMetric | null>;
}

export interface HotspotThresholds {
  highBounceRate?: number;
  lowBounceRate?: number;
  surgeDeltaPct?: number;
  minViewsForHighTraffic?: number;
}

export interface HotspotReport {
  provider: string;
  days: number;
  generatedAt: string;
  totals: {
    pages: number;
    views: number;
    weightedBounceRate: number;
  };
  quadrantCounts: Record<HotspotQuadrant, number>;
  hotspots: EnrichedHotspot[];
  summary: string;
  editorialBrief: string | null;
  editorialBriefWarning?: string;
}

export interface VersionImpactReport {
  key: string;
  path: string | null;
  version?: number;
  author?: string;
  note?: string;
  changedAt?: string;
  windowDays?: number;
  before?: RangeMetric | null;
  after?: RangeMetric | null;
  delta?: {
    viewsDeltaPct: number | null;
    bounceDeltaPts: number;
  } | null;
  verdict: 'improved' | 'regressed' | 'neutral' | 'insufficient-data';
  reason?: string;
}

export interface AnalyticsAgent {
  analyzeHotspots(options?: { days?: number; limit?: number }): Promise<HotspotReport>;
  measureVersionImpact(options: {
    key: string;
    path?: string;
    targetVersion?: number;
    windowDays?: number;
    minSampleViews?: number;
  }): Promise<VersionImpactReport>;
}

export function classifyHotspots(
  metrics: PageMetricInput[],
  thresholds?: HotspotThresholds
): ClassifiedHotspot[];

export function createMockAnalyticsAdapter(options?: {
  pages?: PageMetricInput[];
  rangeMetrics?:
    | Record<string, RangeMetric | ((range: { startDate: string; endDate: string }) => RangeMetric | null)>
    | ((range: { path: string; startDate: string; endDate: string }) => RangeMetric | null);
}): AnalyticsAdapter;

export function createPostHogAdapter(options: {
  host?: string;
  projectId: string | number;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): AnalyticsAdapter;

export function createPlausibleAdapter(options: {
  siteId: string;
  apiKey: string;
  host?: string;
  fetchImpl?: typeof fetch;
}): AnalyticsAdapter;

export function createAnalyticsAgent(options: {
  adapter: AnalyticsAdapter;
  store?: CmsStore | null;
  keyMap?: Record<string, string[]> | ((path: string) => string[]);
  complete?: ((prompt: string, context: { report: HotspotReport }) => Promise<string>) | null;
  thresholds?: HotspotThresholds;
}): AnalyticsAgent;
