import { useState } from "react";
import { api, dmy, monthLabel, rs, thisMonth } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export default function AdvancesPage() {
  const { isAdmin, toast, ask } = useApp();
  const { data, reload, error } = useLoad<any[]>(() => api("/api/advances"));
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [showClosed, setShowClosed] = useState(false);
  const rows = (data || []).filter((a) => showClosed || a.balance > 0);
  const out = (data || []).reduce((t, a) => t + Math.max(0, a.balance), 0);
  return (
    <>
      <div className="head">
        <div><h1>Advances and loans</h1><p>Each loan is recovered in monthly instalments through payroll. Everything can be changed: the amount, instalment, start month, or this month's recovery alone. Set the instalment to 0 to pause recovery.</p></div>
        <button className="primary" onClick={() => setAdding(true)}>Record a loan or advance</button>
      </div>
      <div className="row" style={{ marginBottom: 14, justifyContent: "space-between" }}>
        <label className="check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show fully recovered</label>
        <span className="muted small">Outstanding: <b style={{ color: "var(--navy)" }}>Rs {rs(out)}</b></span>
      </div>
      {error && <div className="note err">{error}</div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Person</th><th>Given on</th><th className="num">Amount</th><th className="num">Instalment</th><th>Recovery from</th>
            <th className="num">Recovered</th><th className="num">Balance</th><th>{data?.[0] ? monthLabel(data[0].work_month + "-01") : "This month"}</th><th>Note</th><th></th></tr></thead>
          <tbody>
            {rows.map((a) => {
              const left = a.installment > 0 ? Math.ceil(a.balance / a.installment) : null;
              return (
                <tr key={a.id}><td><b>{a.name}</b><div className="small muted">{a.emp_code}</div></td><td>{dmy(a.given_on)}</td><td className="num">{rs(a.amount)}</td>
                  <td className="num">{a.installment > 0 ? rs(a.installment) : <span className="tag warn">Paused</span>}{left ? <div className="small muted">{left} month{left > 1 ? "s" : ""} left</div> : null}</td>
                  <td>{monthLabel(a.recovery_start)}</td>
                  <td className="num" title={a.recoveries.map((r: any) => `${monthLabel(r.month)}: Rs ${rs(r.amount)}`).join("\n")}>{rs(a.amount - a.balance)}</td>
                  <td className="num"><b>{rs(a.balance)}</b></td>
                  <td className="small">{a.month_override !== null && a.month_override !== undefined ? <span className="tag gold">Rs {rs(a.month_override)} (changed)</span> : a.run_open ? "As scheduled" : "–"}</td>
                  <td className="small">{a.note}</td>
                  <td style={{ whiteSpace: "nowrap" }}><button onClick={() => setEdit(a)}>Edit</button>{" "}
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
      {edit && <EditAdvance a={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); toast("Saved"); }} />}
    </>
  );
}

function EditAdvance({ a, onClose, onSaved }: { a: any; onClose: () => void; onSaved: () => void }) {
  const recovered = a.amount - a.balance;
  const [f, setF] = useState({ given_on: a.given_on, amount: String(a.amount), installment: String(a.installment), recovery_start: a.recovery_start.slice(0, 7), note: a.note || "" });
  const [ov, setOv] = useState(a.month_override === null || a.month_override === undefined ? "" : String(a.month_override));
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const bal = Number(f.amount || 0) - recovered;
  const left = Number(f.installment) > 0 ? Math.ceil(bal / Number(f.installment)) : 0;
  return (
    <Modal title={`${a.name}: loan`} sub={`Recovered so far Rs ${rs(recovered)} in finalised months. Those recoveries stay as they are; changes apply from the next unfinalised month.`} onClose={onClose}>
      <div className="grid">
        <Field label="Given on"><input type="date" value={f.given_on} onChange={set("given_on")} /></Field>
        <Field label="Total amount (Rs)" error={errs.amount}><input inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Monthly instalment (Rs)" error={errs.installment} hint={Number(f.installment) === 0 ? "0 pauses recovery" : left ? `Balance Rs ${rs(bal)} over ${left} month(s)` : undefined}>
          <input inputMode="decimal" value={f.installment} onChange={set("installment")} /></Field>
        <Field label="Recover from"><input type="month" value={f.recovery_start} onChange={set("recovery_start")} /></Field>
      </div>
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
          await api(`/api/advances/${a.id}`, { method: "PUT", body: { ...f, recovery_start: f.recovery_start + "-01" } });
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
  const [f, setF] = useState({ employee_id: "", given_on: today, amount: "", installment: "", recovery_start: thisMonth(), note: "" });
  const [err, setErr] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const months = Number(f.amount) && Number(f.installment) ? Math.ceil(Number(f.amount) / Number(f.installment)) : 0;
  return (
    <Modal title="Record a loan or advance" onClose={onClose}>
      <div className="grid">
        <Field label="Person"><select value={f.employee_id} onChange={set("employee_id")}><option value="">Choose…</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>
        <Field label="Given on"><input type="date" value={f.given_on} onChange={set("given_on")} /></Field>
        <Field label="Amount (Rs)"><input inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Monthly instalment (Rs)" hint={months ? `Recovered over ${months} month(s)` : "0 to start paused"}><input inputMode="decimal" value={f.installment} onChange={set("installment")} /></Field>
        <Field label="First recovery in"><input type="month" value={f.recovery_start} onChange={set("recovery_start")} /></Field>
        <Field label="Note"><input value={f.note} onChange={set("note")} /></Field>
      </div>
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!f.employee_id} onClick={async () => {
          try { await api("/api/advances", { body: { ...f, recovery_start: f.recovery_start + "-01" } }); onSaved(); } catch (e) { setErr(errText(e)); }
        }}>Record</button></div>
    </Modal>
  );
}
