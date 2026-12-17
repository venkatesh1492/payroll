import { useState } from "react";
import { api, dmy, monthLabel, n2, rs, thisMonth } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export default function LeavePage() {
  const [month, setMonth] = useState(thisMonth());
  const { data, error } = useLoad<any[]>(() => api(`/api/leave/balances?month=${month}`), [month]);
  const [view, setView] = useState<"requests" | "calendar" | "balances">("requests");
  return (
    <>
      <div className="head">
        <div>
          <h1>Leave</h1>
          <p>15 paid days a financial year. New joiners become eligible after 6 months and get a pro-rata share for the rest of the year. Unused leave is encashed in March payroll at gross ÷ 30. To record leave taken, mark the day as Paid leave in Attendance.</p>
        </div>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} aria-label="Month" />
      </div>
      <nav className="tabs">{([["requests", "Requests"], ["calendar", "Team calendar"], ["balances", "Balances"]] as const).map(([k, l]) =>
        <button key={k} className={view === k ? "on" : ""} onClick={() => setView(k)}>{l}</button>)}</nav>
      {view === "requests" && <Requests />}
      {view === "calendar" && <TeamCalendar month={month} />}
      {view === "balances" && <>
      {error && <div className="note err">{error}</div>}
      <p className="small muted">Position as at {monthLabel(month + "-01")}, counting only finalised months as availed.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Code</th><th>Name</th><th>Year</th><th>Eligible from</th><th className="num">Entitlement</th><th className="num">Credited</th><th className="num">Adjustments</th><th className="num">Availed</th><th className="num">Balance</th><th className="num">Encashed (₹)</th></tr></thead>
          <tbody>
            {(data || []).map((r) => (
              <tr key={r.employee_id}><td>{r.emp_code}</td><td>{r.name}</td><td>{r.fy}</td><td>{dmy(r.eligible_from)}</td>
                <td className="num">{n2(r.entitlement)}</td><td className="num">{n2(r.credited)}</td><td className="num">{n2(r.adjustments)}</td>
                <td className="num">{n2(r.availed)}</td><td className="num"><b>{n2(r.balance)}</b></td><td className="num">{rs(r.encashed_amount)}</td></tr>
            ))}
            {data?.length === 0 && <tr><td colSpan={10} className="muted">No one with paid leave is in service this month.</td></tr>}
          </tbody>
        </table>
      </div>
      </>}
    </>
  );
}

