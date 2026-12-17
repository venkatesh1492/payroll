import { FormEvent, useEffect, useState } from "react";
import { dmy, monthLabel, rs } from "../api";
import { setToken, srv } from "../serverdb";
import { errText, Field, Modal, useApp, useLoad } from "../ui";
import { DEFAULT_CATEGORIES } from "../service/defaults";

/** Employee portal: an employee login sees only their own records (the server enforces this). */
export async function readFile(f: File): Promise<{ name: string; type: string; b64: string }> {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { name: f.name, type: f.type, b64: btoa(s) };
}
function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function b64Blob(b64: string, type: string) {
  const bin = atob(b64); const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type });
}

const TABS = ["Home", "Payslips", "Leave", "Expenses", "Tax", "Documents", "Account"] as const;
type Tab = (typeof TABS)[number];
const STATUS_TAG: Record<string, string> = { APPROVED: "ok", ACCEPTED: "ok", ISSUED: "ok", REJECTED: "err", REVOKED: "err", PENDING: "", WITHDRAWN: "", CANCELLED: "" };
const word = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

export default function Portal() {
  const { user, toast } = useApp();
  const home = useLoad<any>(() => srv("me/home"));
  const [tab, setTab] = useState<Tab>("Home");
  const [punch, setPunch] = useState<string>("");
  useEffect(() => {
    const code = sessionStorage.getItem("payroll-checkin");
    if (!code) return;
    sessionStorage.removeItem("payroll-checkin");
    srv<any>("me/punch", { body: { code } }).then((r) => { setPunch(`${r.kind === "IN" ? "Checked in" : "Checked out"} at ${r.time} on ${dmy(r.day)}.`); home.reload(); })
      .catch((e) => setPunch("Check-in not recorded: " + errText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const d = home.data;
  return (
    <div className="portal">
      <header className="portal-head">
        <div><b>{d?.company?.name || "Payroll"}</b><span>Employee portal</span></div>
        <div className="who-inline">{user?.full_name}
          <button className="linkish" onClick={async () => { try { await srv("logout", { body: {} }); } catch { /* */ } setToken(""); location.reload(); }}>Sign out</button></div>
      </header>
      <nav className="tabs portal-tabs" aria-label="Portal">{TABS.map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}</nav>
      <main className="portal-main">
        {punch && <div className={"note " + (punch.startsWith("Check-in not") ? "err" : "ok")}>{punch}</div>}
        {home.error && <div className="note err">{home.error}</div>}
        {!d && !home.error && <p className="muted">Loading…</p>}
        {d && tab === "Home" && <HomeTab d={d} />}
        {d && tab === "Payslips" && <Payslips d={d} />}
        {d && tab === "Leave" && <LeaveTab d={d} reload={home.reload} />}
        {d && tab === "Expenses" && <Expenses d={d} reload={home.reload} />}
        {d && tab === "Tax" && <TaxTab d={d} reload={home.reload} />}
        {d && tab === "Documents" && <Docs d={d} reload={home.reload} />}
        {d && tab === "Account" && <Account d={d} toast={toast} />}
      </main>
    </div>
  );
}

function HomeTab({ d }: { d: any }) {
  const t = d.checkin.today;
  return (
    <>
      <h1>Hello, {d.me.name.split(" ")[0]}</h1>
      <div className="portal-cards">
        <div className="panel"><h3>Today</h3>
          {t ? <p>{t.status ? word(t.status.replace("_", " ")) : `In ${t.in || "–"} · Out ${t.out || "–"}`}</p> : <p className="muted">No attendance recorded yet today.</p>}
          {d.checkin.enabled && <p className="small muted">To check in or out, scan the QR poster in the office with your phone.</p>}
        </div>
        <div className="panel"><h3>Leave balance</h3>
          {d.leave_balance ? <p><b>{Number(d.leave_balance.balance).toFixed(1)}</b> day(s) at the end of {monthLabel(d.leave_balance.as_of + "-01")}</p> : <p className="muted">Shown after your first finalised payroll month.</p>}
        </div>
        <div className="panel"><h3>Latest payslip</h3>
          {d.payslips[0] ? <p>{monthLabel(d.payslips[0].month + "-01")}: net Rs {rs(d.payslips[0].net_pay)}</p> : <p className="muted">None yet.</p>}
        </div>
      </div>
      <h2>Noticeboard</h2>
      {!d.notices.length && <p className="muted">No notices.</p>}
      {d.notices.map((n: any) => (
        <article key={n.id} className="panel notice">
          <h3>{n.pinned ? "Pinned: " : ""}{n.title}</h3>
          <p className="small muted">{dmy(n.published_at)}{n.by_name ? ` · ${n.by_name}` : ""}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>{n.body}</p>
        </article>
      ))}
    </>
  );
}

function Payslips({ d }: { d: any }) {
  const { toast } = useApp();
  const get = async (month: string) => {
    try {
      const r = await srv<any>(`me/payslip?month=${month}`);
      const X = await import("../service/exports");
      const cats: Record<string, any> = Object.fromEntries(DEFAULT_CATEGORIES.map((c) => [c.category, { ...c, ...((r.categories || []).find((x: any) => x.category === c.category) || {}) }]));
      const row = { employee_id: r.line.employee_id, emp_code: r.line.emp_code, name: r.line.name, category: r.line.category, line: r.line };
      saveBlob(`Payslip_${month}_${r.line.emp_code}.pdf`, await X.pdfPayslips(month, [row], r.company, false, cats, {}));
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <>
      <h1>Payslips</h1>
      {!d.payslips.length && <p className="muted">Payslips appear here once a month's payroll is finalised.</p>}
      <div className="tablewrap"><table><thead><tr><th>Month</th><th className="num">Gross</th><th className="num">Net pay</th><th></th></tr></thead>
        <tbody>{d.payslips.map((p: any) => <tr key={p.month}><td>{monthLabel(p.month + "-01")}</td><td className="num">{rs(p.gross_pay)}</td><td className="num"><b>{rs(p.net_pay)}</b></td>
          <td><button onClick={() => get(p.month)}>Download PDF</button></td></tr>)}</tbody></table></div>
    </>
  );
}

function LeaveTab({ d, reload }: { d: any; reload: () => void }) {
  const { toast, ask } = useApp();
  const [f, setF] = useState({ from: "", to: "", half_day: false, reason: "" });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErrs({});
    try { await srv("me/leave", { body: f }); setF({ from: "", to: "", half_day: false, reason: "" }); toast("Leave request sent"); reload(); }
    catch (x: any) { if (x?.fields) setErrs(x.fields); else toast(errText(x), true); }
  };
  return (
    <>
      <h1>Leave</h1>
      <form className="panel" onSubmit={submit}>
        <h3>Apply for leave</h3>
        <div className="grid">
          <Field label="From" error={errs.from}><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          {!f.half_day && <Field label="To" error={errs.to}><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>}
          <Field label="Half day"><label className="check"><input type="checkbox" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked })} /> Half day only</label></Field>
        </div>
        <Field label="Reason" error={errs.reason}><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <p className="small muted">Weekly offs and holidays are not counted. Leave beyond your balance is unpaid.</p>
        <div className="actions"><button className="primary" type="submit">Send request</button></div>
      </form>
      <h2>Your requests</h2>
      <div className="tablewrap"><table><thead><tr><th>Dates</th><th>Reason</th><th>Status</th><th></th></tr></thead>
        <tbody>{d.leave_requests.map((r: any) => <tr key={r.id}><td>{dmy(r.from)}{r.to !== r.from ? ` to ${dmy(r.to)}` : ""}{r.half_day ? " (half day)" : ""}</td><td>{r.reason}</td>
          <td><span className={`tag ${STATUS_TAG[r.status]}`}>{word(r.status)}</span>{r.decision_note ? <div className="small muted">{r.decision_note}</div> : null}</td>
          <td>{r.status === "PENDING" && <button className="ghost" onClick={async () => { if (!(await ask("Withdraw this leave request?"))) return; try { await srv(`me/leave/${r.id}/cancel`, { body: {} }); reload(); } catch (e) { toast(errText(e), true); } }}>Withdraw</button>}</td></tr>)}
          {!d.leave_requests.length && <tr><td colSpan={4} className="muted">No requests yet.</td></tr>}</tbody></table></div>
    </>
  );
}

function Expenses({ d, reload }: { d: any; reload: () => void }) {
  const { toast } = useApp();
  const [f, setF] = useState({ date: "", amount: "", category: "", description: "" });
  const [file, setFile] = useState<File | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErrs({}); setBusy(true);
    try {
      await srv("me/claim", { body: { ...f, receipt: file ? await readFile(file) : null } });
      setF({ date: "", amount: "", category: "", description: "" }); setFile(null); toast("Claim submitted"); reload();
    } catch (x: any) { if (x?.fields) setErrs(x.fields); else toast(errText(x), true); }
    setBusy(false);
  };
  return (
    <>
      <h1>Expense claims</h1>
      <form className="panel" onSubmit={submit}>
        <h3>New claim</h3>
        <div className="grid">
          <Field label="Date of expense" error={errs.date}><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Amount (Rs)" error={errs.amount}><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Category" error={errs.category}><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">Choose…</option>{d.claim_categories.map((c: string) => <option key={c}>{c}</option>)}</select></Field>
        </div>
        <Field label="What was it for?" error={errs.description}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Receipt (PDF or photo)" error={errs.file}><input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} /></Field>
        <p className="small muted">Approved claims are paid with your next salary. They are not part of your salary and are not taxed.</p>
        <div className="actions"><button className="primary" type="submit" disabled={busy}>{busy ? "Sending…" : "Submit claim"}</button></div>
      </form>
      <h2>Your claims</h2>
      <div className="tablewrap"><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th className="num">Claimed</th><th className="num">Approved</th><th>Status</th></tr></thead>
        <tbody>{d.claims.map((c: any) => <tr key={c.id}><td>{dmy(c.date)}</td><td>{c.category}</td><td>{c.description}</td><td className="num">{rs(c.amount)}</td>
          <td className="num">{c.status === "APPROVED" ? rs(c.approved_amount) : "–"}</td>
          <td><span className={`tag ${STATUS_TAG[c.status]}`}>{word(c.status)}</span>{c.status === "APPROVED" && c.pay_month ? <div className="small muted">With {monthLabel(c.pay_month + "-01")} salary</div> : null}
            {c.decision_note ? <div className="small muted">{c.decision_note}</div> : null}</td></tr>)}
          {!d.claims.length && <tr><td colSpan={6} className="muted">No claims yet.</td></tr>}</tbody></table></div>
    </>
  );
}

function TaxTab({ d, reload }: { d: any; reload: () => void }) {
  const { toast } = useApp();
  const src = d.tax_submission || { regime: d.me.tax_regime, decl: d.me.tax_decl };
  const [regime, setRegime] = useState(src.regime || "NEW");
  const [decl, setDecl] = useState<any>({ metro: true, ...src.decl });
  const [errs, setErrs] = useState<Record<string, string>>({});
  if (d.me.category !== "EMPLOYEE") return <><h1>Tax</h1><p className="muted">Tax declarations are for salaried employees. TDS on your fees or stipend is shown on your statements.</p></>;
  const F = (k: string, label: string, hint?: string) => <Field label={label} error={errs[k]} hint={hint}><input inputMode="decimal" value={decl[k] ?? ""} onChange={(e) => setDecl({ ...decl, [k]: e.target.value })} /></Field>;
  return (
    <>
      <h1>Tax declaration</h1>
      {d.tax_submission && <div className={`note ${d.tax_submission.status === "ACCEPTED" ? "ok" : ""}`}>Submitted on {dmy(d.tax_submission.submitted_at)}: {d.tax_submission.status === "ACCEPTED" ? "accepted by the office and used for your TDS." : "waiting for the office to check it."}</div>}
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault(); setErrs({});
        try { await srv("me/tax", { body: { regime, decl } }); toast("Declaration submitted"); reload(); }
        catch (x: any) { if (x?.fields) setErrs(x.fields); else toast(errText(x), true); }
      }}>
        <div className="grid">
          <Field label="Tax regime for TDS"><select value={regime} onChange={(e) => setRegime(e.target.value)}><option value="NEW">New regime (default)</option><option value="OLD">Old regime</option></select></Field>
          <Field label="Do you live in a metro city?" hint="Chennai counts as metro for HRA"><select value={decl.metro ? "Y" : "N"} onChange={(e) => setDecl({ ...decl, metro: e.target.value === "Y" })}><option value="Y">Yes</option><option value="N">No</option></select></Field>
        </div>
        {regime === "OLD" && <><h3>Deductions (old regime only)</h3><div className="grid">
          {F("rent_paid_annual", "Rent paid in the year (Rs)")}{F("c80", "80C investments (Rs)", "PF, PPF, ELSS, LIC, tuition fees; up to Rs 1,50,000")}
          {F("d80", "Health insurance, 80D (Rs)")}{F("home_loan_interest", "Home loan interest (Rs)", "Self-occupied; up to Rs 2,00,000")}{F("other_deductions", "Other deductions (Rs)")}</div></>}
        <h3>Salary from a previous employer this year</h3>
        <div className="grid">{F("prev_employer_income", "Salary (Rs)")}{F("prev_employer_tds", "TDS deducted (Rs)")}</div>
        <p className="small muted">Keep proofs ready: the office may ask for them before accepting. You can still choose your regime when you file your return.</p>
        <div className="actions"><button className="primary" type="submit">Submit declaration</button></div>
      </form>
    </>
  );
}

