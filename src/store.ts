/**
 * Thin wrapper over the artifact database (`claude.use("db")`), with an in-memory
 * stand-in used only when the page runs outside Claude (local testing).
 */
import { ApiError } from "./errors";
import { NeedSignIn, serverDb, srv, getToken } from "./serverdb";

/** "server" when built for Netlify with the shared database (VITE_BACKEND=server). */
export const SERVER_MODE = (import.meta as any).env?.VITE_BACKEND === "server";

type Snap = { id: string; exists: boolean; data(): any };
type DB = any;

let db: DB | null = null;
let userCap: any = null;
export type Identity = { id: string; name: string; role: "ADMIN" | "HR" | "VIEW" | "EMPLOYEE"; mock: boolean; server?: boolean; email?: string };
let identity: Identity | null = null;
let downloadsCap: any = null;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

export async function connect(): Promise<Identity> {
  const c = (window as any).claude;
  if (!c?.use && SERVER_MODE) {
    if (!getToken()) throw new NeedSignIn("Sign in to continue.");
    const r = await srv<{ user: { id: string; name: string; role: "ADMIN" | "HR" | "EMPLOYEE"; email: string } }>("me");
    db = serverDb();
    identity = { id: r.user.id, name: r.user.name, role: r.user.role, mock: false, server: true, email: r.user.email };
    return identity;
  }
  if (!c?.use) {
    const { mockDb } = await import("./mockdb");
    db = mockDb();
    let role = "ADMIN";
    try { role = localStorage.getItem("mockRole") || "ADMIN"; } catch { /* */ }
    identity = { id: role === "ADMIN" ? "u-admin" : "u-hr", name: role === "ADMIN" ? "Admin" : "HR", role: role as any, mock: true };
    return identity;
  }
  db = await withTimeout(c.use("db"), 12000);
  userCap = await withTimeout(c.use("user"), 12000);
  downloadsCap = await withTimeout(c.use("downloads"), 12000).catch(() => null);
  if (!db) throw new ApiError(503, "The payroll database isn't available in this view. Open the app in Claude while signed in.");
  let id = "unknown", name = "", role: Identity["role"] = "HR";
  if (userCap) {
    id = (await userCap.id()) || "unknown";
    try { const me = await userCap.me(); name = me?.name || ""; } catch { /* */ }
    const owner = await userCap.isOwner().catch(() => false);
    const edit = await userCap.canEdit().catch(() => false);
    const write = await userCap.can("data.write").catch(() => null);
    role = owner || edit ? "ADMIN" : write === false ? "VIEW" : "HR";
  }
  identity = { id, name: name || (role === "ADMIN" ? "Admin" : "HR"), role, mock: false };
  return identity;
}

export const me = () => identity!;
export const isAdmin = () => identity?.role === "ADMIN";
export function requireAdmin() { if (!isAdmin()) throw new ApiError(403, identity?.server ? "Only an Admin can do this." : "Only an Admin (the owner or an Editor of this app) can do this."); }
export function requireWrite() { if (identity?.role === "VIEW") throw new ApiError(403, "Your access is view-only. Ask the owner to make you a Contributor."); }

function mapErr(e: any): never {
  if (e instanceof ApiError || e instanceof NeedSignIn) throw e;
  const code = e?.code;
  if (code === "invalid_argument") throw new ApiError(403, "This change was refused by the app's access rules. Admin-only actions need the owner or an Editor.");
  if (code === "quota_exceeded") throw new ApiError(507, "The payroll database is full. Export and archive old months, then delete them.");
  if (code === "resource_exhausted") throw new ApiError(429, "Too many changes at once. Wait a few seconds and try again.");
  if (code === "revoked") throw new ApiError(401, "Your access to this app was changed. Reload the page.");
  throw new ApiError(503, "The payroll database couldn't be reached. Check your connection and try again.");
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e: any) {
    if (e?.code === "unavailable") { await new Promise((r) => setTimeout(r, 400 + Math.random() * 600)); try { return await fn(); } catch (e2) { mapErr(e2); } }
    mapErr(e);
  }
}

export async function getDoc<T = any>(path: string): Promise<T | null> {
  const s: Snap = await retry(() => db.doc(path).get());
  return s.exists ? (structuredClone(s.data()) as T) : null;
}
export async function setDoc(path: string, data: any) { await retry(() => db.doc(path).set(JSON.parse(JSON.stringify(data)))); }
export async function updateDoc(path: string, data: any) { await retry(() => db.doc(path).update(JSON.parse(JSON.stringify(data)))); }
export async function delDoc(path: string) { await retry(() => db.doc(path).delete()); }
export async function list<T = any>(coll: string, where: [string, string, any][] = []): Promise<(T & { _id: string })[]> {
  const run = async () => {
    const out: any[] = [];
    // Unfiltered collections are read whole; filtered queries use the store's where().
    let q = db.collection(coll);
    for (const [f, op, v] of where) q = q.where(f, op, v);
    const snap = await q.limit(1000).get();
    for (const d of snap.docs) out.push({ ...structuredClone(d.data()), _id: d.id });
    return out;
  };
  return retry(run);
}
export function newId() {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);
}

export async function saveFile(filename: string, data: Blob | ArrayBuffer | string) {
  if (identity?.mock || identity?.server || !downloadsCap) {
    if (!identity?.mock && !identity?.server && !downloadsCap) throw new ApiError(503, "Downloads aren't available in this view. Open the app in Claude in a browser.");
    const blob = data instanceof Blob ? data : new Blob([data]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    (window as any).__lastDownload = { filename, blob };
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return;
  }
  try {
    await downloadsCap.save({ filename, data });
  } catch (e: any) {
    if (e?.code === "declined") return;
    if (e?.code === "host_unavailable") throw new ApiError(503, "This app can't save files here. Open it in Claude in a browser or on a computer.");
    if (e?.code === "rate_limited") throw new ApiError(429, "A download is already waiting for your confirmation.");
    throw new ApiError(503, "The file couldn't be saved. Try again.");
  }
}

/** Names for user ids (audit log). Never stored; resolved at display time. */
export async function profiles(ids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (identity?.server) {
    try { const r = await srv<{ names: Record<string, string> }>(`profiles?ids=${encodeURIComponent(ids.join(","))}`); ids.forEach((i) => { out[i] = r.names[i] || "Someone"; }); } catch { /* */ }
    return out;
  }
  if (identity?.mock) { ids.forEach((i) => { out[i] = i === "u-admin" ? "Admin" : i === "u-hr" ? "HR" : i; }); return out; }
  if (!userCap || !ids.length) return out;
  try {
    const ps = await userCap.profiles(ids);
    for (const i of ids) out[i] = ps?.[i]?.name || "Someone";
  } catch { /* names unavailable */ }
  return out;
}

/** True when the app runs outside Claude and keeps its data in this browser. */
export function isStandalone() { return !!identity?.mock; }
export const isServer = () => !!identity?.server;
