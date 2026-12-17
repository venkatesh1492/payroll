import { useState } from "react";
import { api, download, dmy, monthLabel, rs, thisMonth } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export default function AdvancesPage() {
  const { isAdmin, toast, ask } = useApp();
  const { data, reload, error } = useLoad<any[]>(() => api("/api/advances"));
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [sched, setSched] = useState<any>(null);
  const [showClosed, setShowClosed] = useState(false);
  const rows = (data || []).filter((a) => showClosed || a.balance > 0);
  const out = (data || []).reduce((t, a) => t + Math.max(0, a.balance), 0);
  return (
    <>
      <div className="head">
        <div><h1>Advances and loans</h1><p>Each loan is recovered in monthly instalments through payroll. For a loan given before you started using this app, enter what was still outstanding and from which month. Open a loan's schedule to see every month's recovery and balance.</p></div>
        <button className="primary" onClick={() => setAdding(true)}>Record a loan or advance</button>
      </div>
      <div className="row" style={{ marginBottom: 14, justifyContent: "space-between" }}>
        <label className="check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show fully recovered</label>
        <span className="row" style={{ gap: 18 }}>{isAdmin && <PerqRate />}<span className="muted small">Outstanding: <b style={{ color: "var(--navy)" }}>Rs {rs(out)}</b></span></span>
      </div>
      {error && <div className="note err">{error}</div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Person</th><th>Given on</th><th className="num">Amount given</th><th className="num">Instalment</th><th>Recovery from</th>
            <th className="num">Recovered</th><th className="num">Balance</th><th>{data?.[0] ? monthLabel(data[0].work_month + "-01") : "This month"}</th><th>Note</th><th></th></tr></thead>
          <tbody>
            {rows.map((a) => {
              const left = a.installment > 0 ? Math.ceil(a.balance / a.installment) : null;
              return (
                <tr key={a.id}><td><b>{a.name}</b><div className="small muted">{a.emp_code}</div></td><td>{dmy(a.given_on)}{a.purpose === "MEDICAL" && <div><span className="tag">Medical</span></div>}{a.interest_rate > 0 && <div className="small muted">{a.interest_rate}% interest</div>}</td>
                  <td className="num">{rs(a.amount)}{a.opening_outstanding !== null && <div className="small muted" title="Outstanding when this loan was brought into the app">Rs {rs(a.opening_outstanding)} due at {monthLabel(a.opening_as_of)}</div>}</td>
                  <td className="num">{a.installment > 0 ? rs(a.installment) : <span className="tag warn">Paused</span>}{left ? <div className="small muted">{left} month{left > 1 ? "s" : ""} left</div> : null}</td>
                  <td>{monthLabel(a.recovery_start)}</td>
                  <td className="num" title={[...(a.recovered_before ? [`Before ${monthLabel(a.opening_as_of)}: Rs ${rs(a.recovered_before)}`] : []), ...a.recoveries.map((r: any) => `${monthLabel(r.month)}: Rs ${rs(r.amount)}`)].join("\n")}>{rs(a.amount - a.balance)}
                    {a.recovered_before > 0 && <div className="small muted">Rs {rs(a.recovered_before)} earlier</div>}</td>
                  <td className="num"><b>{rs(a.balance)}</b></td>
                  <td className="small">{a.month_override !== null && a.month_override !== undefined ? <span className="tag gold">Rs {rs(a.month_override)} (changed)</span> : a.run_open ? "As scheduled" : "–"}</td>
                  <td className="small">{a.note}</td>
                  <td style={{ whiteSpace: "nowrap" }}><button onClick={() => setSched(a)}>Schedule</button>{" "}<button className="ghost" onClick={() => setEdit(a)}>Edit</button>{" "}
                    {isAdmin && a.recoveries.length === 0 && <button className="ghost" onClick={async () => {
                      if (!(await ask("Delete this loan? Nothing has been recovered against it yet.", { confirmLabel: "Delete", danger: true }))) return;
                      try { await api(`/api/advances/${a.id}`, { method: "DELETE" }); reload(); } catch (e) { toast(errText(e), true); }
                    }}>Delete</button>}</td></tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={10} className="muted">No outstanding loans or advances.</td></tr>}
          </tbody>
        </table>
      </div>
      {adding && <AddAdvance emps={(emps.data || []).filter((e) => e.status !== "EXITED")} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); toast("Recorded"); }} />}
      {sched && <Schedule a={sched} onClose={() => setSched(null)} />}
      {edit && <EditAdvance a={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); toast("Saved"); }} />}
    </>
  );
}

