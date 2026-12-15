/** Vercel wrapper: one shared Postgres pool per instance; tables created on first use. */
import pg from "pg";
import { handle, setPool, SCHEMA_SQL, type PoolLike } from "../server/core.js";

let pool: pg.Pool | null = null;
let ready: Promise<unknown> | null = null;

function getPool(): pg.Pool {
  if (!pool) {
    const cs = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.PAYROLL_TEST_DB_URL;
    if (!cs) throw new Error("DATABASE_URL is not set: connect a Postgres database to this Vercel project.");
    const local = /localhost|127\.0\.0\.1|host=\//.test(cs);
    pool = new pg.Pool({ connectionString: cs, max: 3, idleTimeoutMillis: 10_000, ssl: local ? undefined : { rejectUnauthorized: true } });
  }
  return pool;
}

export default {
  async fetch(req: Request) {
    try {
      const p = getPool();
      if (!ready) ready = p.query(SCHEMA_SQL).catch((e) => { ready = null; throw e; });
      await ready;
      setPool(() => p as unknown as PoolLike);
    } catch (e: any) {
      console.error(e);
      return new Response(JSON.stringify({ error: "The payroll database isn't connected yet." }), { status: 503, headers: { "content-type": "application/json" } });
    }
    return handle(req);
  },
};
