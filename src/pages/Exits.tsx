import { useState } from "react";
import { api, dmy, download, monthLabel, rs } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

const REASONS = [["RESIGNATION", "Resignation"], ["TERMINATION", "Termination / removal"], ["RETIREMENT", "Superannuation / retirement"], ["DEATH", "Death"],
  ["DISABLEMENT", "Disablement due to accident or disease"], ["FIXED_TERM_END", "End of fixed-term contract"], ["RETRENCHMENT", "Retrenchment"]];

export default function ExitsPage() {
  const { isAdmin, toast } = useApp();
  const list = useLoad<any[]>(() => api("/api/fnf"));
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [fnf, setFnf] = useState(false), [arr, setArr] = useState(false);
  const active = (emps.data || []).filter((e) => e.status !== "EXITED");
  return (
    <>
      <div className="head"><div><h1>Exits and arrears</h1><p>Full and final settlement when someone leaves; arrears when a salary revision is back-dated to a month already finalised.</p></div>
        {isAdmin && <div className="btnrow"><button onClick={() => setArr(true)}>Work out arrears</button><button className="primary" onClick={() => setFnf(true)}>Full and final settlement</button></div>}</div>
      <h2>Settlements</h2>
      <div className="tablewrap"><table>
        <thead><tr><th>Code</th><th>Name</th><th>Joined</th><th>Last day</th><th>Reason</th><th className="num">Net settlement</th><th></th></tr></thead>
        <tbody>
          {(list.data || []).map((s) => (
            <tr key={s.employee_id}><td>{s.emp_code}</td><td>{s.name}</td><td>{dmy(s.doj)}</td><td>{dmy(s.last_day)}</td><td>{s.reason_label}</td>
              <td className="num"><b>{rs(s.net)}</b></td>
              <td><button className="ghost" onClick={async () => { try { await download(`/api/fnf/${s.employee_id}/statement.pdf`); } catch (e) { toast(errText(e), true); } }}>Statement PDF</button></td></tr>
          ))}
          {list.data && !list.data.length && <tr><td colSpan={7} className="muted">No settlements yet.</td></tr>}
        </tbody>
      </table></div>
      {fnf && <FnfModal emps={active} onClose={() => setFnf(false)} onSaved={() => { setFnf(false); list.reload(); emps.reload(); toast("Settlement saved and leaving date set"); }} />}
      {arr && <ArrearsModal emps={active.filter((e) => e.category === "EMPLOYEE" || e.category === "ARTICLE")} onClose={() => setArr(false)} onSaved={(a) => { setArr(false); toast(`Arrears of Rs ${rs(a.total)} added to ${monthLabel(a.pay_month + "-01")}`); }} />}
    </>
  );
}

