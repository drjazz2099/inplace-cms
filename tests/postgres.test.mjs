import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, createCmsStore } from '../packages/core/src/index.mjs';
import { createPostgresAdapter, loadPostgresSchema } from '../packages/postgres/src/index.mjs';

function createFakePgPool() {
  const keys = new Map();
  const versions = new Map();
  const statements = [];

  async function exec(text, values = []) {
    const sql = text.replace(/\s+/g, ' ').trim();
    statements.push(sql);

    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO inplace_cms_keys') && sql.includes('DO NOTHING')) {
      const [key] = values;
      if (!keys.has(key)) keys.set(key, 0);
      return { rows: [] };
    }
    if (sql.startsWith('SELECT current_version FROM inplace_cms_keys') && sql.includes('FOR UPDATE')) {
      const [key] = values;
      return { rows: keys.has(key) ? [{ current_version: keys.get(key) }] : [] };
    }
    if (sql.startsWith('INSERT INTO inplace_cms_versions')) {
      const [key, version, type, valueJson, author, note, archived, updatedAt] = values;
      const list = versions.get(key) || [];
      list.push({
        key,
        version,
        type,
        value: JSON.parse(valueJson),
        author,
        note,
        archived: Boolean(archived),
        updated_at: updatedAt
      });
      versions.set(key, list);
      return { rows: [] };
    }
    if (sql.startsWith('UPDATE inplace_cms_keys SET current_version')) {
      const [key, ver] = values;
      keys.set(key, ver);
      return { rows: [] };
    }
    if (sql.startsWith('SELECT key, version, type, value, author, note, archived, updated_at FROM inplace_cms_versions WHERE key = $1 AND version = $2')) {
      const [key, ver] = values;
      const row = (versions.get(key) || []).find((r) => r.version === ver);
      return { rows: row ? [row] : [] };
    }
    if (sql.startsWith('SELECT key, version, type, value, author, note, archived, updated_at FROM inplace_cms_versions WHERE key = $1')) {
      const [key] = values;
      const rows = (versions.get(key) || []).slice().sort((a, b) => a.version - b.version);
      return { rows };
    }
    if (sql.startsWith('SELECT key, version, type, value, author, note, archived, updated_at FROM inplace_cms_versions ORDER BY')) {
      const all = [];
      for (const list of versions.values()) all.push(...list);
      return { rows: all };
    }
    return { rows: [] };
  }

  return {
    statements,
    query: exec,
    async connect() {
      return { query: exec, release() {} };
    }
  };
}

test('postgres adapter performs transactional FOR UPDATE OCC checks', async () => {
  const pool = createFakePgPool();
  const adapter = createPostgresAdapter({ pool });
  const store = createCmsStore({ adapter, now: () => '2026-12-24T10:00:00.000Z' });

  const v1 = await store.save({
    key: 'hero.headline',
    value: 'Initial',
    expectedVersion: 0,
    author: 'alice'
  });
  assert.equal(v1.version, 1);
  assert.ok(pool.statements.some((s) => s.includes('FOR UPDATE')));
  assert.ok(pool.statements.includes('COMMIT'));

  await assert.rejects(
    () =>
      store.save({
        key: 'hero.headline',
        value: 'Stale write',
        expectedVersion: 0,
        author: 'bob'
      }),
    (err) => {
      assert.ok(err instanceof ConflictError);
      assert.equal(err.actualVersion, 1);
      assert.equal(err.current.value, 'Initial');
      return true;
    }
  );
  assert.ok(pool.statements.includes('ROLLBACK'));

  const history = await store.listVersions('hero.headline');
  assert.equal(history.length, 1);
  assert.equal(history[0].value, 'Initial');
});

test('postgres adapter validates table names and loads customised DDL', async () => {
  const pool = createFakePgPool();
  assert.throws(() => createPostgresAdapter({ pool, keysTable: 'bad; DROP TABLE x' }));
  const sql = await loadPostgresSchema({ keysTable: 'cms_keys', versionsTable: 'cms_versions' });
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS cms_keys'));
  assert.ok(sql.includes('REFERENCES cms_keys(key)'));
});

test('postgres adapter supports ensureSchema, readAll, writeKey, Date mapping, and DB error rollbacks', async () => {
  assert.throws(() => createPostgresAdapter({}), /pg-compatible pool/);

  const pool = createFakePgPool();
  const adapter = createPostgresAdapter({ pool });
  await adapter.ensureSchema();
  assert.ok(pool.statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS inplace_cms_keys')));

  const nowDate = new Date('2026-12-30T12:00:00.000Z');
  await adapter.writeKey('hero.subhead', [
    {
      key: 'hero.subhead',
      version: 1,
      type: 'text',
      value: 'Written directly',
      author: 'alice',
      note: 'seed',
      archived: false,
      updatedAt: nowDate
    }
  ]);

  const all = await adapter.readAll();
  assert.equal(all['hero.subhead'].length, 1);
  assert.equal(all['hero.subhead'][0].value, 'Written directly');
  assert.equal(all['hero.subhead'][0].updatedAt, '2026-12-30T12:00:00.000Z');

  // Unexpected DB error during saveAtomic triggers ROLLBACK and releases client
  let released = false;
  let rolledBack = false;
  const failingPool = {
    async query() {
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('ROLLBACK')) {
            rolledBack = true;
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO inplace_cms_versions')) {
            throw new Error('connection reset');
          }
          if (sql.includes('FOR UPDATE')) {
            return { rows: [{ current_version: 0 }] };
          }
          return { rows: [] };
        },
        release() {
          released = true;
        }
      };
    }
  };

  const failingAdapter = createPostgresAdapter({ pool: failingPool });
  await assert.rejects(
    () =>
      failingAdapter.saveAtomic({
        key: 'hero.fail',
        type: 'text',
        value: 'boom',
        expectedVersion: 0,
        author: 'alice',
        note: '',
        archived: false,
        updatedAt: '2026-12-30T12:00:00.000Z'
      }),
    /connection reset/
  );
  assert.equal(rolledBack, true);
  assert.equal(released, true);
});