function EditAdvance({ a, onClose, onSaved }: { a: any; onClose: () => void; onSaved: () => void }) {
  const base0 = a.opening_outstanding ?? a.amount;
  const recovered = base0 - a.balance;
  const [f, setF] = useState({ given_on: a.given_on, amount: String(a.amount), installment: String(a.installment), recovery_start: a.recovery_start.slice(0, 7), note: a.note || "",
    older: a.opening_outstanding !== null, opening_outstanding: a.opening_outstanding === null ? "" : String(a.opening_outstanding), opening_as_of: (a.opening_as_of || "").slice(0, 7),
    interest_rate: String(a.interest_rate || 0), purpose: a.purpose || "GENERAL" });
  const [ov, setOv] = useState(a.month_override === null || a.month_override === undefined ? "" : String(a.month_override));
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const bal = Number((f.older ? f.opening_outstanding : f.amount) || 0) - recovered;
  const left = Number(f.installment) > 0 ? Math.ceil(bal / Number(f.installment)) : 0;
  return (
    <Modal title={`${a.name}: loan`} sub={`Recovered through this app so far Rs ${rs(recovered)} in finalised months. Those recoveries stay as they are; changes apply from the next unfinalised month.`} onClose={onClose}>
      <div className="grid">
        <Field label="Given on"><input type="date" value={f.given_on} onChange={set("given_on")} /></Field>
        <Field label="Amount given (Rs)" error={errs.amount}><input inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Monthly instalment (Rs)" error={errs.installment} hint={Number(f.installment) === 0 ? "0 pauses recovery" : left ? `Balance Rs ${rs(bal)} over ${left} month(s)` : undefined}>
          <input inputMode="decimal" value={f.installment} onChange={set("installment")} /></Field>
        <Field label="Recover from"><input type="month" value={f.recovery_start} onChange={set("recovery_start")} /></Field>
      </div>
      <LoanExtras f={f} setF={setF} errs={errs} />
      <Field label="Note"><input value={f.note} onChange={set("note")} /></Field>
      {a.run_open && <div className="panel" style={{ marginTop: 14, background: "var(--gold-wash)" }}>
        <h3>{monthLabel(a.work_month + "-01")} only</h3>
        <p className="small muted">Change what is recovered from {a.name} in this month's payroll without touching the schedule. Leave blank to follow the instalment; enter 0 to skip this month. If the person has more than one loan, this is their total for the month.</p>
        <Field label="Recover this month (Rs)"><input inputMode="decimal" value={ov} onChange={(e) => setOv(e.target.value)} placeholder="As scheduled" /></Field>
      </div>}
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        setErrs({}); setErr("");
        try {
          await api(`/api/advances/${a.id}`, { method: "PUT", body: loanBody(f) });
          const before = a.month_override === null || a.month_override === undefined ? "" : String(a.month_override);
          if (a.run_open && ov !== before) await api(`/api/payroll/runs/${a.work_month}/inputs/${a.employee_id}`, { method: "PUT", body: { advance_override: ov === "" ? null : ov } });
          onSaved();
        } catch (x: any) { if (x?.fields) setErrs(x.fields); else setErr(errText(x)); }
      }}>Save</button></div>
    </Modal>
  );
}