function Docs({ d, reload }: { d: any; reload: () => void }) {
  const { toast } = useApp();
  const [up, setUp] = useState(false);
  const openDoc = async (id: string) => { try { const r = await srv<any>(`me/document?id=${id}`); saveBlob(r.name, b64Blob(r.b64, r.type)); } catch (e) { toast(errText(e), true); } };
  const openLetter = async (id: string) => {
    try {
      const r = await srv<any>(`me/letter?id=${id}`);
      const L = await import("../service/letters");
      saveBlob(`${r.letter.title.replace(/[^A-Za-z]+/g, "_")}.pdf`, await L.letterPdf(r.company, r.letter, `${location.origin}/?verify=${r.id}`));
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <>
      <h1>Documents and letters</h1>
      <h2>Letters from the firm</h2>
      <div className="tablewrap"><table><thead><tr><th>Letter</th><th>Reference</th><th>Date</th><th>Status</th><th></th></tr></thead>
        <tbody>{d.letters.map((l: any) => <tr key={l.id}><td>{l.title}</td><td>{l.ref_no}</td><td>{dmy(l.letter_date)}</td><td><span className={`tag ${STATUS_TAG[l.status]}`}>{word(l.status)}</span></td>
          <td><button onClick={() => openLetter(l.id)}>Download</button></td></tr>)}
          {!d.letters.length && <tr><td colSpan={5} className="muted">No letters yet.</td></tr>}</tbody></table></div>
      <h2 style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>Documents <button onClick={() => setUp(true)}>Upload a document</button></h2>
      <div className="tablewrap"><table><thead><tr><th>Title</th><th>Added</th><th>By</th><th></th></tr></thead>
        <tbody>{d.documents.map((x: any) => <tr key={x.id}><td>{x.title}</td><td>{dmy(x.uploaded_at)}</td><td>{x.source === "EMPLOYEE" ? "You" : "Office"}</td><td><button onClick={() => openDoc(x.id)}>Download</button></td></tr>)}
          {!d.documents.length && <tr><td colSpan={4} className="muted">No documents yet.</td></tr>}</tbody></table></div>
      {up && <UploadDoc onClose={() => setUp(false)} onDone={() => { setUp(false); toast("Uploaded"); reload(); }} send={(body) => srv("me/document", { body })} />}
    </>
  );
}

export function UploadDoc({ onClose, onDone, send, extra, office }: { onClose: () => void; onDone: () => void; send: (b: any) => Promise<any>; extra?: React.ReactNode; office?: boolean }) {
  const [title, setTitle] = useState(""), [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  return (
    <Modal title="Upload a document" sub={office ? "PDF, images, Word, Excel, CSV, text or ZIP, up to 3 MB." : "PDF, JPG, PNG or WEBP, up to 2 MB."} onClose={onClose}>
      <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="For example, Degree certificate" /></Field>
      <Field label="File"><input type="file" accept={office ? undefined : "application/pdf,image/jpeg,image/png,image/webp"} onChange={(e) => setFile(e.target.files?.[0] || null)} /></Field>
      {extra}
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!file || busy} onClick={async () => {
        setBusy(true); setErr("");
        try { await send({ title: title || file!.name, file: await readFile(file!) }); onDone(); } catch (x: any) { setErr(x?.fields?.file || errText(x)); setBusy(false); }
      }}>{busy ? "Uploading…" : "Upload"}</button></div>
    </Modal>
  );
}

function Account({ d, toast }: { d: any; toast: (m: string, e?: boolean) => void }) {
  const [f, setF] = useState({ current: "", password: "", confirm: "" });
  const [err, setErr] = useState("");
  return (
    <>
      <h1>Your details</h1>
      <div className="panel"><dl className="facts">
        <dt>Name</dt><dd>{d.me.name}</dd><dt>Code</dt><dd>{d.me.emp_code}</dd><dt>Designation</dt><dd>{d.me.designation || "–"}</dd>
        <dt>Joined</dt><dd>{dmy(d.me.doj)}</dd><dt>Login email</dt><dd>{d.me.email}</dd><dt>PAN</dt><dd>{d.me.pan_last4 ? "XXXXXX" + d.me.pan_last4 : "–"}</dd>
        <dt>Bank account</dt><dd>{d.me.bank_last4 ? "XXXX" + d.me.bank_last4 : "–"}</dd><dt>UAN</dt><dd>{d.me.uan || "–"}</dd><dt>ESI IP number</dt><dd>{d.me.esi_ip || "–"}</dd>
      </dl><p className="small muted">If any detail is wrong, tell the office.</p></div>
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault(); setErr("");
        if (f.password !== f.confirm) { setErr("The two new passwords don't match."); return; }
        try { await srv("password", { body: { current: f.current, password: f.password } }); setF({ current: "", password: "", confirm: "" }); toast("Password changed"); }
        catch (x) { setErr(errText(x)); }
      }}>
        <h3>Change password</h3>
        <div className="grid">
          <Field label="Current password"><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
          <Field label="New password" hint="At least 10 characters"><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="New password again"><input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        </div>
        {err && <div className="note err">{err}</div>}
        <div className="actions"><button className="primary" type="submit">Change password</button></div>
      </form>
    </>
  );
}

