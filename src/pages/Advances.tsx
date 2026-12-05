import { useState } from "react";
import { api, dmy, monthLabel, rs, thisMonth } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export default function AdvancesPage() {
  const { isAdmin, toast, ask } = useApp();
  const { data, reload, error } = useLoad<any[]>(() => api("/api/advances"));
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const rows = (data || []).filter((a) => showClosed || a.balance > 0);
  return (
    <>
      <div className="head">
        <div><h1>Salary advances</h1><p>Each advance is recovered in instalments through payroll. The payroll grid lets you change one month's recovery; the balance updates when the month is finalised.</p></div>
        <button className="primary" onClick={() => setAdding(true)}>Record advance</button>
      </div>
      <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show fully recovered advances</label>
      {error && <div className="note err">{error}</div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Code</th><th>Name</th><th>Given on</th><th className="num">Amount</th><th className="num">Instalment</th><th>Recovery from</th><th className="num">Recovered</th><th className="num">Balance</th><th>Note</th>{isAdmin && <th></th>}</tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}><td>{a.emp_code}</td><td>{a.name}</td><td>{dmy(a.given_on)}</td><td className="num">{rs(a.amount)}</td>
                <td className="num">{rs(a.installment)}</td><td>{monthLabel(a.recovery_start)}</td>
                <td className="num" title={a.recoveries.map((r: any) => `${monthLabel(r.month)}: ₹${rs(r.amount)}`).join("\n")}>{rs(a.amount - a.balance)}</td>
                <td className="num"><b>{rs(a.balance)}</b></td><td className="small">{a.note}</td>
                {isAdmin && <td>{a.recoveries.length === 0 && <button className="ghost danger" onClick={async () => {
                  if (!(await ask("Delete this advance?", { confirmLabel: "Delete advance", danger: true }))) return;
                  try { await api(`/api/advances/${a.id}`, { method: "DELETE" }); reload(); } catch (e) { toast(errText(e), true); }
                }}>Delete</button>}</td>}</tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={10} className="muted">No outstanding advances.</td></tr>}
          </tbody>
        </table>
      </div>
      {adding && <AddAdvance emps={(emps.data || []).filter((e) => e.status !== "EXITED")} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); toast("Advance recorded"); }} />}
    </>
  );
}

function AddAdvance({ emps, onClose, onSaved }: { emps: any[]; onClose: () => void; onSaved: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ employee_id: "", given_on: today, amount: "", installment: "", recovery_start: thisMonth(), note: "" });
  const [err, setErr] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const months = Number(f.amount) && Number(f.installment) ? Math.ceil(Number(f.amount) / Number(f.installment)) : 0;
  return (
    <Modal title="Record salary advance" onClose={onClose}>
      <div className="grid">
        <Field label="Person"><select value={f.employee_id} onChange={set("employee_id")}><option value="">Choose…</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>
        <Field label="Given on"><input type="date" value={f.given_on} onChange={set("given_on")} /></Field>
        <Field label="Amount (₹)"><input inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Monthly instalment (₹)" hint={months ? `Recovered over ${months} month(s)` : undefined}><input inputMode="decimal" value={f.installment} onChange={set("installment")} /></Field>
        <Field label="First recovery in"><input type="month" value={f.recovery_start} onChange={set("recovery_start")} /></Field>
        <Field label="Note"><input value={f.note} onChange={set("note")} /></Field>
      </div>
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!f.employee_id} onClick={async () => {
          try { await api("/api/advances", { body: { ...f, employee_id: Number(f.employee_id), recovery_start: f.recovery_start + "-01" } }); onSaved(); } catch (e) { setErr(errText(e)); }
        }}>Record advance</button></div>
    </Modal>
  );
}
