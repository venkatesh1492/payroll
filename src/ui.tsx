import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, User } from "./api";

type Ask = (message: string, opts?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
type Ctx = { user: User | null; setUser: (u: User | null) => void; toast: (msg: string, err?: boolean) => void; isAdmin: boolean; ask: Ask };
const AppCtx = createContext<Ctx>({ user: null, setUser: () => {}, toast: () => {}, isAdmin: false, ask: async () => false });
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children, user, setUser }: { children: ReactNode; user: User | null; setUser: (u: User | null) => void }) {
  const [t, setT] = useState<{ msg: string; err: boolean } | null>(null);
  const toast = useCallback((msg: string, err = false) => setT({ msg, err }), []);
  const [q, setQ] = useState<{ message: string; confirmLabel: string; danger: boolean; resolve: (v: boolean) => void } | null>(null);
  const ask: Ask = useCallback((message, opts = {}) => new Promise<boolean>((resolve) =>
    setQ({ message, confirmLabel: opts.confirmLabel || "Confirm", danger: !!opts.danger, resolve })), []);
  const answer = (v: boolean) => { q?.resolve(v); setQ(null); };
  useEffect(() => {
    if (!t) return;
    const id = setTimeout(() => setT(null), t.err ? 7000 : 3500);
    return () => clearTimeout(id);
  }, [t]);
  return (
    <AppCtx.Provider value={{ user, setUser, toast, isAdmin: user?.role === "ADMIN", ask }}>
      {children}
      {q && (
        <Modal title="Please confirm" onClose={() => answer(false)}>
          <p style={{ marginTop: 8 }}>{q.message}</p>
          <div className="actions">
            <button onClick={() => answer(false)}>Cancel</button>
            <button className={q.danger ? "danger" : "primary"} autoFocus onClick={() => answer(true)}>{q.confirmLabel}</button>
          </div>
        </Modal>
      )}
      {t && <div className={"toast" + (t.err ? " err" : "")} role="status" onClick={() => setT(null)}>{t.msg}</div>}
    </AppCtx.Provider>
  );
}

export function errText(e: unknown) {
  if (e instanceof ApiError) return e.message;
  return "Something went wrong. Check your connection and try again.";
}

export function Modal({ title, sub, children, onClose, wide }: { title: string; sub?: ReactNode; children: ReactNode; onClose?: () => void; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && onClose) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div className={"dialog" + (wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {sub && <p className="muted" style={{ marginTop: 0 }}>{sub}</p>}
        {children}
      </div>
    </div>
  );
}

export function Field({ label, error, children, hint }: { label: string; error?: string; children: ReactNode; hint?: string }) {
  return (
    <label className={"f" + (error ? " bad" : "")}>
      <span>{label}</span>
      {children}
      {error ? <em>{error}</em> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function useLoad<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    fn().then((d) => { setData(d); setError(null); }).catch((e) => setError(errText(e))).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, setData, error, loading, reload };
}

export const CATEGORY_LABEL: Record<string, string> = { EMPLOYEE: "Employee", PROFESSIONAL: "Professional", PARTNER: "Partner", ARTICLE: "CA / CMA Article" };
