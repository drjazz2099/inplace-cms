const DEFAULT_THRESHOLDS = {
  highBounceRate: 0.6,
  lowBounceRate: 0.42,
  surgeDeltaPct: 30,
  minViewsForHighTraffic: 50
};

function normalizePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '/';
  let p = rawPath.trim();
  try {
    if (p.startsWith('http://') || p.startsWith('https://')) {
      p = new URL(p).pathname;
    }
  } catch {
    // keep raw path
  }
  const qIdx = p.indexOf('?');
  if (qIdx >= 0) p = p.slice(0, qIdx);
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

function normalizeBounceRate(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  // Accept both 0..1 ratios and 0..100 percentages
  return num > 1 ? Math.min(1, +(num / 100).toFixed(4)) : +Math.min(1, num).toFixed(4);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function validateSafePath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.length > 256 || /['";\\\r\n]/.test(pathname)) {
    throw new Error(`Invalid analytics path: "${String(pathname)}"`);
  }
  return pathname;
}

/**
 * Deterministic hotspot quadrant classification (0 tokens, exact math).
 * Separates pages into:
 * - `fix-first`: High traffic + high bounce (biggest immediate editorial ROI)
 * - `surging`: Sharp period-over-period traffic spike (e.g. seasonal/festival surge)
 * - `hidden-gem`: Low traffic + strong engagement / low bounce (promote from homepage)
 * - `performing`: High traffic + healthy bounce (protect what works)
 * - `stale`: Low traffic + high bounce (archive or consolidate)
 */
export function classifyHotspots(metrics = [], thresholds = {}) {
  const cfg = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const normalized = (metrics || []).map((m) => ({
    path: normalizePath(m.path),
    views: Math.max(0, Number(m.views) || 0),
    uniqueVisitors: Math.max(0, Number(m.uniqueVisitors ?? m.visitors ?? m.views) || 0),
    bounceRate: normalizeBounceRate(m.bounceRate),
    avgEngagementSec: m.avgEngagementSec !== undefined ? Math.max(0, Number(m.avgEngagementSec) || 0) : null,
    conversions: m.conversions !== undefined ? Math.max(0, Number(m.conversions) || 0) : null,
    deltaViewsPct: m.deltaViewsPct !== undefined && m.deltaViewsPct !== null ? Number(m.deltaViewsPct) : null
  }));

  const positiveViews = normalized.map((m) => m.views).filter((v) => v > 0);
  const maxViews = Math.max(1, ...normalized.map((m) => m.views));
  const viewThreshold = Math.max(cfg.minViewsForHighTraffic, Math.min(median(positiveViews), maxViews * 0.35));

  const ranked = normalized.map((item) => {
    const isHighTraffic = item.views >= viewThreshold;
    const isHighBounce = item.bounceRate >= cfg.highBounceRate;
    const isLowBounce = item.bounceRate <= cfg.lowBounceRate;
    const isSurging = item.deltaViewsPct !== null && item.deltaViewsPct >= cfg.surgeDeltaPct && item.views >= cfg.minViewsForHighTraffic / 2;

    let quadrant;
    let reason;
    let recommendedAction;
    let priorityScore;

    if (isHighTraffic && isHighBounce) {
      quadrant = 'fix-first';
      const trafficWeight = Math.min(1, item.views / maxViews);
      priorityScore = Math.min(100, Math.round(75 + trafficWeight * 15 + (item.bounceRate - cfg.highBounceRate) * 25));
      reason = `High traffic (${item.views} views) with elevated ${Math.round(item.bounceRate * 100)}% bounce rate.`;
      recommendedAction = 'Sharpen above-the-fold headline, mobile load speed, and primary CTA; critique copy before saving.';
    } else if (isSurging) {
      quadrant = 'surging';
      priorityScore = Math.min(74, Math.round(55 + Math.min(19, (item.deltaViewsPct || 0) * 0.2)));
      reason = `Traffic surged +${Math.round(item.deltaViewsPct)}% (${item.views} views, ${Math.round(item.bounceRate * 100)}% bounce).`;
      recommendedAction = 'Verify seasonal/event details are fresh and add clear next-step links to capture spike visitors.';
    } else if (!isHighTraffic && isLowBounce && item.views > 0) {
      quadrant = 'hidden-gem';
      priorityScore = Math.min(54, Math.round(40 + (cfg.lowBounceRate - item.bounceRate) * 35));
      reason = `Strong engagement (${Math.round(item.bounceRate * 100)}% bounce) despite lower traffic (${item.views} views).`;
      recommendedAction = 'Feature or link this page more prominently from the homepage or navigation.';
    } else if (isHighTraffic && !isHighBounce) {
      quadrant = 'performing';
      priorityScore = Math.min(29, Math.round(15 + (item.views / maxViews) * 14));
      reason = `Healthy high-traffic page (${item.views} views, ${Math.round(item.bounceRate * 100)}% bounce).`;
      recommendedAction = 'Maintain voice and structure; monitor version impact before major rewrites.';
    } else {
      quadrant = 'stale';
      priorityScore = Math.min(39, Math.round(20 + item.bounceRate * 19));
      reason = `Low traffic (${item.views} views) and high ${Math.round(item.bounceRate * 100)}% bounce.`;
      recommendedAction = 'Consider refreshing the value proposition, merging into another page, or archiving.';
    }

    return {
      ...item,
      quadrant,
      priorityScore: Math.max(0, Math.min(100, priorityScore)),
      reason,
      recommendedAction
    };
  });

  ranked.sort((a, b) => b.priorityScore - a.priorityScore || b.views - a.views);
  return ranked;
}

