import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConflictError } from '../../core/src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_FILE = path.join(__dirname, 'schema.sql');
const IDENT_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/i;

function safeTable(name) {
  if (typeof name !== 'string' || !IDENT_PATTERN.test(name)) {
    throw new Error(`Invalid SQL table identifier: "${String(name)}".`);
  }
  return name;
}

function mapRow(row) {
  return {
    key: row.key,
    type: row.type,
    value: row.value,
    version: Number(row.version),
    author: row.author,
    note: row.note || '',
    archived: Boolean(row.archived),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
  };
}

/**
 * Loads the default DDL SQL for creating the inplace-cms tables.
 */
export async function loadPostgresSchema({
  keysTable = 'inplace_cms_keys',
  versionsTable = 'inplace_cms_versions'
} = {}) {
  const safeKeys = safeTable(keysTable);
  const safeVersions = safeTable(versionsTable);
  const raw = await fs.readFile(SCHEMA_FILE, 'utf8');
  return raw
    .replaceAll('inplace_cms_keys', safeKeys)
    .replaceAll('inplace_cms_versions', safeVersions);
}

/**
 * Zero-dependency PostgreSQL adapter accepting any node-postgres-compatible pool ({ connect, query }).
 * Uses a single transaction with SELECT ... FOR UPDATE for multi-instance OCC safety.
 */
export function createPostgresAdapter({
  pool,
  keysTable = 'inplace_cms_keys',
  versionsTable = 'inplace_cms_versions'
} = {}) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
    throw new Error('createPostgresAdapter requires a pg-compatible pool with query() and connect().');
  }

  const keysTbl = safeTable(keysTable);
  const versionsTbl = safeTable(versionsTable);

  return {
    async ensureSchema() {
      const ddl = await loadPostgresSchema({ keysTable: keysTbl, versionsTable: versionsTbl });
      await pool.query(ddl);
    },

    async readAll() {
      const result = await pool.query(
        `SELECT key, version, type, value, author, note, archived, updated_at
         FROM ${versionsTbl}
         ORDER BY key ASC, version ASC`
      );
      const out = {};
      for (const row of result.rows) {
        const mapped = mapRow(row);
        if (!Object.prototype.hasOwnProperty.call(out, mapped.key)) {
          out[mapped.key] = [];
        }
        out[mapped.key].push(mapped);
      }
      return out;
    },

    async readKey(key) {
      const result = await pool.query(
        `SELECT key, version, type, value, author, note, archived, updated_at
         FROM ${versionsTbl}
         WHERE key = $1
         ORDER BY version ASC`,
        [key]
      );
      return result.rows.map(mapRow);
    },

    async writeKey(key, versions) {
      // Fallback path when called directly; createCmsStore prefers saveAtomic().
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const latest = versions.length ? versions[versions.length - 1] : null;
        await client.query(
          `INSERT INTO ${keysTbl} (key, current_version, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO UPDATE SET current_version = EXCLUDED.current_version, updated_at = NOW()`,
          [key, latest ? latest.version : 0]
        );
        for (const entry of versions) {
          await client.query(
            `INSERT INTO ${versionsTbl} (key, version, type, value, author, note, archived, updated_at)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
             ON CONFLICT (key, version) DO NOTHING`,
            [
              key,
              entry.version,
              entry.type,
              JSON.stringify(entry.value),
              entry.author,
              entry.note || '',
              Boolean(entry.archived),
              entry.updatedAt
            ]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async saveAtomic({ key, type, value, expectedVersion, author, note, archived = false, updatedAt }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Ensure a lockable row exists so concurrent first writes serialise on the primary key.
        await client.query(
          `INSERT INTO ${keysTbl} (key, current_version, updated_at)
           VALUES ($1, 0, $2)
           ON CONFLICT (key) DO NOTHING`,
          [key, updatedAt]
        );

        const lockRes = await client.query(
          `SELECT current_version FROM ${keysTbl} WHERE key = $1 FOR UPDATE`,
          [key]
        );
        const actualVersion = Number(lockRes.rows[0]?.current_version ?? 0);

        if (expectedVersion !== actualVersion) {
          let current = null;
          if (actualVersion > 0) {
            const curRes = await client.query(
              `SELECT key, version, type, value, author, note, archived, updated_at
               FROM ${versionsTbl}
               WHERE key = $1 AND version = $2`,
              [key, actualVersion]
            );
            current = curRes.rows[0] ? mapRow(curRes.rows[0]) : null;
          }
          await client.query('ROLLBACK');
          throw new ConflictError({ key, expectedVersion, actualVersion, current });
        }

        const nextVersion = actualVersion + 1;
        await client.query(
          `INSERT INTO ${versionsTbl} (key, version, type, value, author, note, archived, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
          [key, nextVersion, type, JSON.stringify(value), author, note, Boolean(archived), updatedAt]
        );
        await client.query(
          `UPDATE ${keysTbl} SET current_version = $2, updated_at = $3 WHERE key = $1`,
          [key, nextVersion, updatedAt]
        );

        await client.query('COMMIT');
        return { key, type, value, version: nextVersion, author, note, archived: Boolean(archived), updatedAt };
      } catch (err) {
        if (!(err instanceof ConflictError)) {
          await client.query('ROLLBACK').catch(() => {});
        }
        throw err;
      } finally {
        client.release();
      }
    }
  };
}
