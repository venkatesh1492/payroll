/** Client for the Netlify server (netlify/functions/srv.mts): sign-in and the shared payroll database. */
import { ApiError } from "./errors";

const TOKEN_KEY = "svtvp-payroll-session";
export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } };
export const setToken = (t: string) => { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* */ } };

export class NeedSignIn extends Error {}

export async function srv<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/srv/${path}`, {
      method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
      headers: { "content-type": "application/json", ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(503, "The payroll server couldn't be reached. Check your internet connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "login" && path !== "setup") {
    setToken("");
    window.dispatchEvent(new Event("payroll-signed-out"));
    throw new NeedSignIn(data.error || "Sign in to continue.");
  }
  if (!res.ok) {
    const e: any = new ApiError(res.status, data.error || "The server couldn't complete that. Try again.", data.fields);
    if (data.code) e.code = data.code;
    throw e;
  }
  return data as T;
}

/** Same shape as the artifact database the app was written for: doc(path) and collection(c).where().limit().get(). */
export function serverDb() {
  const ops = (o: any[]) => srv<{ results: any[] }>("db", { body: { ops: o } }).then((r) => r.results);
  const snap = (path: string, r: { exists: boolean; data?: any }) => ({ id: path.split("/").pop()!, exists: r.exists, data: () => r.data });
  const docRef = (path: string) => ({
    id: path.split("/").pop(), path,
    get: async () => snap(path, (await ops([{ op: "get", path }]))[0]),
    set: async (data: any) => { await ops([{ op: "set", path, data }]); },
    update: async (data: any) => {
      try { await ops([{ op: "update", path, data }]); }
      catch (e: any) { if (e?.code === "invalid_argument") throw { code: "invalid_argument" }; throw e; }
    },
    delete: async () => { await ops([{ op: "delete", path }]); },
  });
  const query = (coll: string, where: any[] = [], limit = 5000): any => ({
    where: (f: string, op: string, v: any) => query(coll, [...where, [f, op, v]], limit),
    orderBy: () => query(coll, where, limit),
    limit: (n: number) => query(coll, where, n),
    get: async () => {
      const r = (await ops([{ op: "list", coll, where, limit }]))[0];
      const docs = r.docs.map((d: any) => ({ id: d.id, exists: true, data: () => d.data }));
      return { docs, size: docs.length, empty: !docs.length };
    },
    doc: (id: string) => docRef(coll + "/" + id),
  });
  return { doc: docRef, collection: (c: string) => query(c) };
}