/**
 * Zero-dependency in-memory analytics adapter for tests, local dev, and offline demos.
 */
export function createMockAnalyticsAdapter({ pages = [], rangeMetrics = null } = {}) {
  return {
    name: 'mock',
    async getPageMetrics() {
      return pages.map((p) => ({ ...p }));
    },
    async getRangeMetrics({ path, startDate, endDate }) {
      const normalized = normalizePath(path);
      if (typeof rangeMetrics === 'function') {
        return rangeMetrics({ path: normalized, startDate, endDate });
      }
      if (rangeMetrics && rangeMetrics[normalized]) {
        const entry = rangeMetrics[normalized];
        if (typeof entry === 'function') return entry({ startDate, endDate });
        return entry;
      }
      return null;
    }
  };
}

/**
 * Zero-dependency PostHog HogQL Analytics Adapter (Node 20+ native fetch).
 * Queries PostHog's official Query API for per-path pageviews, unique visitors,
 * single-pageview session bounce rate, and period-over-period growth.
 */
export function createPostHogAdapter({
  host = 'https://us.posthog.com',
  projectId,
  apiKey,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!projectId) throw new Error('createPostHogAdapter requires projectId.');
  if (!apiKey) throw new Error('createPostHogAdapter requires apiKey.');
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available.');

  const base = host.replace(/\/+$/, '');
  const endpoint = `${base}/api/projects/${encodeURIComponent(String(projectId))}/query/`;

  async function runHogql(query) {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query } })
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`PostHog query failed (HTTP ${res.status}): ${detail.slice(0, 200)}`);
    }
    const payload = await res.json();
    return Array.isArray(payload.results) ? payload.results : [];
  }

  return {
    name: 'posthog',
    async getPageMetrics({ days = 14 } = {}) {
      const safeDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 14)));
      const doubleDays = safeDays * 2;

      // Single HogQL query returning current window + prior window comparison per pathname
      const query = `
        WITH session_pages AS (
          SELECT
            properties.$session_id AS sid,
            count() AS session_pv
          FROM events
          WHERE event = '$pageview'
            AND timestamp >= now() - INTERVAL ${safeDays} DAY
            AND properties.$session_id IS NOT NULL
          GROUP BY sid
        ),
        current_period AS (
          SELECT
            ifNull(properties.$pathname, '/') AS path,
            count() AS views,
            count(DISTINCT distinct_id) AS unique_visitors,
            countIf(sp.session_pv = 1) / greatest(count(), 1) AS bounce_rate
          FROM events e
          LEFT JOIN session_pages sp ON e.properties.$session_id = sp.sid
          WHERE e.event = '$pageview'
            AND e.timestamp >= now() - INTERVAL ${safeDays} DAY
          GROUP BY path
        ),
        prior_period AS (
          SELECT
            ifNull(properties.$pathname, '/') AS path,
            count() AS prior_views
          FROM events
          WHERE event = '$pageview'
            AND timestamp >= now() - INTERVAL ${doubleDays} DAY
            AND timestamp < now() - INTERVAL ${safeDays} DAY
          GROUP BY path
        )
        SELECT
          c.path,
          c.views,
          c.unique_visitors,
          c.bounce_rate,
          ifNull(p.prior_views, 0) AS prior_views
        FROM current_period c
        LEFT JOIN prior_period p ON c.path = p.path
        ORDER BY c.views DESC
        LIMIT 100
      `;

      const rows = await runHogql(query);
      return rows.map(([path, views, uniqueVisitors, bounceRate, priorViews]) => {
        const cur = Number(views) || 0;
        const prev = Number(priorViews) || 0;
        const deltaViewsPct = prev > 0 ? round1(((cur - prev) / prev) * 100) : null;
        return {
          path: normalizePath(String(path || '/')),
          views: cur,
          uniqueVisitors: Number(uniqueVisitors) || 0,
          bounceRate: normalizeBounceRate(bounceRate),
          deltaViewsPct
        };
      });
    },

    async getRangeMetrics({ path, startDate, endDate }) {
      const safePath = validateSafePath(normalizePath(path));
      const startIso = new Date(startDate).toISOString();
      const endIso = new Date(endDate).toISOString();

      const query = `
        WITH session_pages AS (
          SELECT
            properties.$session_id AS sid,
            count() AS session_pv
          FROM events
          WHERE event = '$pageview'
            AND timestamp >= parseDateTimeBestEffort('${startIso}')
            AND timestamp < parseDateTimeBestEffort('${endIso}')
            AND properties.$session_id IS NOT NULL
          GROUP BY sid
        )
        SELECT
          count() AS views,
          count(DISTINCT distinct_id) AS unique_visitors,
          countIf(sp.session_pv = 1) / greatest(count(), 1) AS bounce_rate
        FROM events e
        LEFT JOIN session_pages sp ON e.properties.$session_id = sp.sid
        WHERE e.event = '$pageview'
          AND ifNull(e.properties.$pathname, '/') = '${safePath}'
          AND e.timestamp >= parseDateTimeBestEffort('${startIso}')
          AND e.timestamp < parseDateTimeBestEffort('${endIso}')
      `;

      const rows = await runHogql(query);
      if (!rows.length) return { views: 0, uniqueVisitors: 0, bounceRate: 0 };
      const [views, uniqueVisitors, bounceRate] = rows[0];
      return {
        views: Number(views) || 0,
        uniqueVisitors: Number(uniqueVisitors) || 0,
        bounceRate: normalizeBounceRate(bounceRate)
      };
    }
  };
}

