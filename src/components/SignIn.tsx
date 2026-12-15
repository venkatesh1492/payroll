import { FormEvent, useEffect, useState } from "react";
import { setToken, srv } from "../serverdb";

/** Sign-in for the Netlify version. The first visit creates the Admin account with the setup code. */
export default function SignIn({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<{ needs_setup: boolean; setup_enabled: boolean } | null>(null);
  const [f, setF] = useState({ email: "", password: "", name: "", code: "", confirm: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { srv("state").then(setState).catch((e) => setErr(e.message)); }, []);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr("");
    if (state?.needs_setup && f.password !== f.confirm) { setErr("The two passwords don't match."); return; }
    setBusy(true);
    try {
      const r = await srv<{ token: string }>(state?.needs_setup ? "setup" : "login", { body: state?.needs_setup
        ? { code: f.code, name: f.name, email: f.email, password: f.password } : { email: f.email, password: f.password } });
      setToken(r.token); onDone();
    } catch (x: any) { setErr(x.message); setBusy(false); }
  };

  const setup = state?.needs_setup;
  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <div className="signin-brand"><b>Payroll</b><span>S V T V P &amp; Associates LLP</span></div>
        {!state && !err && <p className="muted">Connecting…</p>}
        {state && (
          <>
            <h1>{setup ? "Create the Admin account" : "Sign in"}</h1>
            {setup && !state.setup_enabled && <div className="note warn">Add a <b>PAYROLL_SETUP_CODE</b> environment variable in the hosting settings, redeploy, then come back here.</div>}
            {setup && <p className="muted small" style={{ marginTop: 0 }}>This is the first sign-in. Enter the setup code you saved in the hosting settings (PAYROLL_SETUP_CODE), then choose your login. You can add HR users afterwards from Settings.</p>}
            {setup && <label className="f"><span>Setup code</span><input type="password" value={f.code} onChange={set("code")} autoComplete="off" required /></label>}
            {setup && <label className="f"><span>Your name</span><input value={f.name} onChange={set("name")} autoComplete="name" required /></label>}
            <label className="f"><span>Email</span><input type="email" value={f.email} onChange={set("email")} autoComplete="username" required /></label>
            <label className="f"><span>Password</span><input type="password" value={f.password} onChange={set("password")} autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 10 : 1} />
              {setup && <small>At least 10 characters.</small>}</label>
            {setup && <label className="f"><span>Confirm password</span><input type="password" value={f.confirm} onChange={set("confirm")} autoComplete="new-password" required /></label>}
          </>
        )}
        {err && <div className="note err">{err}</div>}
        {state && <button className="primary" disabled={busy || (setup && !state.setup_enabled)} type="submit">{busy ? "Please wait…" : setup ? "Create account and sign in" : "Sign in"}</button>}
      </form>
    </div>
  );
}
