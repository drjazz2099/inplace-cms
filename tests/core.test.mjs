import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ConflictError,
  ValidationError,
  createCmsStore,
  createJsonFileAdapter,
  createMemoryAdapter,
  diffValues,
  isSafeUrl,
  renderSafeMarkdown,
  validateKey
} from '../packages/core/src/index.mjs';

test('saves monotonic versions and blocks stale OCC writes', async () => {
  const store = createCmsStore({ adapter: createMemoryAdapter(), now: () => '2026-12-24T00:00:00.000Z' });

  const v1 = await store.save({
    key: 'hero.headline',
    type: 'text',
    value: 'Hello',
    expectedVersion: 0,
    author: 'alice'
  });
  assert.equal(v1.version, 1);

  const v2 = await store.save({
    key: 'hero.headline',
    type: 'text',
    value: 'Hello world',
    expectedVersion: 1,
    author: 'bob'
  });
  assert.equal(v2.version, 2);

  await assert.rejects(
    () =>
      store.save({
        key: 'hero.headline',
        type: 'text',
        value: 'Stale overwrite',
        expectedVersion: 1,
        author: 'alice'
      }),
    (err) => {
      assert.ok(err instanceof ConflictError);
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.equal(err.expectedVersion, 1);
      assert.equal(err.actualVersion, 2);
      assert.equal(err.current.value, 'Hello world');
      return true;
    }
  );
});

test('rollback appends a new version without erasing history', async () => {
  const store = createCmsStore();
  await store.save({ key: 'page.intro', value: 'First draft', expectedVersion: 0, author: 'alice' });
  await store.save({ key: 'page.intro', value: 'Second draft', expectedVersion: 1, author: 'bob' });

  const rolled = await store.rollback({
    key: 'page.intro',
    targetVersion: 1,
    expectedVersion: 2,
    author: 'alice'
  });
  assert.equal(rolled.version, 3);
  assert.equal(rolled.value, 'First draft');
  assert.equal(rolled.note, 'Rollback to v1');

  const versions = await store.listVersions('page.intro');
  assert.deepEqual(
    versions.map((v) => v.version),
    [3, 2, 1]
  );

  const diff = await store.diff('page.intro', 1, 2);
  assert.ok(diff.hunks.some((h) => h.type === 'remove' && h.line === 'First draft'));
  assert.ok(diff.hunks.some((h) => h.type === 'add' && h.line === 'Second draft'));
});

test('validates keys and blocks unsafe URLs', async () => {
  assert.equal(validateKey('hero.headline'), 'hero.headline');
  assert.throws(() => validateKey('../secret'), ValidationError);
  assert.throws(() => validateKey('__proto__.pollute'), ValidationError);

  assert.equal(isSafeUrl('https://example.com/page'), true);
  assert.equal(isSafeUrl('/relative/path'), true);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('//evil.example'), false);

  const store = createCmsStore();
  await assert.rejects(
    () =>
      store.save({
        key: 'hero.cta',
        type: 'link',
        value: { label: 'Bad', href: 'javascript:alert(1)' },
        expectedVersion: 0
      }),
    ValidationError
  );
});

test('json file adapter persists atomically across store instances', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inplace-cms-'));
  const file = path.join(dir, 'content.json');

  try {
    const first = createCmsStore({ adapter: createJsonFileAdapter(file) });
    await first.save({ key: 'site.title', value: 'Editorial', expectedVersion: 0, author: 'jazz' });

    const second = createCmsStore({ adapter: createJsonFileAdapter(file) });
    const record = await second.get('site.title');
    assert.equal(record.value, 'Editorial');
    assert.equal(record.version, 1);

    const hunks = diffValues('line one\nline two', 'line one\nline three');
    assert.equal(hunks.filter((h) => h.type === 'equal').length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('supports archive, restore, includeArchived, and locale fallback', async () => {
  const store = createCmsStore();
  await store.save({ key: 'hero.title@en', value: 'Hello', expectedVersion: 0, author: 'alice' });
  await store.save({ key: 'hero.title@de', value: 'Hallo', expectedVersion: 0, author: 'alice' });

  const de = await store.resolveLocale({ key: 'hero.title', locale: 'de', fallbackLocale: 'en' });
  assert.equal(de.value, 'Hallo');

  const frFallback = await store.resolveLocale({ key: 'hero.title', locale: 'fr', fallbackLocale: 'en' });
  assert.equal(frFallback.value, 'Hello');

  const archived = await store.archive({ key: 'hero.title@de', expectedVersion: 1, author: 'bob' });
  assert.equal(archived.version, 2);
  assert.equal(archived.archived, true);

  const activeList = await store.list();
  assert.equal('hero.title@de' in activeList, false);
  const fullList = await store.list({ includeArchived: true });
  assert.equal('hero.title@de' in fullList, true);

  const deAfterArchive = await store.resolveLocale({ key: 'hero.title', locale: 'de', fallbackLocale: 'en' });
  assert.equal(deAfterArchive.value, 'Hello');

  const restored = await store.restore({ key: 'hero.title@de', expectedVersion: 2, author: 'bob' });
  assert.equal(restored.version, 3);
  assert.equal(restored.archived, false);
});

test('renderSafeMarkdown escapes raw HTML and blocks unsafe links', () => {
  const html = renderSafeMarkdown(
    '# Heading\n\n<script>alert(1)</script> [ok](https://example.com) [bad](javascript:alert(1))\n\n- **one**\n- *two* with `code`'
  );
  assert.ok(html.includes('<h1>Heading</h1>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<a href="https://example.com">ok</a>'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('<li><strong>one</strong></li>'));
  assert.ok(html.includes('<code>code</code>'));
});