/**
 * Zero-dependency Plausible Analytics API Adapter (Node 20+ native fetch).
 */
export function createPlausibleAdapter({
  siteId,
  apiKey,
  host = 'https://plausible.io',
  fetchImpl = globalThis.fetch
} = {}) {
  if (!siteId) throw new Error('createPlausibleAdapter requires siteId.');
  if (!apiKey) throw new Error('createPlausibleAdapter requires apiKey.');
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available.');

  const base = host.replace(/\/+$/, '');

  async function getJson(pathname) {
    const res = await fetchImpl(`${base}${pathname}`, {
      headers: { authorization: `Bearer ${apiKey}` }
    });
    if (!res.ok) {
      throw new Error(`Plausible API failed (HTTP ${res.status})`);
    }
    return res.json();
  }

  return {
    name: 'plausible',
    async getPageMetrics({ days = 14 } = {}) {
      const safeDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 14)));
      const end = new Date();
      const start = new Date(end.getTime() - safeDays * 86_400_000);
      const dateRange = `${start.toISOString().slice(0, 10)},${end.toISOString().slice(0, 10)}`;
      const qs = new URLSearchParams({
        site_id: siteId,
        period: 'custom',
        date: dateRange,
        property: 'event:page',
        metrics: 'visitors,pageviews,bounce_rate,visit_duration',
        limit: '100'
      });
      const data = await getJson(`/api/v1/stats/breakdown?${qs.toString()}`);
      return (data.results || []).map((row) => ({
        path: normalizePath(row.page || '/'),
        views: Number(row.pageviews) || 0,
        uniqueVisitors: Number(row.visitors) || 0,
        bounceRate: normalizeBounceRate(row.bounce_rate),
        avgEngagementSec: Number(row.visit_duration) || 0,
        deltaViewsPct: null
      }));
    },

    async getRangeMetrics({ path, startDate, endDate }) {
      const safePath = validateSafePath(normalizePath(path));
      const dateRange = `${new Date(startDate).toISOString().slice(0, 10)},${new Date(endDate).toISOString().slice(0, 10)}`;
      const qs = new URLSearchParams({
        site_id: siteId,
        period: 'custom',
        date: dateRange,
        metrics: 'visitors,pageviews,bounce_rate,visit_duration',
        filters: `event:page==${safePath}`
      });
      const data = await getJson(`/api/v1/stats/aggregate?${qs.toString()}`);
      const r = data.results || {};
      return {
        views: Number(r.pageviews?.value) || 0,
        uniqueVisitors: Number(r.visitors?.value) || 0,
        bounceRate: normalizeBounceRate(r.bounce_rate?.value),
        avgEngagementSec: Number(r.visit_duration?.value) || 0
      };
    }
  };
}