/** Public page: anyone holding a letter can check it. */
export function VerifyPage({ id }: { id: string }) {
  const [r, setR] = useState<any>(null), [err, setErr] = useState("");
  useEffect(() => { srv(`verify?id=${encodeURIComponent(id)}`).then(setR).catch((e) => setErr(errText(e))); }, [id]);
  return (
    <div className="signin"><div className="signin-card">
      <div className="signin-brand"><b>Letter check</b><span>{r?.company || " "}</span></div>
      {!r && !err && <p className="muted">Checking…</p>}
      {err && <div className="note err">{err}</div>}
      {r && <>
        <div className={`note ${r.status === "ISSUED" ? "ok" : "err"}`}>{r.status === "ISSUED" ? "This letter was issued by the firm and is valid." : `This letter was revoked on ${dmy(r.revoked_at)}. Do not rely on it.`}</div>
        <dl className="facts"><dt>Letter</dt><dd>{r.title}</dd><dt>Reference</dt><dd>{r.ref_no}</dd><dt>Issued to</dt><dd>{r.name}</dd><dt>Date</dt><dd>{dmy(r.letter_date)}</dd><dt>Issued by</dt><dd>{r.company}</dd></dl>
        <p className="small muted">Check that the reference and name match the letter in front of you. The letter's text is not shown here.</p>
      </>}
    </div></div>
  );
}