function FnfModal({ emps, onClose, onSaved }: { emps: any[]; onClose: () => void; onSaved: () => void }) {
  const { ask } = useApp();
  const [f, setF] = useState<any>({ employee_id: "", last_day: new Date().toISOString().slice(0, 10), reason: "RESIGNATION", leave_days: "", notice_shortfall_days: "", waive_notice: false,
    bonus_mode: "NONE", bonus_amount: "", min_wage: "", other_payable: "", other_payable_label: "", other_recovery: "", other_recovery_label: "" });
  const [res, setRes] = useState<any>(null), [err, setErr] = useState("");
  const set = (k: string) => (e: any) => { setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }); setRes(null); };
  const body = () => ({ ...f, employee_id: f.employee_id });
  return (
    <Modal wide title="Full and final settlement" sub="Preview first. Saving sets the leaving date; the last month's salary is paid through that month's payroll." onClose={onClose}>
      <div className="grid">
        <Field label="Person"><select value={f.employee_id} onChange={set("employee_id")}><option value="">Choose…</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>
        <Field label="Last working day"><input type="date" value={f.last_day} onChange={set("last_day")} /></Field>
        <Field label="Reason"><select value={f.reason} onChange={set("reason")}>{REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Leave days to encash"><input inputMode="decimal" value={f.leave_days} onChange={set("leave_days")} /></Field>
        <Field label="Notice days not served"><input inputMode="decimal" value={f.notice_shortfall_days} onChange={set("notice_shortfall_days")} /></Field>
        <Field label="Waive notice recovery"><label className="check"><input type="checkbox" checked={f.waive_notice} onChange={set("waive_notice")} /> Waive</label></Field>
        <Field label="Bonus"><select value={f.bonus_mode} onChange={set("bonus_mode")}><option value="NONE">None / enter amount</option><option value="STATUTORY">Statutory bonus, pro rata</option></select></Field>
        {f.bonus_mode === "STATUTORY"
          ? <Field label="Minimum wage, if above Rs 7,000 (Rs)"><input inputMode="decimal" value={f.min_wage} onChange={set("min_wage")} /></Field>
          : <Field label="Bonus / incentive due (Rs)"><input inputMode="decimal" value={f.bonus_amount} onChange={set("bonus_amount")} /></Field>}
        <Field label="Other amount payable (Rs)"><input inputMode="decimal" value={f.other_payable} onChange={set("other_payable")} /></Field>
        <Field label="Described as"><input value={f.other_payable_label} onChange={set("other_payable_label")} /></Field>
        <Field label="Other recovery (Rs)"><input inputMode="decimal" value={f.other_recovery} onChange={set("other_recovery")} /></Field>
        <Field label="Described as"><input value={f.other_recovery_label} onChange={set("other_recovery_label")} /></Field>
      </div>
      {err && <div className="note err">{err}</div>}
      {res && <div className="panel" style={{ marginTop: 12 }}>
        <p><b>{res.name}</b> · service {res.service.years} yr {res.service.months} mo {res.service.days} d · monthly gross Rs {rs(res.monthly_gross)} · wages Rs {rs(res.wages)}</p>
        <table><tbody>{res.items.map((i: any, k: number) => <tr key={k}><td>{i.label}<div className="small muted">{i.basis}</div></td><td className="num">{rs(i.amount)}</td></tr>)}
          <tr><td><b>Net settlement</b></td><td className="num"><b>{rs(res.net)}</b></td></tr></tbody></table>
        <ul className="small">{res.notes.map((n: string, k: number) => <li key={k}>{n}</li>)}</ul>
      </div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button disabled={!f.employee_id} onClick={async () => { setErr(""); try { setRes(await api("/api/fnf/preview", { body: body() })); } catch (e) { setErr(errText(e)); } }}>Preview</button>
        <button className="primary" disabled={!res} onClick={async () => {
          if (!(await ask(`Save this settlement and set ${res.name}'s last day as ${dmy(res.last_day)}?`, { confirmLabel: "Save settlement" }))) return;
          try { await api("/api/fnf", { body: body() }); onSaved(); } catch (e) { setErr(errText(e)); }
        }}>Save settlement</button></div>
    </Modal>
  );
}

function ArrearsModal({ emps, onClose, onSaved }: { emps: any[]; onClose: () => void; onSaved: (a: any) => void }) {
  const [f, setF] = useState<any>({ employee_id: "", effective_from: "", monthly_ctc: "" });
  const [res, setRes] = useState<any>(null), [err, setErr] = useState("");
  const set = (k: string) => (e: any) => { setF({ ...f, [k]: e.target.value }); setRes(null); };
  const body = () => ({ ...f, effective_from: f.effective_from ? f.effective_from + "-01" : "" });
  return (
    <Modal wide title="Arrears on a back-dated revision" sub="The difference for each finalised month is paid in the next payroll; the new CTC applies from that month." onClose={onClose}>
      <div className="grid">
        <Field label="Person"><select value={f.employee_id} onChange={set("employee_id")}><option value="">Choose…</option>{emps.map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>
        <Field label="Revision effective from"><input type="month" value={f.effective_from} onChange={set("effective_from")} /></Field>
        <Field label="Revised monthly CTC (Rs)"><input inputMode="decimal" value={f.monthly_ctc} onChange={set("monthly_ctc")} /></Field>
      </div>
      {err && <div className="note err">{err}</div>}
      {res && <div className="panel" style={{ marginTop: 12 }}>
        <table><thead><tr><th>Month</th><th className="num">Old CTC</th><th className="num">Paid days</th><th className="num">Gross difference</th><th className="num">PF wages difference</th></tr></thead>
          <tbody>{res.months.map((m: any) => <tr key={m.month}><td>{monthLabel(m.month + "-01")}</td><td className="num">{rs(m.old_ctc)}</td><td className="num">{m.paid_days}/{m.calendar_days}</td><td className="num">{rs(m.gross_diff)}</td><td className="num">{rs(m.pf_wages_diff)}</td></tr>)}
            <tr><td colSpan={3}><b>Arrears paid in {monthLabel(res.pay_month + "-01")}</b></td><td className="num"><b>{rs(res.total)}</b></td><td className="num">{rs(res.pf_base)}</td></tr></tbody></table>
        <p className="small muted">{res.note}</p>
      </div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button disabled={!f.employee_id || !f.effective_from} onClick={async () => { setErr(""); try { setRes(await api("/api/arrears/preview", { body: body() })); } catch (e) { setErr(errText(e)); } }}>Preview</button>
        <button className="primary" disabled={!res} onClick={async () => { try { onSaved(await api("/api/arrears/apply", { body: body() })); } catch (e) { setErr(errText(e)); } }}>Add to payroll</button></div>
    </Modal>
  );
}
