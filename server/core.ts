/**
 * Server core for SVTVP Payroll (used by the Netlify and Vercel wrappers): sign-in, users, and the payroll document store (Netlify Database / Postgres).
 * The payroll rules themselves run in the browser; this function stores documents and enforces who may read or write what.
 */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { checkClaim, checkDeclaration, checkFile, checkLeave } from "../src/shared/rules.js";

type Role = "ADMIN" | "HR" | "EMPLOYEE";
type User = { id: string; email: string; name: string; role: Role; employee_id?: string | null };

const SESSION_HOURS = 12;
const MAX_FAILS = 8;
const LOCK_MINUTES = 15;

// Same rules as the Claude-hosted version: HR may read everything except "sec" and write only day-to-day records.
const ADMIN_WRITE = new Set(["cfg", "rev", "prob", "adj", "final", "flines", "sec", "fnf", "filing", "arrears", "exp", "ot", "letter", "taxsub"]);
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
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id text;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check' AND pg_get_constraintdef(oid) NOT LIKE '%EMPLOYEE%') THEN
    ALTER TABLE users DROP CONSTRAINT users_role_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('ADMIN', 'HR', 'EMPLOYEE'));
  END IF;
EXCEPTION WHEN duplicate_object OR undefined_object THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS users_employee_idx ON users (employee_id) WHERE employee_id IS NOT NULL;`;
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
  RETURNING u.id, u.email, u.name, u.role, u.employee_id`, [sha(m[1]), String(SESSION_HOURS)]);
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
function canRead(u: User, path: string) { return u.role === "ADMIN" || (u.role === "HR" && !ADMIN_READ.has(rootOf(path))); }
function canWrite(u: User, path: string) { return u.role === "ADMIN" || (u.role === "HR" && !ADMIN_WRITE.has(rootOf(path))); }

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
  if (u.role !== "ADMIN" && u.role !== "HR") throw new HttpError(403, "Employee logins can only use the employee portal.");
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

    if (route === "verify" && req.method === "GET") {
      const id = String(url.searchParams.get("id") || "");
      if (!/^[A-Za-z0-9]{8,40}$/.test(id)) throw new HttpError(404, "No letter matches this code.");
      const [r, c] = await Promise.all([q("SELECT data FROM docs WHERE path = $1", ["letter/" + id]), q("SELECT data FROM docs WHERE path = 'cfg/settings'")]);
      if (!r.rowCount) throw new HttpError(404, "No letter matches this code.");
      const l = r.rows[0].data;
      return json(200, { status: l.status, title: l.title, ref_no: l.ref_no, name: l.name, letter_date: l.letter_date, issued_at: l.issued_at,
        revoked_at: l.revoked_at || null, company: c.rows[0]?.data?.company?.name || "" });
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
      return json(200, { token: await createSession(row.id), user: { id: row.id, email: row.email, name: row.name, role: row.role, employee_id: row.employee_id || null } });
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

    if (route.startsWith("me/")) {
      if (u.role !== "EMPLOYEE" || !u.employee_id) throw new HttpError(403, "The employee portal is for employee logins.");
      return json(200, await portal(u, route.slice(3), req.method, body, url));
    }

    if (route === "profiles" && req.method === "GET") {
      if (u.role === "EMPLOYEE") throw new HttpError(403, "Not available.");
      const ids = (url.searchParams.get("ids") || "").split(",").filter(Boolean).slice(0, 500);
      const r = ids.length ? await q("SELECT id, name FROM users WHERE id = ANY($1)", [ids]) : { rows: [] as any[] };
      return json(200, { names: Object.fromEntries(r.rows.map((x: any) => [x.id, x.name])) });
    }

    // ---- user management (Admin)
    if (route === "users" && req.method === "GET") {
      requireAdmin(u);
      const r = await q("SELECT id, email, name, role, active, created_at, employee_id, (locked_until > now()) AS locked FROM users ORDER BY created_at");
      return json(200, { users: r.rows });
    }
    if (route === "users" && req.method === "POST") {
      requireAdmin(u);
      const email = cleanEmail(body.email), name = String(body.name || "").trim().slice(0, 120);
      const role: Role = body.role === "ADMIN" ? "ADMIN" : body.role === "EMPLOYEE" ? "EMPLOYEE" : "HR";
      if (!emailOk(email)) throw new HttpError(400, "Enter a valid email.");
      if (!name) throw new HttpError(400, "Enter a name.");
      const pp = passwordProblem(body.password); if (pp) throw new HttpError(400, pp);
      let eid: string | null = null;
      if (role === "EMPLOYEE") {
        eid = String(body.employee_id || "");
        if (!/^[A-Za-z0-9_-]{4,40}$/.test(eid) || !(await q("SELECT 1 FROM docs WHERE path = $1", ["emp/" + eid])).rowCount) throw new HttpError(400, "Choose an existing employee.");
      }
      const id = newId();
      try { await q("INSERT INTO users (id, email, name, role, pw_hash, employee_id) VALUES ($1, $2, $3, $4, $5, $6)", [id, email, name, role, hashPassword(body.password), eid]); }
      catch (e: any) { if (e?.code === "23505") throw new HttpError(409, "That email, or this employee, already has a login."); throw e; }
      return json(200, { id });
    }
    const um = /^users\/([A-Za-z0-9_-]+)$/.exec(route);
    if (um && req.method === "PATCH") {
      requireAdmin(u);
      const id = um[1];
      const r = await q("SELECT id, role, active FROM users WHERE id = $1", [id]);
      if (!r.rowCount) throw new HttpError(404, "No such user.");
      const target = r.rows[0];
      const nextRole: Role = target.role === "EMPLOYEE" ? "EMPLOYEE" : body.role === "ADMIN" || body.role === "HR" ? body.role : target.role;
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


// ---------------------------------------------------------------- employee portal (only the signed-in employee's own records)
const istNow = () => new Date(Date.now() + 330 * 60000);
const istDay = () => istNow().toISOString().slice(0, 10);
const getData = async (path: string) => { const r = await q("SELECT data FROM docs WHERE path = $1", [path]); return r.rowCount ? r.rows[0].data : null; };
const listMine = async (coll: string, eid: string, field = "employee_id") =>
  (await q(`SELECT path, data FROM docs WHERE coll = $1 AND data->>'${field}' = $2 ORDER BY path`, [coll, eid])).rows.map((r: any) => ({ id: r.path.split("/").pop(), ...r.data }));
async function putDoc(path: string, data: any, by: string) {
  await q(`INSERT INTO docs (path, coll, data, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, version = docs.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`,
  [path, collOf(path), JSON.stringify(data), by]);
}
async function portalAudit(u: User, action: string, entity: string, entity_id: string | null, detail: any = {}) {
  try { await putDoc(`audit/${Date.now().toString(36)}-${newId().slice(0, 6)}`, { ts: new Date().toISOString(), user: u.id, action, entity, entity_id, detail: { ...detail, via: "employee portal" } }, u.id); } catch { /* never blocks */ }
}
const fieldErr = (errors: Record<string, string>) => new HttpError(422, "Some fields need attention.", { fields: errors });
const safeId = (s: unknown) => { const v = String(s || ""); if (!/^[A-Za-z0-9_-]{4,40}$/.test(v)) throw new HttpError(404, "Not found."); return v; };

async function portal(u: User, route: string, method: string, body: any, url: URL): Promise<any> {
  const eid = u.employee_id!;
  const emp = await getData(`emp/${eid}`);
  if (!emp) throw new HttpError(404, "Your employee record was not found. Ask the office.");
  const settings = (await getData("cfg/settings")) || {};
  const company = settings.company || {};

  if (route === "home" && method === "GET") {
    const [notices, leaves, claims, docs, letters, sub, att, finals] = await Promise.all([
      q("SELECT path, data FROM docs WHERE coll = 'notice' ORDER BY path").then((r) => r.rows.map((x: any) => ({ id: x.path.split("/").pop(), ...x.data }))),
      listMine("lreq", eid), listMine("exp", eid), listMine("edoc", eid), listMine("letter", eid), getData(`taxsub/${eid}`),
      getData(`att/${istDay().slice(0, 7)}__${eid}`), q("SELECT data FROM docs WHERE coll = 'flines' AND data->>'employee_id' = $1", [eid]),
    ]);
    const lines = finals.rows.map((r: any) => r.data).sort((a: any, b: any) => (a.month < b.month ? 1 : -1));
    const last = lines[0];
    const today = att?.days?.[istDay().slice(8)] || null;
    return {
      me: { name: emp.name, emp_code: emp.emp_code, designation: emp.designation || "", department: emp.department || "", doj: emp.doj, category: emp.category,
        email: u.email, pan_last4: (emp.pan || "").slice(-4), bank_last4: (emp.bank_account || "").slice(-4), uan: emp.uan || "", esi_ip: emp.esi_ip || "",
        tax_regime: emp.tax_regime || "NEW", tax_decl: emp.tax_decl || {} },
      company: { name: company.name || "", address: company.address || "" },
      notices: notices.filter((n: any) => !n.expires_on || n.expires_on >= istDay()).sort((a: any, b: any) => (Number(!!b.pinned) - Number(!!a.pinned)) || (a.published_at < b.published_at ? 1 : -1)).slice(0, 30),
      leave_requests: leaves.sort((a: any, b: any) => (a.applied_at < b.applied_at ? 1 : -1)),
      claims: claims.map(({ submitted_by: _s, ...c }: any) => c).sort((a: any, b: any) => (a.submitted_at < b.submitted_at ? 1 : -1)),
      claim_categories: settings.claims?.categories || ["Travel", "Conveyance", "Food", "Client visit", "Office supplies", "Communication", "Other"],
      documents: docs.filter((d: any) => d.visible_to_employee !== false).map((d: any) => ({ id: d.id, title: d.title, name: d.name, size: d.size, uploaded_at: d.uploaded_at, source: d.source })),
      letters: letters.filter((l: any) => l.visible_to_employee !== false).map((l: any) => ({ id: l.id, title: l.title, ref_no: l.ref_no, letter_date: l.letter_date, status: l.status })),
      tax_submission: sub,
      payslips: lines.map((l: any) => ({ month: l.month, net_pay: l.net_pay, gross_pay: l.gross_pay })),
      leave_balance: last && last.attendance ? { as_of: last.month, balance: last.attendance.leave_balance_after } : null,
      checkin: { enabled: !!settings.checkin?.enabled && !!settings.checkin?.code, today: today ? { in: today.i || null, out: today.o || null, status: today.s || null } : null },
    };
  }
  if (route === "payslip" && method === "GET") {
    const mon = String(url.searchParams.get("month") || "");
    if (!/^\d{4}-\d{2}$/.test(mon)) throw new HttpError(404, "Not found.");
    if (!(await getData(`final/${mon}`))) throw new HttpError(404, "That month's payslip is not available.");
    const line = await getData(`flines/${mon}__${eid}`);
    if (!line) throw new HttpError(404, "That month's payslip is not available.");
    const cats = (await getData("cfg/categories"))?.list || null;
    await portalAudit(u, "export", "payslip", eid, { month: mon });
    return { line, company, categories: cats };
  }
  if (route === "leave" && method === "POST") {
    const c = checkLeave(body);
    if (!c.value) throw fieldErr(c.errors);
    const id = newId();
    await putDoc(`lreq/${id}`, { ...c.value, employee_id: eid, status: "PENDING", applied_at: new Date().toISOString(), applied_by: u.id }, u.id);
    await portalAudit(u, "apply", "leave_request", id, c.value);
    return { ok: true, id };
  }
  const lc = /^leave\/([A-Za-z0-9_-]+)\/cancel$/.exec(route);
  if (lc && method === "POST") {
    const id = safeId(lc[1]);
    const r = await getData(`lreq/${id}`);
    if (!r || r.employee_id !== eid) throw new HttpError(404, "Not found.");
    if (r.status !== "PENDING") throw new HttpError(409, "Only a pending request can be withdrawn here. Ask the office to cancel an approved leave.");
    await putDoc(`lreq/${id}`, { ...r, status: "WITHDRAWN", decided_at: new Date().toISOString() }, u.id);
    await portalAudit(u, "withdraw", "leave_request", id);
    return { ok: true };
  }
  if (route === "claim" && method === "POST") {
    const c = checkClaim(body, settings.claims?.categories || ["Travel", "Conveyance", "Food", "Client visit", "Office supplies", "Communication", "Other"]);
    if (!c.value) throw fieldErr(c.errors);
    let rc: any = null;
    if (body.receipt) { const f = checkFile(body.receipt, Number(settings.claims?.max_receipt_kb) || 1500); if (!f.value) throw fieldErr(f.errors); rc = f.value; }
    const id = newId();
    if (rc) await putDoc(`rcpt/${id}`, rc, u.id);
    await putDoc(`exp/${id}`, { ...c.value, employee_id: eid, status: "PENDING", submitted_at: new Date().toISOString(), submitted_by: u.id, has_receipt: !!rc }, u.id);
    await portalAudit(u, "submit", "claim", id, { amount: c.value.amount });
    return { ok: true, id };
  }
  if (route === "tax" && method === "POST") {
    if (emp.category !== "EMPLOYEE") throw new HttpError(409, "Tax declarations are for salaried employees.");
    const c = checkDeclaration(body);
    if (!c.value) throw fieldErr(c.errors);
    await putDoc(`taxsub/${eid}`, { ...c.value, status: "PENDING", submitted_at: new Date().toISOString() }, u.id);
    await portalAudit(u, "submit", "tax_declaration", eid, c.value);
    return { ok: true };
  }
  if (route === "punch" && method === "POST") {
    const ck = settings.checkin || {};
    const code = String(body.code || "");
    if (!ck.enabled || !ck.code) throw new HttpError(409, "Office check-in is not turned on.");
    if (code.length !== String(ck.code).length || !timingSafeEqual(Buffer.from(code), Buffer.from(String(ck.code))))
      throw new HttpError(403, "This check-in code is not valid. Scan the QR poster in the office.");
    const now = istNow(), day = now.toISOString().slice(0, 10), hm = now.toISOString().slice(11, 16), mon = day.slice(0, 7);
    if (await getData(`final/${mon}`)) throw new HttpError(409, "This month's payroll is already finalised; ask the office to record your attendance.");
    if (emp.doj > day || (emp.dol && emp.dol < day)) throw new HttpError(409, "You are not in service today.");
    const path = `att/${mon}__${eid}`;
    const cur = (await getData(path)) || { month: mon, emp_id: eid, days: {} };
    const dd = day.slice(8);
    const rec = cur.days[dd] || {};
    let kind: "IN" | "OUT";
    if (!rec.i) { rec.i = hm; kind = "IN"; }
    else {
      const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      if (mins(hm) - mins(rec.o || rec.i) < 2) throw new HttpError(409, `Already recorded at ${rec.o || rec.i}.`);
      rec.o = hm; kind = "OUT";
    }
    rec.src = rec.src && rec.src !== "CHECKIN" ? rec.src : "CHECKIN";
    rec.n = rec.n || "";
    cur.days[dd] = rec;
    await putDoc(path, cur, u.id);
    await portalAudit(u, "check_" + kind.toLowerCase(), "attendance", eid, { day, time: hm });
    return { ok: true, kind, time: hm, day, in: rec.i, out: rec.o || null };
  }
  if (route === "document" && method === "GET") {
    const id = safeId(url.searchParams.get("id"));
    const d = await getData(`edoc/${id}`);
    if (!d || d.employee_id !== eid || d.visible_to_employee === false) throw new HttpError(404, "Not found.");
    const data = await getData(`edocdata/${id}`);
    if (!data) throw new HttpError(404, "Not found.");
    return { name: d.name, type: d.type, b64: data.b64 };
  }
  if (route === "document" && method === "POST") {
    const f = checkFile(body.file, 2048);
    if (!f.value) throw fieldErr(f.errors);
    const n = (await q("SELECT count(*)::int AS n FROM docs WHERE coll = 'edoc' AND data->>'employee_id' = $1 AND data->>'source' = 'EMPLOYEE'", [eid])).rows[0].n;
    if (n >= 30) throw new HttpError(409, "You have uploaded 30 documents. Ask the office to remove old ones.");
    const id = newId();
    await putDoc(`edocdata/${id}`, { b64: f.value.b64 }, u.id);
    await putDoc(`edoc/${id}`, { employee_id: eid, title: String(body.title || f.value.name).slice(0, 120), name: f.value.name, type: f.value.type, size: f.value.size,
      visible_to_employee: true, uploaded_at: new Date().toISOString(), uploaded_by: u.id, uploaded_by_name: emp.name, source: "EMPLOYEE" }, u.id);
    await portalAudit(u, "upload", "document", id, { name: f.value.name });
    return { ok: true };
  }
  if (route === "letter" && method === "GET") {
    const id = safeId(url.searchParams.get("id"));
    const l = await getData(`letter/${id}`);
    if (!l || l.employee_id !== eid || l.visible_to_employee === false) throw new HttpError(404, "Not found.");
    return { letter: l, company, id };
  }
  throw new HttpError(404, "Not found.");
}
