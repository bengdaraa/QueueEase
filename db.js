// PostgreSQL access. With DATABASE_URL set it uses that server; without it, it
// uses PGlite (PostgreSQL running inside Node), so nothing needs installing locally.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export async function openDb({ url, dataDir } = {}) {
  if (!url) {
    const lite = new PGlite(dataDir);
    await lite.exec(schema);
    return {
      query: (sql, params) => lite.query(sql, params),
      transaction: (fn) => lite.transaction(fn),
      close: () => lite.close(),
    };
  }

  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', (err) => console.error('Database connection lost:', err.message));
  await pool.query(schema);
  return {
    query: (sql, params) => pool.query(sql, params),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