/**
 * Editorial Analytics Agent: maps page traffic/bounce hotspots directly onto
 * inplace-cms content keys and measures before/after impact of CMS version saves.
 */
export function createAnalyticsAgent({
  adapter,
  store = null,
  keyMap = {},
  complete = null,
  thresholds = {}
} = {}) {
  if (!adapter || typeof adapter.getPageMetrics !== 'function') {
    throw new Error('createAnalyticsAgent requires an AnalyticsAdapter with getPageMetrics().');
  }

  function resolveKeysForPath(pathname) {
    const normalized = normalizePath(pathname);
    if (typeof keyMap === 'function') {
      return keyMap(normalized) || [];
    }
    if (keyMap && typeof keyMap === 'object') {
      return Array.isArray(keyMap[normalized]) ? keyMap[normalized] : [];
    }
    return [];
  }

  function resolvePathForKey(key) {
    if (keyMap && typeof keyMap === 'object' && typeof keyMap !== 'function') {
      for (const [p, keys] of Object.entries(keyMap)) {
        if (Array.isArray(keys) && keys.includes(key)) {
          return normalizePath(p);
        }
      }
    }
    return null;
  }

  async function analyzeHotspots({ days = 14, limit = 20 } = {}) {
    const rawMetrics = await adapter.getPageMetrics({ days });
    const classified = classifyHotspots(rawMetrics, thresholds);

    let allItems = null;
    if (store && typeof store.list === 'function') {
      allItems = await store.list();
    }

    const enriched = classified.slice(0, limit).map((item) => {
      const mappedKeys = resolveKeysForPath(item.path);
      const contentKeys = mappedKeys.map((key) => {
        const rec = allItems ? allItems[key] : null;
        return {
          key,
          version: rec ? rec.version : null,
          updatedAt: rec ? rec.updatedAt : null,
          author: rec ? rec.author : null
        };
      });
      return {
        ...item,
        contentKeys
      };
    });

    const quadrants = {
      'fix-first': enriched.filter((i) => i.quadrant === 'fix-first'),
      surging: enriched.filter((i) => i.quadrant === 'surging'),
      'hidden-gem': enriched.filter((i) => i.quadrant === 'hidden-gem'),
      performing: enriched.filter((i) => i.quadrant === 'performing'),
      stale: enriched.filter((i) => i.quadrant === 'stale')
    };

    const totalViews = classified.reduce((sum, i) => sum + i.views, 0);
    const weightedBounce =
      totalViews > 0
        ? +(classified.reduce((sum, i) => sum + i.bounceRate * i.views, 0) / totalViews).toFixed(4)
        : 0;

    const topFix = quadrants['fix-first'][0];
    const topSurge = quadrants.surging[0];
    const summaryParts = [
      `Analyzed ${classified.length} page(s) over ${days}d (${totalViews} views, ${Math.round(weightedBounce * 100)}% weighted bounce).`
    ];
    if (topFix) {
      summaryParts.push(
        `Top priority: ${topFix.path} (${topFix.views} views, ${Math.round(topFix.bounceRate * 100)}% bounce).`
      );
    }
    if (topSurge) {
      summaryParts.push(`Surging: ${topSurge.path} (+${Math.round(topSurge.deltaViewsPct)}% views).`);
    }

    const report = {
      provider: adapter.name || 'custom',
      days,
      generatedAt: new Date().toISOString(),
      totals: {
        pages: classified.length,
        views: totalViews,
        weightedBounceRate: weightedBounce
      },
      quadrantCounts: {
        'fix-first': quadrants['fix-first'].length,
        surging: quadrants.surging.length,
        'hidden-gem': quadrants['hidden-gem'].length,
        performing: quadrants.performing.length,
        stale: quadrants.stale.length
      },
      hotspots: enriched,
      summary: summaryParts.join(' '),
      editorialBrief: null
    };

    if (typeof complete === 'function' && enriched.length > 0) {
      try {
        const prompt = [
          'You are an editorial strategist advising website editors based on real analytics.',
          'Never invent numbers; cite only the metrics provided below.',
          `Analytics summary (${days}d): ${JSON.stringify(enriched.slice(0, 6))}`,
          'Write a crisp 3-bullet action brief naming the exact page paths and CMS content keys to edit first.'
        ].join('\n');
        const brief = await complete(prompt, { report });
        if (typeof brief === 'string' && brief.trim()) {
          report.editorialBrief = brief.trim();
        }
      } catch (err) {
        report.editorialBriefWarning = err && err.message ? err.message : 'LLM brief failed.';
      }
    }

    return report;
  }

  async function measureVersionImpact({ key, path, targetVersion, windowDays = 7, minSampleViews = 20 } = {}) {
    if (!store) {
      throw new Error('measureVersionImpact requires createAnalyticsAgent({ store }) to read version history.');
    }
    if (typeof adapter.getRangeMetrics !== 'function') {
      throw new Error(`Analytics adapter "${adapter.name || 'custom'}" does not implement getRangeMetrics().`);
    }
    const versions = await store.listVersions(key);
    if (!versions.length) {
      return {
        key,
        path: path || resolvePathForKey(key),
        verdict: 'insufficient-data',
        reason: `No version history found for key "${key}".`
      };
    }

    const chosen = targetVersion
      ? versions.find((v) => v.version === Number(targetVersion))
      : versions[0];
    if (!chosen) {
      return {
        key,
        path: path || resolvePathForKey(key),
        verdict: 'insufficient-data',
        reason: `Version ${targetVersion} not found for key "${key}".`
      };
    }

    const resolvedPath = normalizePath(path || resolvePathForKey(key) || '/');
    const changedAt = new Date(chosen.updatedAt || chosen.createdAt);
    const msWindow = Math.max(1, Number(windowDays) || 7) * 86_400_000;
    const beforeStart = new Date(changedAt.getTime() - msWindow).toISOString();
    const pivot = changedAt.toISOString();
    const afterEnd = new Date(changedAt.getTime() + msWindow).toISOString();

    const [before, after] = await Promise.all([
      adapter.getRangeMetrics({ path: resolvedPath, startDate: beforeStart, endDate: pivot }),
      adapter.getRangeMetrics({ path: resolvedPath, startDate: pivot, endDate: afterEnd })
    ]);

    const minViews = Math.max(1, Number(minSampleViews) || 20);
    if (!before || !after || (before.views || 0) < minViews || (after.views || 0) < minViews) {
      return {
        key,
        path: resolvedPath,
        version: chosen.version,
        changedAt: pivot,
        windowDays,
        before: before || null,
        after: after || null,
        delta: null,
        verdict: 'insufficient-data',
        reason: `Need at least ${minViews} pageviews in both before and after windows to evaluate impact.`
      };
    }

    const beforeBounce = normalizeBounceRate(before.bounceRate);
    const afterBounce = normalizeBounceRate(after.bounceRate);
    const bounceDeltaPts = round1((afterBounce - beforeBounce) * 100);
    const viewsDeltaPct = before.views > 0 ? round1(((after.views - before.views) / before.views) * 100) : null;

    let verdict = 'neutral';
    if (bounceDeltaPts <= -3) verdict = 'improved';
    else if (bounceDeltaPts >= 3) verdict = 'regressed';

    return {
      key,
      path: resolvedPath,
      version: chosen.version,
      author: chosen.author,
      note: chosen.note || '',
      changedAt: pivot,
      windowDays,
      before: { ...before, bounceRate: beforeBounce },
      after: { ...after, bounceRate: afterBounce },
      delta: {
        viewsDeltaPct,
        bounceDeltaPts
      },
      verdict
    };
  }

  return {
    analyzeHotspots,
    measureVersionImpact
  };
}
