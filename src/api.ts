import { ApiError } from "./errors";
export { ApiError };

export type User = { id: string; username: string; full_name: string; role: "ADMIN" | "HR" | "EMPLOYEE"; active: boolean; view_only?: boolean };

let serviceP: Promise<typeof import("./service/api")> | null = null;
const service = () => (serviceP ||= import("./service/api"));

/** Same call shape as the old REST client; requests are served in the browser against the app database. */
export async function api<T = any>(path: string, opts: { method?: string; body?: any; form?: FormData } = {}): Promise<T> {
  const s = await service();
  try {
    return (await s.handle(path, opts)) as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    console.error(e);
    throw new ApiError(500, (e as any)?.message ? `Unexpected problem: ${(e as any).message}` : "Unexpected problem.");
  }
}
export const download = (path: string) => api(path);

const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export const rs = (v: any) => (v === null || v === undefined || v === "" ? "–" : nf.format(Number(v)));
export const n2 = (v: any) => (v === null || v === undefined || v === "" ? "–" : nf2.format(Number(v)));
export const dmy = (iso?: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("-") : "–");
export const monthLabel = (iso: string) =>
  new Date(iso.slice(0, 7) + "-01T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" });
export const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