function AddAdvance({ emps, onClose, onSaved }: { emps: any[]; onClose: () => void; onSaved: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState<any>({ employee_id: "", given_on: today, amount: "", installment: "", recovery_start: thisMonth(), note: "",
    older: false, opening_outstanding: "", opening_as_of: thisMonth(), interest_rate: "0", purpose: "GENERAL" });
  const [err, setErr] = useState(""), [errs, setErrs] = useState<Record<string, string>>({});
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const due = Number(f.older ? f.opening_outstanding : f.amount);
  const months = due && Number(f.installment) ? Math.ceil(due / Number(f.installment)) : 0;
  return (
    <Modal title="Record a loan or advance" onClose={onClose}>
      <div className="grid">
        <Field label="Person"><select value={f.employee_id} onChange={set("employee_id")}><option value="">Choose…</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>
        <Field label="Given on"><input type="date" value={f.given_on} onChange={set("given_on")} /></Field>
        <Field label="Amount given (Rs)" error={errs.amount}><input inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Monthly instalment (Rs)" hint={months ? `Recovered over ${months} month(s)` : "0 to start paused"}><input inputMode="decimal" value={f.installment} onChange={set("installment")} /></Field>
        <Field label="First recovery in"><input type="month" value={f.recovery_start} onChange={set("recovery_start")} /></Field>
        <Field label="Note"><input value={f.note} onChange={set("note")} /></Field>
      </div>
      <LoanExtras f={f} setF={setF} errs={errs} />
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!f.employee_id} onClick={async () => {
          setErr(""); setErrs({});
          try { await api("/api/advances", { body: { employee_id: f.employee_id, ...loanBody(f) } }); onSaved(); } catch (e: any) { if (e?.fields) setErrs(e.fields); else setErr(errText(e)); }
        }}>Record</button></div>
    </Modal>
  );
}

const loanBody = (f: any) => ({ given_on: f.given_on, amount: f.amount, installment: f.installment, recovery_start: f.recovery_start + "-01", note: f.note,
  opening_outstanding: f.older ? f.opening_outstanding : "", opening_as_of: f.older && f.opening_as_of ? f.opening_as_of + "-01" : null, interest_rate: f.interest_rate, purpose: f.purpose });

function LoanExtras({ f, setF, errs }: { f: any; setF: (x: any) => void; errs: Record<string, string> }) {
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const before = f.older && f.amount && f.opening_outstanding !== "" ? Number(f.amount) - Number(f.opening_outstanding) : null;
  return (
    <div className="panel" style={{ margin: "14px 0", background: "var(--cream, #fbf8f2)" }}>
      <label className="check"><input type="checkbox" checked={f.older} onChange={(e) => setF({ ...f, older: e.target.checked })} /> Given before this app was used (part already recovered)</label>
      {f.older && <div className="grid" style={{ marginTop: 10 }}>
        <Field label="Still outstanding (Rs)" error={errs.opening_outstanding} hint={before !== null && before >= 0 ? `Rs ${rs(before)} recovered before that, outside the app` : undefined}>
          <input inputMode="decimal" value={f.opening_outstanding} onChange={set("opening_outstanding")} /></Field>
        <Field label="At the start of" error={errs.opening_as_of} hint="Usually April 2026, the start of the year you keep in this app. Recoveries from this month on are tracked here.">
          <input type="month" value={f.opening_as_of} onChange={set("opening_as_of")} /></Field>
      </div>}
      <div className="grid" style={{ marginTop: 10 }}>
        <Field label="Interest charged (% a year)" error={errs.interest_rate} hint="0 for an interest-free loan"><input inputMode="decimal" value={f.interest_rate} onChange={set("interest_rate")} /></Field>
        <Field label="Purpose" hint="Loans for treating the diseases listed in the Income-tax Rules are not a taxable perquisite">
          <select value={f.purpose} onChange={set("purpose")}><option value="GENERAL">General</option><option value="MEDICAL">Medical treatment (specified diseases)</option></select></Field>
      </div>
    </div>
  );
}

