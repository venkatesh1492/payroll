/**
 * Server core for SVTVP Payroll (used by the Netlify and Vercel wrappers): sign-in, users, and the payroll document store (Netlify Database / Postgres).
 * The payroll rules themselves run in the browser; this function stores documents and enforces who may read or write what.
 */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";

type Role = "ADMIN" | "HR";
type User = { id: string; email: string; name: string; role: Role };

const SESSION_HOURS = 12;
const MAX_FAILS = 8;
const LOCK_MINUTES = 15;

// Same rules as the Claude-hosted version: HR may read everything except "sec" and write only day-to-day records.
const ADMIN_WRITE = new Set(["cfg", "rev", "prob", "adj", "final", "flines", "sec", "fnf", "filing", "arrears"]);
const ADMIN_READ = new Set(["sec"]);

type Res = { rows: any[]; rowCount: number | null };
type Client = { query(text: string, params?: any[]): Promise<Res>; release(): void };
type PoolLike = { query(text: string, params?: any[]): Promise<Res>; connect(): Promise<Client>; end(): Promise<void> };
export type { PoolLike };

/** Creates the tables if they don't exist (Vercel has no migration step). Same schema as netlify/database/migrations. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS docs (path text PRIMARY KEY, coll text NOT NULL, data jsonb NOT NULL, version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);
CREATE INDEX IF NOT EXISTS docs_coll_idx ON docs (coll);
CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL,
  role text NOT NULL CHECK (role IN ('ADMIN', 'HR')), pw_hash text NOT NULL, active boolean NOT NULL DEFAULT true,
  failed integer NOT NULL DEFAULT 0, locked_until timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);`;
let poolFactory: () => PoolLike = () => { throw new Error("No database configured"); };
/** The host (Netlify or Vercel) supplies the connection pool. */
export function setPool(f: () => PoolLike) { poolFactory = f; }
const pool = () => poolFactory();
const q = (text: string, params: any[] = []) => pool().query(text, params);

class HttpError extends Error { constructor(public status: number, message: string, public extra: any = {}) { super(message); } }
const json = (status: number, body: any) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