const TAG: Record<string, string> = { APPROVED: "ok", REJECTED: "err", PENDING: "warn" };
function Requests() {
  const { toast, ask } = useApp();
  const reqs = useLoad<any[]>(() => api("/api/leave/requests"));
  const [add, setAdd] = useState(false), [editR, setEditR] = useState<any>(null);
  const act = async (r: any, decision: string) => {
    let note = "";
    if (decision === "REJECT") { note = window.prompt("Reason for rejecting (shown to the employee)") || ""; if (!note) return; }
    if (decision === "CANCEL" && !(await ask("Cancel this leave? Approved days are removed from attendance.", { danger: true, confirmLabel: "Cancel leave" }))) return;
    try { await api(`/api/leave/requests/${r.id}/decide`, { body: { decision, note } }); reqs.reload(); toast("Saved"); } catch (e) { toast(errText(e), true); }
  };
  return (
    <>
      <div className="btnrow" style={{ marginBottom: 10 }}><button onClick={() => setAdd(true)}>Record leave for someone</button></div>
      <p className="small muted">Approving marks the working days as paid leave in Attendance (half-day requests as half-day leave). Leave beyond the balance becomes loss of pay when payroll runs.</p>
      {reqs.error && <div className="note err">{reqs.error}</div>}
      <div className="tablewrap"><table><thead><tr><th>Applied</th><th>Person</th><th>Dates</th><th>Reason</th><th>Status</th><th></th></tr></thead>
        <tbody>{(reqs.data || []).map((r) => <tr key={r.id}><td>{dmy(r.applied_at)}</td><td>{r.emp_code} {r.name}</td>
          <td>{dmy(r.from)}{r.to !== r.from ? ` to ${dmy(r.to)}` : ""}{r.half_day ? " (half day)" : ""}{r.days ? <div className="small muted">{r.days} working day(s)</div> : null}</td><td>{r.reason}</td>
          <td><span className={`tag ${TAG[r.status] || ""}`}>{r.status[0] + r.status.slice(1).toLowerCase()}</span>{r.decision_note && <div className="small muted">{r.decision_note}</div>}</td>
          <td style={{ whiteSpace: "nowrap" }}>{r.status === "PENDING" && <><button onClick={() => act(r, "APPROVE")}>Approve</button> <button className="ghost" onClick={() => act(r, "REJECT")}>Reject</button></>}
            {(r.status === "PENDING" || r.status === "APPROVED") && <button className="ghost" onClick={() => setEditR(r)}>Edit</button>}
            {r.status === "APPROVED" && <button className="ghost" onClick={() => act(r, "CANCEL")}>Cancel</button>}</td></tr>)}
          {reqs.data && !reqs.data.length && <tr><td colSpan={6} className="muted">No requests yet. Employees apply from the portal.</td></tr>}</tbody></table></div>
      {add && <AddLeave onClose={() => setAdd(false)} onDone={() => { setAdd(false); reqs.reload(); }} />}
      {editR && <AddLeave req={editR} onClose={() => setEditR(null)} onDone={() => { setEditR(null); reqs.reload(); toast("Leave updated"); }} />}
    </>
  );
}
function AddLeave({ onClose, onDone, req }: { onClose: () => void; onDone: () => void; req?: any }) {
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [f, setF] = useState<any>(req ? { employee_id: req.employee_id, from: req.from, to: req.to, half_day: !!req.half_day, reason: req.reason } : { employee_id: "", from: "", to: "", half_day: false, reason: "", approve: true });
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  return (
    <Modal title={req ? `Edit leave for ${req.name}` : "Record leave"} sub={req?.status === "APPROVED" ? "Attendance is updated to the new dates." : undefined} onClose={onClose}>
      <div className="grid">
        {!req && <Field label="Person"><select value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">Choose…</option>
          {(emps.data || []).filter((e) => e.status !== "EXITED").map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>}
        <Field label="From" error={errs.from}><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        {!f.half_day && <Field label="To" error={errs.to}><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>}
      </div>
      <Field label="Reason" error={errs.reason}><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked })} /> Half day</label>{" "}
      {!req && <label className="check"><input type="checkbox" checked={f.approve} onChange={(e) => setF({ ...f, approve: e.target.checked })} /> Approve now</label>}
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.employee_id} onClick={async () => {
        setErrs({}); setErr("");
        try { if (req) await api(`/api/leave/requests/${req.id}`, { method: "PUT", body: f }); else await api("/api/leave/requests", { body: f }); onDone(); } catch (x: any) { if (x?.fields) setErrs(x.fields); else setErr(errText(x)); }
      }}>Save</button></div>
    </Modal>
  );
}
const CAL: Record<string, [string, string]> = { PRESENT: ["P", "P"], ABSENT: ["A", "A"], HALF_DAY: ["½A", "A"], LEAVE: ["L", "L"], HALF_LEAVE: ["½L", "L"], PENDING_LEAVE: ["L?", "Q"], PUNCH: ["!", "X"] };
function TeamCalendar({ month }: { month: string }) {
  const d = useLoad<any>(() => api(`/api/calendar?month=${month}`), [month]);
  if (d.error) return <div className="note err">{d.error}</div>;
  if (!d.data) return <p className="muted">Loading…</p>;
  const days = Array.from({ length: d.data.days }, (_, i) => String(i + 1).padStart(2, "0"));
  const off = (dd: string) => { const day = `${month}-${dd}`; return d.data.weekly_offs.includes((new Date(day + "T00:00:00").getDay() + 6) % 7) || !!d.data.holidays[day]; };
  return (
    <>
      <p className="small muted">P present, A absent, L leave, L? leave requested (pending), ! only one punch. Shaded days are weekly offs and holidays.</p>
      <div className="tablewrap"><table className="cal"><thead><tr><th>Person</th>{days.map((x) => <th key={x} className={off(x) ? "off" : ""}>{Number(x)}</th>)}</tr></thead>
        <tbody>{d.data.people.map((p: any) => <tr key={p.employee_id}><td className="name">{p.emp_code} {p.name}</td>
          {days.map((x) => { const c = CAL[p.days[x]]; return <td key={x} className={(off(x) ? "off " : "") + (c ? c[1] : "")} title={d.data.holidays[`${month}-${x}`] || ""}>{c ? c[0] : ""}</td>; })}</tr>)}</tbody></table></div>
    </>
  );
}
