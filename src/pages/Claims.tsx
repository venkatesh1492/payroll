import { useState } from "react";
import { api, dmy, download, monthLabel, rs } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";
import { readFile } from "./Portal";

const TAG: Record<string, string> = { APPROVED: "ok", REJECTED: "err", PENDING: "warn" };

export default function ClaimsPage() {
  const { isAdmin, toast, ask } = useApp();
  const claims = useLoad<any[]>(() => api("/api/claims"));
  const [filter, setFilter] = useState("PENDING");
  const [decide, setDecide] = useState<any>(null), [add, setAdd] = useState(false), [edit, setEdit] = useState<any>(null);
  const rows = (claims.data || []).filter((c) => filter === "ALL" || c.status === filter);
  const pendingTotal = (claims.data || []).filter((c) => c.status === "PENDING").reduce((s, c) => s + Number(c.amount), 0);
  return (
    <>
      <div className="head"><div><h1>Expense claims</h1>
        <p>Claims sent from the employee portal (or added here). Approved claims are paid with the next payroll as a reimbursement: added to net pay, not to salary, so no PF, ESI, PT or TDS.</p></div>
        {isAdmin && <button className="primary" onClick={() => setAdd(true)}>Add a claim</button>}</div>
      <div className="btnrow" style={{ marginBottom: 12 }}>
        {["PENDING", "APPROVED", "REJECTED", "ALL"].map((f) => <button key={f} className={filter === f ? "primary" : ""} onClick={() => setFilter(f)}>{f === "ALL" ? "All" : f[0] + f.slice(1).toLowerCase()}</button>)}
        <span className="muted small" style={{ alignSelf: "center" }}>Pending: Rs {rs(pendingTotal)}</span>
      </div>
      {claims.error && <div className="note err">{claims.error}</div>}
      <div className="tablewrap"><table>
        <thead><tr><th>Submitted</th><th>Person</th><th>Date</th><th>Category</th><th>Description</th><th className="num">Claimed</th><th className="num">Approved</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{dmy(c.submitted_at)}</td><td>{c.emp_code} {c.name}</td><td>{dmy(c.date)}</td><td>{c.category}</td><td>{c.description}</td>
              <td className="num">{rs(c.amount)}</td><td className="num">{c.status === "APPROVED" ? rs(c.approved_amount) : "–"}</td>
              <td><span className={`tag ${TAG[c.status] || ""}`}>{c.status === "APPROVED" ? (c.paid ? "Paid" : "Approved") : c.status[0] + c.status.slice(1).toLowerCase()}</span>
                {c.status === "APPROVED" && <div className="small muted">{c.paid ? "In" : "With"} {monthLabel(c.pay_month + "-01")} payroll</div>}
                {c.decision_note && <div className="small muted">{c.decision_note}</div>}</td>
              <td style={{ whiteSpace: "nowrap" }}>
                {c.has_receipt && <button className="ghost" onClick={async () => { try { await download(`/api/claims/${c.id}/receipt`); } catch (e) { toast(errText(e), true); } }}>Receipt</button>}{" "}
                {isAdmin && c.status === "PENDING" && <button onClick={() => setDecide(c)}>Decide</button>}{" "}
                {isAdmin && !c.paid && <button className="ghost" onClick={() => setEdit(c)}>Edit</button>}
                {isAdmin && c.status !== "PENDING" && !c.paid && <button className="ghost" onClick={async () => {
                  if (!(await ask("Move this claim back to pending?"))) return;
                  try { await api(`/api/claims/${c.id}/decide`, { body: { decision: "UNDO" } }); claims.reload(); } catch (e) { toast(errText(e), true); }
                }}>Undo</button>}
              </td>
            </tr>
          ))}
          {claims.data && !rows.length && <tr><td colSpan={9} className="muted">No claims here.</td></tr>}
        </tbody>
      </table></div>
      {decide && <Decide c={decide} onClose={() => setDecide(null)} onDone={() => { setDecide(null); claims.reload(); toast("Saved"); }} />}
      {edit && <AddClaim claim={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); claims.reload(); toast("Claim updated"); }} />}
      {add && <AddClaim onClose={() => setAdd(false)} onDone={() => { setAdd(false); claims.reload(); toast("Claim added"); }} />}
    </>
  );
}

function Decide({ c, onClose, onDone }: { c: any; onClose: () => void; onDone: () => void }) {
  const [amt, setAmt] = useState(String(c.amount)), [note, setNote] = useState("");
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  const go = async (decision: string) => {
    setErrs({}); setErr("");
    try { await api(`/api/claims/${c.id}/decide`, { body: { decision, approved_amount: amt, note } }); onDone(); }
    catch (x: any) { if (x?.fields) setErrs(x.fields); else setErr(errText(x)); }
  };
  return (
    <Modal title={`Claim from ${c.name}`} sub={`${c.category}, ${dmy(c.date)}: ${c.description}. Claimed Rs ${rs(c.amount)}.`} onClose={onClose}>
      <div className="grid">
        <Field label="Amount to approve (Rs)" error={errs.approved_amount}><input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
      </div>
      <Field label="Note to the employee" error={errs.note} hint="Required when rejecting"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="danger" onClick={() => go("REJECT")}>Reject</button><button className="primary" onClick={() => go("APPROVE")}>Approve</button></div>
    </Modal>
  );
}

function AddClaim({ onClose, onDone, claim }: { onClose: () => void; onDone: () => void; claim?: any }) {
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const set = useLoad<any>(() => api("/api/settings"));
  const [f, setF] = useState<any>(claim ? { employee_id: claim.employee_id, date: claim.date, amount: String(claim.amount), category: claim.category, description: claim.description,
    approved_amount: claim.status === "APPROVED" ? String(claim.approved_amount) : undefined } : { employee_id: "", date: "", amount: "", category: "", description: "" });
  const [file, setFile] = useState<File | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  return (
    <Modal title={claim ? `Edit claim from ${claim.name}` : "Add a claim"} sub={claim ? "Changes are recorded in the audit log." : "For someone without a portal login. It starts as pending."} onClose={onClose}>
      <div className="grid">
        {!claim && <Field label="Person" error={errs.employee_id}><select value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">Choose…</option>
          {(emps.data || []).filter((e) => e.status !== "EXITED").map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></Field>}
        <Field label="Date" error={errs.date}><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Amount (Rs)" error={errs.amount}><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Category" error={errs.category}><input list="claimcats" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Choose or type" />
          <datalist id="claimcats">{(set.data?.settings?.claims?.categories || []).map((c: string) => <option key={c}>{c}</option>)}</datalist></Field>
        {claim?.status === "APPROVED" && <Field label="Approved amount (Rs)"><input inputMode="decimal" value={f.approved_amount} onChange={(e) => setF({ ...f, approved_amount: e.target.value })} /></Field>}
      </div>
      <Field label="Description" error={errs.description}><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label={claim?.has_receipt ? "Replace receipt" : "Receipt"} error={errs.file}><input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} /></Field>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.employee_id} onClick={async () => {
        setErrs({}); setErr("");
        try {
          if (claim) await api(`/api/claims/${claim.id}`, { method: "PUT", body: { ...f, receipt: file ? await readFile(file) : undefined } });
          else await api("/api/claims", { body: { ...f, receipt: file ? await readFile(file) : null } });
          onDone();
        }
        catch (x: any) { if (x?.fields) setErrs(x.fields); else setErr(errText(x)); }
      }}>{claim ? "Save" : "Add claim"}</button></div>
    </Modal>
  );
}
