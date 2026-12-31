#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCmsStore } from '../packages/core/src/index.mjs';
import { lintContent } from '../packages/critic/src/index.mjs';
import {
  classifyHotspots,
  createAnalyticsAgent,
  createMockAnalyticsAdapter
} from '../packages/analytics/src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jsonMode = process.argv.includes('--json');

async function loadJson(relPath) {
  const raw = await fs.readFile(path.join(__dirname, relPath), 'utf8');
  return JSON.parse(raw);
}

export async function runOfflineEvals() {
  const criticCorpus = await loadJson('datasets/critic-corpus.json');
  const analyticsData = await loadJson('datasets/analytics-scenarios.json');

  const failures = [];

  // 1. Critic slop recall
  let slopPassed = 0;
  for (const sample of criticCorpus.slopSamples) {
    const res = lintContent({ key: sample.key, type: sample.type, value: sample.value });
    const ids = new Set(res.findings.map((f) => f.id));
    const scoreOk = res.score.overall <= sample.maxExpectedScore;
    const findingsOk = sample.expectedFindings.every((f) => ids.has(f));
    if (scoreOk && findingsOk) {
      slopPassed += 1;
    } else {
      failures.push({
        suite: 'critic.slopRecall',
        id: sample.id,
        detail: `score=${res.score.overall} (max ${sample.maxExpectedScore}), findings=[${[...ids].join(', ')}] (expected ${sample.expectedFindings.join(', ')})`
      });
    }
  }

  // 2. Critic human precision (false-positive traps)
  let humanPassed = 0;
  for (const sample of criticCorpus.humanSamples) {
    const res = lintContent({ key: sample.key, type: sample.type, value: sample.value });
    const ids = new Set(res.findings.map((f) => f.id));
    const scoreOk = res.score.overall >= sample.minExpectedScore;
    const noForbidden = sample.forbiddenFindings.every((f) => !ids.has(f));
    if (scoreOk && noForbidden) {
      humanPassed += 1;
    } else {
      failures.push({
        suite: 'critic.humanPrecision',
        id: sample.id,
        detail: `score=${res.score.overall} (min ${sample.minExpectedScore}), findings=[${[...ids].join(', ')}]`
      });
    }
  }

  // 3. Critic pairwise rewrite ranking
  let pairPassed = 0;
  for (const pair of criticCorpus.rewritePairs) {
    const before = lintContent({ key: pair.key, type: pair.type, value: pair.before });
    const after = lintContent({ key: pair.key, type: pair.type, value: pair.after });
    const improved = after.score.overall > before.score.overall && after.score.humanness >= before.score.humanness;
    if (improved) {
      pairPassed += 1;
    } else {
      failures.push({
        suite: 'critic.pairwiseRanking',
        id: pair.id,
        detail: `before=${before.score.overall} (hum=${before.score.humanness}) -> after=${after.score.overall} (hum=${after.score.humanness})`
      });
    }
  }

  // 4. Analytics quadrant & top-1 priority accuracy (+ percent/ratio invariance)
  let quadrantTotal = 0;
  let quadrantPassed = 0;
  let top1Passed = 0;

  for (const scenario of analyticsData.hotspotScenarios) {
    const ranked = classifyHotspots(scenario.pages);
    const byPath = Object.fromEntries(ranked.map((r) => [r.path, r]));

    // Verify 0..100 percent format produces identical top-1 and quadrants
    const pctPages = scenario.pages.map((p) => ({ ...p, bounceRate: Math.round(p.bounceRate * 100) }));
    const pctRanked = classifyHotspots(pctPages);
    const pctMatches =
      pctRanked[0]?.path === ranked[0]?.path &&
      pctRanked.every((r, idx) => r.quadrant === ranked[idx].quadrant);

    if (ranked[0]?.path === scenario.expectedTopPath && pctMatches) {
      top1Passed += 1;
    } else {
      failures.push({
        suite: 'analytics.top1Priority',
        id: scenario.id,
        detail: `got top="${ranked[0]?.path}" (expected "${scenario.expectedTopPath}"), pctInvariance=${pctMatches}`
      });
    }

    for (const [p, expectedQ] of Object.entries(scenario.expectedQuadrants)) {
      quadrantTotal += 1;
      if (byPath[p]?.quadrant === expectedQ) {
        quadrantPassed += 1;
      } else {
        failures.push({
          suite: 'analytics.quadrantAccuracy',
          id: `${scenario.id}:${p}`,
          detail: `got "${byPath[p]?.quadrant}" (expected "${expectedQ}")`
        });
      }
    }
  }

  // 5. Analytics version-impact verdict calibration
  let impactPassed = 0;
  for (const sc of analyticsData.impactScenarios) {
    const store = createCmsStore();
    await store.save({ key: 'hero.headline', value: 'V1', expectedVersion: 0, author: 'eval' });
    let call = 0;
    const agent = createAnalyticsAgent({
      store,
      keyMap: { '/': ['hero.headline'] },
      adapter: createMockAnalyticsAdapter({
        pages: [{ path: '/', views: 1000, bounceRate: 0.6 }],
        rangeMetrics: () => {
          call += 1;
          return call === 1 ? sc.before : sc.after;
        }
      })
    });
    const res = await agent.measureVersionImpact({ key: 'hero.headline', windowDays: 7 });
    if (res.verdict === sc.expectedVerdict) {
      impactPassed += 1;
    } else {
      failures.push({
        suite: 'analytics.impactCalibration',
        id: sc.id,
        detail: `got verdict="${res.verdict}" (expected "${sc.expectedVerdict}")`
      });
    }
  }

  const metrics = [
    {
      name: 'Critic: Slop Recall',
      passed: slopPassed,
      total: criticCorpus.slopSamples.length,
      rate: slopPassed / criticCorpus.slopSamples.length,
      threshold: 0.95
    },
    {
      name: 'Critic: Human Precision (No False Positives)',
      passed: humanPassed,
      total: criticCorpus.humanSamples.length,
      rate: humanPassed / criticCorpus.humanSamples.length,
      threshold: 0.95
    },
    {
      name: 'Critic: Pairwise Rewrite Ranking',
      passed: pairPassed,
      total: criticCorpus.rewritePairs.length,
      rate: pairPassed / criticCorpus.rewritePairs.length,
      threshold: 0.95
    },
    {
      name: 'Analytics: Top-1 Priority & Noise Resistance',
      passed: top1Passed,
      total: analyticsData.hotspotScenarios.length,
      rate: top1Passed / analyticsData.hotspotScenarios.length,
      threshold: 1.0
    },
    {
      name: 'Analytics: Quadrant Classification Accuracy',
      passed: quadrantPassed,
      total: quadrantTotal,
      rate: quadrantPassed / quadrantTotal,
      threshold: 0.95
    },
    {
      name: 'Analytics: Version-Impact Verdict Calibration',
      passed: impactPassed,
      total: analyticsData.impactScenarios.length,
      rate: impactPassed / analyticsData.impactScenarios.length,
      threshold: 1.0
    }
  ];

  const ok = metrics.every((m) => m.rate >= m.threshold);
  return { ok, metrics, failures };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runOfflineEvals();
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('\ninplace-cms — Tier 1 Offline Agent Evals\n' + '='.repeat(68));
    for (const m of result.metrics) {
      const pct = `${(m.rate * 100).toFixed(1)}%`.padStart(6);
      const gate = `${(m.threshold * 100).toFixed(0)}%`.padStart(4);
      const icon = m.rate >= m.threshold ? 'PASS' : 'FAIL';
      console.log(`[${icon}] ${m.name.padEnd(46)} ${String(m.passed).padStart(2)}/${String(m.total).padEnd(2)} (${pct} >= ${gate})`);
    }
    console.log('='.repeat(68));
    if (result.failures.length > 0) {
      console.log('\nFailures:');
      for (const f of result.failures) {
        console.log(`  - [${f.suite}] ${f.id}: ${f.detail}`);
      }
    }
    console.log(`\nOverall: ${result.ok ? 'PASS' : 'FAIL'}\n`);
  }
  if (!result.ok) process.exitCode = 1;
}
