/** Netlify wrapper: Netlify Database pool per request, closed afterwards. */
import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { handle, setPool, type PoolLike } from "../../server/core";

export default async (req: Request) => {
  let conn: ReturnType<typeof getDatabase> | null = null;
  setPool(() => {
    if (!conn) conn = getDatabase(process.env.PAYROLL_TEST_DB_URL ? { connectionString: process.env.PAYROLL_TEST_DB_URL } : undefined);
    return conn.pool as unknown as PoolLike;
  });
  try { return await handle(req); }
  finally { if (conn) await ((conn as any).pool as PoolLike).end().catch(() => {}); }
};

export const config: Config = { path: "/srv/*" };
