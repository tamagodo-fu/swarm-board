import pg from "pg";
import type { Db, Param, Sql } from "./sql.ts";

function renumber(q: string): string {
  let i = 0;
  return q.replace(/\?/g, () => "$" + String(++i));
}

function wrap(c: pg.Pool | pg.PoolClient): Sql {
  return {
    async all(q, p: Param[] = []) {
      return (await c.query(renumber(q), p)).rows;
    },
    async get(q, p: Param[] = []) {
      return (await c.query(renumber(q), p)).rows[0];
    },
    async run(q, p: Param[] = []) {
      return (await c.query(renumber(q), p)).rowCount ?? 0;
    },
  };
}

export async function openPostgresDb(connectionString: string, schema?: string): Promise<Db> {
  if (schema !== undefined && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  if (schema) {
    const boot = new pg.Client({ connectionString });
    await boot.connect();
    try {
      await boot.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    } finally {
      await boot.end();
    }
  }
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  });
  return {
    backend: "postgres",
    ...wrap(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(wrap(client));
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(script) {
      await pool.query(script);
    },
    async close() {
      await pool.end();
    },
  };
}