function Schedule({ a, onClose }: { a: any; onClose: () => void }) {
  const { toast } = useApp();
  const s = useLoad<any>(() => api(`/api/advances/${a.id}/schedule`));
  const d = s.data;
  const totalPerq = d ? d.rows.reduce((t: number, r: any) => t + (r.perquisite || 0), 0) : 0;
  return (
    <Modal wide title={`${a.name}: loan schedule`} sub={`Given ${dmy(a.given_on)} · Rs ${rs(a.amount)}${a.installment > 0 ? ` · Rs ${rs(a.installment)} a month` : " · recovery paused"}`} onClose={onClose}>
      {s.error && <div className="note err">{s.error}</div>}
      {d && <>
        <div className="split" style={{ marginBottom: 14 }}>
          <div><b>{rs(a.amount)}</b><span>Given on {dmy(a.given_on)}</span></div>
          {d.recovered_before > 0 && <div><b>{rs(d.recovered_before)}</b><span>Recovered before {monthLabel(d.loan.opening_as_of)}</span></div>}
          <div><b>{rs(d.base - a.balance)}</b><span>Recovered in this app</span></div>
          <div><b>{rs(a.balance)}</b><span>Outstanding now</span></div>
          <div><b>{d.rows.filter((r: any) => !["Recovered", "Imported"].includes(r.status) && r.recovery > 0).length}</b><span>Instalments to go</span></div>
        </div>
        <div className="tablewrap" style={{ maxHeight: 380 }}><table className="sched">
          <thead><tr><th>Month</th><th className="num">Opening</th><th className="num">Recovery</th><th className="num">Closing</th><th>Status</th>{d.perquisite_applies && <th className="num">Perquisite</th>}</tr></thead>
          <tbody>{d.rows.map((r: any) => <tr key={r.month} className={["Recovered", "Imported"].includes(r.status) ? "past" : r.month === a.work_month ? "now" : ""}>
            <td>{monthLabel(r.month + "-01")}</td><td className="num">{rs(r.opening)}</td><td className={"num" + (["Recovered", "Imported"].includes(r.status) ? " recovered" : "")}>{r.recovery ? rs(r.recovery) : "–"}</td>
            <td className="num">{rs(r.closing)}</td><td className="small">{r.status}</td>{d.perquisite_applies && <td className="num">{r.perquisite ? rs(r.perquisite) : "–"}</td>}</tr>)}</tbody>
        </table></div>
        <p className="small muted" style={{ marginTop: 10 }}>{d.perquisite_applies
          ? `Taxable perquisite: SBI rate ${d.sbi_rate}% less ${d.loan.interest_rate || 0}% charged, on each month's opening balance. Total in this schedule Rs ${rs(totalPerq)}; it is added to salary for TDS.`
          : d.loan.purpose === "MEDICAL" ? "No perquisite: the loan is for specified medical treatment."
          : d.sbi_rate === null ? "Perquisite on interest-free loans is not worked out: enter the SBI rate in Settings → Tax to turn it on."
          : `No perquisite: this person's loans add up to Rs ${rs(d.aggregate_outstanding)}, within the Rs ${rs(d.threshold)} exemption.`}</p>
      </>}
      <div className="actions"><button onClick={() => download(`/api/advances/${a.id}/schedule.xlsx`).catch((e) => toast(errText(e), true))}>Download Excel</button><button className="primary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

function PerqRate() {
  const { toast } = useApp();
  const st = useLoad<any>(() => api("/api/settings"));
  const lp = st.data?.settings?.tax?.loan_perquisite;
  const [v, setV] = useState<string | null>(null);
  if (!lp) return null;
  const val = v ?? (lp.sbi_rate === null || lp.sbi_rate === undefined ? "" : String(lp.sbi_rate));
  const save = async () => {
    if (v === null) return;
    try {
      await api("/api/settings/tax", { method: "PUT", body: { loan_perquisite: { ...lp, sbi_rate: v.trim() === "" ? null : Number(v) } } });
      toast(v.trim() === "" ? "Loan perquisite turned off" : `SBI rate ${v}% saved; loan perquisites will be added for TDS`); st.reload(); setV(null);
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <label className="small muted row" style={{ gap: 6 }} title="Rule 15(5), Income-tax Rules: perquisite on interest-free or cheap loans is the SBI rate on 1 April less the rate charged. Exempt when a person's loans total Rs 2,00,000 or less, or for specified medical treatment. Leave blank to not work it out.">
      SBI rate on 1 April <input style={{ width: 70, padding: "4px 8px" }} inputMode="decimal" placeholder="off" value={val} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} /> %
    </label>
  );
}