// ---------------------------------------------------------------- passwords and sessions
function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${h.toString("base64")}`;
}
function checkPassword(pw: string, stored: string) {
  const [kind, s, h] = stored.split("$");
  if (kind !== "scrypt") return false;
  const want = Buffer.from(h, "base64");
  const got = scryptSync(pw, Buffer.from(s, "base64"), want.length, { N: 16384, r: 8, p: 1 });
  return got.length === want.length && timingSafeEqual(got, want);
}
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const newId = () => randomBytes(9).toString("base64url");

function passwordProblem(pw: unknown) {
  if (typeof pw !== "string" || pw.length < 10) return "Use a password of at least 10 characters.";
  if (pw.length > 200) return "That password is too long.";
  return null;
}
const cleanEmail = (e: unknown) => String(e || "").trim().toLowerCase();
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;

async function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await q("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 || ' hours')::interval)", [sha(token), userId, String(SESSION_HOURS)]);
  await q("DELETE FROM sessions WHERE expires_at < now()");
  return token;
}

async function currentUser(req: Request): Promise<User> {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m) throw new HttpError(401, "Sign in to continue.");
  const r = await q(
    `UPDATE sessions s SET expires_at = now() + ($2 || ' hours')::interval
       FROM users u
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id AND u.active
  RETURNING u.id, u.email, u.name, u.role`, [sha(m[1]), String(SESSION_HOURS)]);
  if (!r.rowCount) throw new HttpError(401, "Your session has ended. Sign in again.");
  return r.rows[0];
}
const requireAdmin = (u: User) => { if (u.role !== "ADMIN") throw new HttpError(403, "Only an Admin can do this."); };

// ---------------------------------------------------------------- documents
const collOf = (path: string) => path.split("/").slice(0, -1).join("/");
const rootOf = (path: string) => path.split("/")[0];
function checkPath(path: unknown): string {
  if (typeof path !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/.test(path) || path.length > 300) throw new HttpError(400, "Bad document path.");
  return path;
}
function canRead(u: User, path: string) { return u.role === "ADMIN" || !ADMIN_READ.has(rootOf(path)); }
function canWrite(u: User, path: string) { return u.role === "ADMIN" || !ADMIN_WRITE.has(rootOf(path)); }

function merge(a: any, b: any): any {
  const o = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const isObj = v && typeof v === "object" && !Array.isArray(v);
    if (isObj && (v as any).__delete__) delete o[k];
    else if (isObj && o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) o[k] = merge(o[k], v);
    else o[k] = v;
  }
  return o;
}
const OPS: Record<string, (a: any, b: any) => boolean> = {
  "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b,
  ">=": (a, b) => a >= b, in: (a, b) => Array.isArray(b) && b.includes(a), "array-contains": (a, b) => Array.isArray(a) && a.includes(b),
};

async function runOps(u: User, ops: any[]) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 500) throw new HttpError(400, "Send 1 to 500 operations.");
  const reads = ops.every((o) => o?.op === "get" || o?.op === "list");
  if (reads) {
    const out = [];
    for (const o of ops) {
      if (o.op === "get") {
        const path = checkPath(o.path);
        if (!canRead(u, path)) { out.push({ exists: false }); continue; }
        const r = await q("SELECT data FROM docs WHERE path = $1", [path]);
        out.push(r.rowCount ? { exists: true, data: r.rows[0].data } : { exists: false });
      } else {
        const coll = String(o.coll || "");
        if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(coll)) throw new HttpError(400, "Bad collection.");
        if (!canRead(u, coll + "/x")) { out.push({ docs: [] }); continue; }
        const r = await q("SELECT path, data FROM docs WHERE coll = $1 ORDER BY path", [coll]);
        const where: any[] = Array.isArray(o.where) ? o.where : [];
        for (const w of where) if (!Array.isArray(w) || !OPS[w[1]]) throw new HttpError(400, "Bad filter.");
        const docs = r.rows.filter((row: any) => where.every(([f, op, v]) => OPS[op](row.data?.[f], v)))
          .slice(0, Math.min(Number(o.limit) || 5000, 5000))
          .map((row: any) => ({ id: row.path.split("/").pop(), data: row.data }));
        out.push({ docs });
      }
    }
    return out;
  }
  // Writes: all or nothing.
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    for (const o of ops) {
      const path = checkPath(o?.path);
      if (!canWrite(u, path)) throw new HttpError(403, "Only an Admin can change this record.");
      if (o.op === "set") {
        if (!o.data || typeof o.data !== "object" || Array.isArray(o.data)) throw new HttpError(400, "Bad document.");
        await client.query(
          `INSERT INTO docs (path, coll, data, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, version = docs.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`,
          [path, collOf(path), JSON.stringify(o.data), u.id]);
      } else if (o.op === "update") {
        const r = await client.query("SELECT data FROM docs WHERE path = $1 FOR UPDATE", [path]);
        if (!r.rowCount) throw new HttpError(404, "That record no longer exists.", { code: "invalid_argument" });
        await client.query("UPDATE docs SET data = $2, version = version + 1, updated_at = now(), updated_by = $3 WHERE path = $1",
          [path, JSON.stringify(merge(r.rows[0].data, o.data || {})), u.id]);
      } else if (o.op === "delete") {
        await client.query("DELETE FROM docs WHERE path = $1", [path]);
      } else throw new HttpError(400, "Unknown operation.");
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { client.release(); }
  return ops.map(() => ({ ok: true }));
}

// ---------------------------------------------------------------- handler
export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // /srv/<route>; on Vercel a rewrite may deliver it as /api/srv?route=<route>
  const route = url.pathname.startsWith("/srv/") ? url.pathname.slice(5) : (url.searchParams.get("route") || "");
  try {
    const body = req.method === "POST" || req.method === "PATCH" ? await req.json().catch(() => ({})) : {};

    if (route === "state" && req.method === "GET") {
      const r = await q("SELECT count(*)::int AS n FROM users");
      return json(200, { needs_setup: r.rows[0].n === 0, setup_enabled: !!process.env.PAYROLL_SETUP_CODE });
    }

    if (route === "setup" && req.method === "POST") {
      const code = process.env.PAYROLL_SETUP_CODE;
      if (!code) throw new HttpError(503, "Set PAYROLL_SETUP_CODE in Netlify (Project configuration → Environment variables), then redeploy.");
      const given = String(body.code || "");
      if (given.length !== code.length || !timingSafeEqual(Buffer.from(given), Buffer.from(code))) throw new HttpError(403, "That setup code is wrong.");
      const email = cleanEmail(body.email), name = String(body.name || "").trim().slice(0, 120);
      if (!emailOk(email)) throw new HttpError(400, "Enter a valid email.");
      if (!name) throw new HttpError(400, "Enter your name.");
      const pp = passwordProblem(body.password); if (pp) throw new HttpError(400, pp);
      const id = newId();
      const r = await q(`INSERT INTO users (id, email, name, role, pw_hash)
                         SELECT $1, $2, $3, 'ADMIN', $4 WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id`, [id, email, name, hashPassword(body.password)]);
      if (!r.rowCount) throw new HttpError(409, "The admin account has already been created. Sign in instead.");
      return json(200, { token: await createSession(id), user: { id, email, name, role: "ADMIN" } });
    }

    if (route === "login" && req.method === "POST") {
      const email = cleanEmail(body.email);
      const r = await q("SELECT * FROM users WHERE email = $1", [email]);
      const row = r.rows[0];
      const fail = new HttpError(401, "Email or password is wrong.");
      if (!row || !row.active) { checkPassword(String(body.password || "x"), hashPassword("dummy-password")); throw fail; }
      if (row.locked_until && new Date(row.locked_until) > new Date()) throw new HttpError(429, `Too many wrong attempts. Try again after ${LOCK_MINUTES} minutes.`);
      if (!checkPassword(String(body.password || ""), row.pw_hash)) {
        await q(`UPDATE users SET
                  locked_until = CASE WHEN failed + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END,
                  failed = CASE WHEN failed + 1 >= $2 THEN 0 ELSE failed + 1 END WHERE id = $1`, [row.id, MAX_FAILS, String(LOCK_MINUTES)]);
        throw fail;
      }
      await q("UPDATE users SET failed = 0, locked_until = NULL WHERE id = $1", [row.id]);
      return json(200, { token: await createSession(row.id), user: { id: row.id, email: row.email, name: row.name, role: row.role } });
    }

    const u = await currentUser(req);

    if (route === "me" && req.method === "GET") return json(200, { user: u });

    if (route === "logout" && req.method === "POST") {
      const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
      if (m) await q("DELETE FROM sessions WHERE token_hash = $1", [sha(m[1])]);
      return json(200, { ok: true });
    }

    if (route === "password" && req.method === "POST") {
      const r = await q("SELECT pw_hash FROM users WHERE id = $1", [u.id]);
      if (!checkPassword(String(body.current || ""), r.rows[0].pw_hash)) throw new HttpError(400, "Your current password is wrong.");
      const pp = passwordProblem(body.password); if (pp) throw new HttpError(400, pp);
      await q("UPDATE users SET pw_hash = $2 WHERE id = $1", [u.id, hashPassword(body.password)]);
      return json(200, { ok: true });
    }

    if (route === "db" && req.method === "POST") return json(200, { results: await runOps(u, body.ops) });

    if (route === "profiles" && req.method === "GET") {
      const ids = (url.searchParams.get("ids") || "").split(",").filter(Boolean).slice(0, 500);
      const r = ids.length ? await q("SELECT id, name FROM users WHERE id = ANY($1)", [ids]) : { rows: [] as any[] };
      return json(200, { names: Object.fromEntries(r.rows.map((x: any) => [x.id, x.name])) });
    }

    // ---- user management (Admin)
    if (route === "users" && req.method === "GET") {
      requireAdmin(u);
      const r = await q("SELECT id, email, name, role, active, created_at, (locked_until > now()) AS locked FROM users ORDER BY created_at");
      return json(200, { users: r.rows });
    }
    if (route === "users" && req.method === "POST") {
      requireAdmin(u);
      const email = cleanEmail(body.email), name = String(body.name || "").trim().slice(0, 120);
      const role: Role = body.role === "ADMIN" ? "ADMIN" : "HR";
      if (!emailOk(email)) throw new HttpError(400, "Enter a valid email.");
      if (!name) throw new HttpError(400, "Enter a name.");
      const pp = passwordProblem(body.password); if (pp) throw new HttpError(400, pp);
      const id = newId();
      try { await q("INSERT INTO users (id, email, name, role, pw_hash) VALUES ($1, $2, $3, $4, $5)", [id, email, name, role, hashPassword(body.password)]); }
      catch (e: any) { if (e?.code === "23505") throw new HttpError(409, "Someone with that email already has access."); throw e; }
      return json(200, { id });
    }
    const um = /^users\/([A-Za-z0-9_-]+)$/.exec(route);
    if (um && req.method === "PATCH") {
      requireAdmin(u);
      const id = um[1];
      const r = await q("SELECT id, role, active FROM users WHERE id = $1", [id]);
      if (!r.rowCount) throw new HttpError(404, "No such user.");
      const target = r.rows[0];
      const nextRole: Role = body.role === "ADMIN" || body.role === "HR" ? body.role : target.role;
      const nextActive: boolean = typeof body.active === "boolean" ? body.active : target.active;
      if (target.role === "ADMIN" && (nextRole !== "ADMIN" || !nextActive)) {
        const a = await q("SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN' AND active AND id <> $1", [id]);
        if (a.rows[0].n === 0) throw new HttpError(409, "Keep at least one active Admin.");
      }
      if (body.password !== undefined) {
        const pp = passwordProblem(body.password); if (pp) throw new HttpError(400, pp);
        await q("UPDATE users SET pw_hash = $2, failed = 0, locked_until = NULL WHERE id = $1", [id, hashPassword(body.password)]);
        await q("DELETE FROM sessions WHERE user_id = $1", [id]);
      }
      await q("UPDATE users SET role = $2, active = $3 WHERE id = $1", [id, nextRole, nextActive]);
      if (!nextActive) await q("DELETE FROM sessions WHERE user_id = $1", [id]);
      return json(200, { ok: true });
    }

    // ---- restore a backup file (Admin): replaces every payroll document, keeps users
    if (route === "restore" && req.method === "POST") {
      requireAdmin(u);
      const data = body?.data;
      if (body?.app !== "SVTVP Payroll" || !data || typeof data !== "object") throw new HttpError(400, "This file is not an SVTVP Payroll backup.");
      const entries = Object.entries(data);
      if (entries.length > 200000) throw new HttpError(400, "That backup is too large.");
      for (const [p] of entries) checkPath(p);
      const client = await pool().connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM docs");
        for (let i = 0; i < entries.length; i += 200) {
          const chunk = entries.slice(i, i + 200);
          const vals: any[] = []; const rows: string[] = [];
          chunk.forEach(([p, d], j) => { rows.push(`($${j * 4 + 1}, $${j * 4 + 2}, $${j * 4 + 3}, $${j * 4 + 4})`); vals.push(p, collOf(p), JSON.stringify(d), u.id); });
          await client.query(`INSERT INTO docs (path, coll, data, updated_by) VALUES ${rows.join(",")}`, vals);
        }
        await client.query("COMMIT");
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
      finally { client.release(); }
      return json(200, { restored: entries.length });
    }
    if (route === "export" && req.method === "GET") {
      requireAdmin(u);
      const r = await q("SELECT path, data FROM docs ORDER BY path");
      return json(200, { app: "SVTVP Payroll", format: 1, exported_at: new Date().toISOString(), data: Object.fromEntries(r.rows.map((x: any) => [x.path, x.data])) });
    }

    throw new HttpError(404, "Not found.");
  } catch (e: any) {
    if (e instanceof HttpError) return json(e.status, { error: e.message, ...e.extra });
    console.error(e);
    return json(500, { error: "The server couldn't complete that. Try again." });
  }
}

