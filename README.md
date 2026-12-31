# inplace-cms

[![CI](https://github.com/drjazz2099/inplace-cms/actions/workflows/ci.yml/badge.svg)](https://github.com/drjazz2099/inplace-cms/actions/workflows/ci.yml)

Zero-dependency inline editing primitives, optimistic concurrency control (OCC) versioning (`ETag` / `If-Match` + `expectedVersion`), soft-delete archive/restore, locale fallback, safe Markdown preview, a two-stage editorial content critic, an analytics hotspot & version-impact agent, a framework-agnostic HTTP handler, React components, a PostgreSQL adapter, and an MCP stdio server for existing web apps.

![inplace-cms architecture preview](docs/preview.svg)

Instead of moving your site into a separate headless CMS dashboard, `inplace-cms` puts lightweight edit surfaces directly onto the pages you already render. Every write checks `expectedVersion`, appends an immutable version entry, and exposes the exact same content keys to AI agents over MCP without letting anyone silently overwrite anyone else.

## Why It Is Shaped This Way

- **Inline first:** Edit copy, links, and images in place rather than juggling disconnected form panels.
- **OCC by default:** Two humans (or a human and an AI agent) cannot silently clobber each other. Stale saves return HTTP `409 Conflict` (`VERSION_CONFLICT`) with the latest record so the caller can rebase or keep latest.
- **History never disappears:** Rollbacks append a new monotonic version instead of deleting past edits, and line-level diffs work out of the box.
- **MCP native:** The zero-dependency stdio server shares the exact same store and OCC rules as the browser editor.
- **Fail-closed writes:** The HTTP handler allows reads and rejects writes until you supply your own `authorize(req, action, key)` check.

## Architecture

```text
Browser (<EditableText / Link / Image>) ──┐
                                          ├── HTTP Handler (409 OCC) ──┐
MCP Client (Claude / Cursor / Agents) ────┼── MCP Stdio Server ────────┼── CmsStore (Memory / Atomic JSON / Custom Adapter)
```

## Quick Start

Requires Node.js `>= 20`. No `npm install` needed to run tests, the demo, or the MCP server.

```bash
npm test
npm run demo
# Open http://localhost:4040
```

In the demo:
1. Click the headline, subhead, CTA, or note to edit inline.
2. Click **Simulate concurrent edit** to advance `hero.headline` as a background MCP agent while your editor is open, then press **Save** to trigger a live HTTP `409` conflict banner with one-click rebase.
3. Inspect diffs and roll back any key in the **Version history** card.

## Packages

### 1. Core store (`inplace-cms/core`)

```js
import { createCmsStore, createJsonFileAdapter } from 'inplace-cms/core';

const store = createCmsStore({
  adapter: createJsonFileAdapter('./content.json')
});

const v1 = await store.save({
  key: 'hero.headline',
  type: 'text',
  value: 'Hello world',
  expectedVersion: 0,
  author: 'editor'
});
```

Built-in adapters: `createMemoryAdapter()` and `createJsonFileAdapter(filePath)` (atomic temp-file write + rename). Swap in Postgres, SQLite, or S3 by implementing `{ readAll, readKey, writeKey }`.

### 2. HTTP handler (`inplace-cms/http`)

Works directly with `node:http` or Express (`app.use('/api/cms', handler)` with `basePath: ''`).

Routes:
- `GET /content` (supports `?includeArchived=true`)
- `GET /content/:key` (emits `ETag: "v<n>"`; supports `?locale=de&fallbackLocale=en`)
- `PUT /content/:key` (accepts `If-Match: "v<n>"` -> `412` on mismatch, or body `expectedVersion` -> `409` on conflict)
- `GET /content/:key/versions`
- `GET /content/:key/diff?from=1&to=2`
- `POST /content/:key/rollback`
- `POST /content/:key/archive` (soft-delete, appends archived version)
- `POST /content/:key/restore` (restores archived key)
- `POST /content/:key/critique` (editorial humanness/clarity/impact critique; fail-closed editor auth)
- `GET /analytics/hotspots?days=14` (high/low traffic & bounce quadrants mapped to CMS keys; fail-closed editor auth)
- `GET /analytics/impact/:key?path=/&windowDays=7` (before/after bounce & traffic delta around a version edit)

```js
import { createCmsHandler } from 'inplace-cms/http';

const handler = createCmsHandler({
  store,
  basePath: '/api/cms',
  authorize: (req, action, key) => {
    if (action === 'read') return true;
    return req.session?.user ? { allowed: true, author: req.session.user.email } : false;
  }
});
```

### 3. React primitives (`inplace-cms/react`)

Minimal peer-dependency React 18/19 components:
- `createHttpContentClient({ basePath, headers })`
- `<ContentProvider client editMode onConflict>`
- `useContent(key, fallback)`
- `<EditableText contentKey fallback as multiline />`
- `<EditableLink contentKey fallback />`
- `<EditableImage contentKey fallback onUpload />`
- `<VersionHistoryPanel contentKey />`
- `<ContentCritiquePanel contentKey draftValue onApplySuggestion />`
- `<AnalyticsHotspotsPanel days onSelectKey />`

### 4. MCP stdio server (`inplace-cms/mcp`)

```bash
npx inplace-cms-mcp --file ./content.json --author docs-agent
# or directly:
node packages/mcp/src/cli.mjs --file ./content.json --author docs-agent
```

Exposed tools:
- `cms_list_keys`
- `cms_get_content`
- `cms_update_content` (enforces `expectedVersion`)
- `cms_list_versions`
- `cms_diff_versions`
- `cms_rollback`
- `cms_archive_content`
- `cms_restore_content`
- `cms_critique_content`
- `cms_analytics_hotspots` *(when an `analytics` agent is passed to `createCmsMcpServer`)*
- `cms_version_impact` *(when an `analytics` agent is passed to `createCmsMcpServer`)*

### 5. PostgreSQL adapter (`inplace-cms/postgres`)

Zero runtime dependency: pass your own `pg` `Pool` (`{ query, connect }`). Saves execute inside a single transaction with `SELECT ... FOR UPDATE` on the key row for true multi-instance OCC safety.

```js
import pg from 'pg';
import { createCmsStore } from 'inplace-cms/core';
import { createPostgresAdapter } from 'inplace-cms/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = createPostgresAdapter({ pool });
await adapter.ensureSchema();

const store = createCmsStore({ adapter });
```

### 6. Editorial content critic (`inplace-cms/critic`)

Two-stage quality gate with zero runtime dependencies:
- **Stage 1 (`lintContent`):** Instant 0-token deterministic checks for AI-slop clichés, generic CTAs, filler/hedge density, passive voice, punctuation tells, and mobile length budgets.
- **Stage 2 (`createContentCritic({ complete })`):** Optional pluggable LLM callback (`(prompt, ctx) => Promise<string>`) returning blended Humanness / Clarity / Impact scores plus a non-mutating `proposal` pinned to `expectedVersion`.

```js
import { createContentCritic } from 'inplace-cms/critic';

const critic = createContentCritic({
  brandVoice: 'Direct, concrete, local, zero corporate fluff.',
  complete: async (prompt) => myLlmClient.complete(prompt) // optional
});

const report = await critic.critiqueDraft({
  key: 'hero.cta',
  type: 'link',
  value: { label: 'Explore Now', href: '/events' },
  expectedVersion: 2
});
```

### 7. Editorial analytics agent (`inplace-cms/analytics`)

Provider-agnostic traffic & bounce hotspot detector with built-in zero-dependency adapters for **PostHog** (HogQL Query API), **Plausible**, and **Mock** fixtures. Computes deterministic quadrants (`fix-first`, `surging`, `hidden-gem`, `performing`, `stale`) in code, maps paths onto editable CMS keys, and measures before/after version impact around any edit timestamp.

```js
import { createAnalyticsAgent, createPostHogAdapter } from 'inplace-cms/analytics';

const analytics = createAnalyticsAgent({
  store,
  adapter: createPostHogAdapter({
    host: 'https://us.posthog.com',
    projectId: process.env.POSTHOG_PROJECT_ID,
    apiKey: process.env.POSTHOG_API_KEY
  }),
  keyMap: {
    '/': ['hero.headline', 'hero.subhead', 'hero.cta'],
    '/events': ['events.headline']
  }
});

const hotspots = await analytics.analyzeHotspots({ days: 14 });
const impact = await analytics.measureVersionImpact({ key: 'hero.headline', windowDays: 7 });
```

## Testing & Agent Evals

Every package and agent is covered by zero-dependency tests and a two-tier eval suite:

```bash
npm test              # 31 unit & integration tests (core, http, mcp, postgres, react client, critic, analytics, demo)
npm run test:coverage # Node built-in coverage report
npm run eval          # Tier 1 offline agent evals (slop recall, false-positive traps, pairwise ranking, hotspot & impact calibration)
npm run eval:llm:dry  # Tier 2 LLM eval harness check (deterministic stub, runs in CI)
GEMINI_API_KEY=... npm run eval:llm # Tier 2 live LLM evals (Gemini / OpenAI / Anthropic via native fetch)
```

## Security Defaults

- Content keys are validated against a strict pattern and reject traversal (`..`) and prototype-pollution segments (`__proto__`, `constructor`, `prototype`).
- Link and image URLs only allow `http:`, `https:`, relative `/`, and `#` (rejecting `javascript:`, `data:`, and protocol-relative `//`).
- HTTP writes fail closed unless you provide `authorize`.
- HTTP request bodies are capped at `256 KB` by default (`maxBodyBytes`, returning HTTP `413`).

## Roadmap

- `v0.1`: Core store, OCC, diffs, rollback, atomic JSON adapter, transactional Postgres adapter, HTTP handler, React primitives, MCP stdio server, CI, and live demo.
- `v0.2`: `ETag` / `If-Match` conditional headers (`412`), soft-delete `archive` / `restore` across all adapters + MCP, locale fallback (`key@locale`), `renderSafeMarkdown()`, and architecture preview SVG.
- `v0.3` (current): Editorial Content Critic (`inplace-cms/critic`), Editorial Analytics Hotspot Agent (`inplace-cms/analytics`), HTTP/MCP/React/Demo wiring, hardened test suite, and two-tier agent eval harness (`evals/`).
- `v0.4`: Optional draft/publish workflow and MCP Apps preview UI (`page-preview` and `media-picker`).

## Licence

MIT, Jazz Kang.
