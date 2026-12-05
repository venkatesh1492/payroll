/** localStorage database used when the app runs outside Claude (a standalone site such as Netlify, or testing).
 *  Everything stays in this browser on this computer. */
export const LOCAL_KEY = "svtvp-payroll-db";
export function exportLocal(): string {
  return JSON.stringify({ app: "SVTVP Payroll", format: 1, exported_at: new Date().toISOString(), data: JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}") }, null, 1);
}
export function importLocal(text: string): number {
  const o = JSON.parse(text);
  if (!o || o.app !== "SVTVP Payroll" || typeof o.data !== "object") throw new Error("This file is not an SVTVP Payroll backup.");
  localStorage.setItem(LOCAL_KEY, JSON.stringify(o.data));
  return Object.keys(o.data).length;
}
export function mockDb() {
  const KEY = LOCAL_KEY;
  let store: Record<string, any> = {};
  try { store = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { /* */ }
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* */ } };
  const snap = (path: string) => {
    const v = store[path];
    return { id: path.split("/").pop()!, exists: v !== undefined, data: () => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))) };
  };
  const merge = (a: any, b: any): any => {
    const o = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (v && typeof v === "object" && !Array.isArray(v) && (v as any).__delete__) delete o[k];
      else if (v && typeof v === "object" && !Array.isArray(v) && o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) o[k] = merge(o[k], v);
      else o[k] = v;
    }
    return o;
  };
  const docRef = (path: string) => ({
    id: path.split("/").pop(), path,
    get: async () => snap(path),
    set: async (d: any) => { store[path] = JSON.parse(JSON.stringify(d)); persist(); },
    update: async (d: any) => { if (store[path] === undefined) throw { code: "invalid_argument" }; store[path] = merge(store[path], d); persist(); },
    delete: async () => { delete store[path]; persist(); },
  });
  const ops: Record<string, (a: any, b: any) => boolean> = {
    "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b,
    ">=": (a, b) => a >= b, in: (a, b) => b.includes(a), "array-contains": (a, b) => Array.isArray(a) && a.includes(b),
  };
  const query = (coll: string, filters: any[] = [], lim = 1000): any => ({
    where: (f: string, op: string, v: any) => query(coll, [...filters, [f, op, v]], lim),
    orderBy: () => query(coll, filters, lim),
    limit: (n: number) => query(coll, filters, n),
    get: async () => {
      const depth = coll.split("/").length + 1;
      const docs = Object.keys(store).filter((p) => p.startsWith(coll + "/") && p.split("/").length === depth).sort()
        .filter((p) => filters.every(([f, op, v]) => ops[op](store[p][f], v))).slice(0, lim).map(snap);
      return { docs, size: docs.length, empty: !docs.length };
    },
    doc: (id: string) => docRef(coll + "/" + id),
  });
  return { doc: docRef, collection: (c: string) => query(c) };
}
