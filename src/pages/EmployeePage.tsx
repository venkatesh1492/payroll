import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, dmy, rs, thisMonth } from "../api";
import EmployeeForm from "../components/EmployeeForm";
import { ProbationDialog } from "../components/ProbationPrompt";
import { CATEGORY_LABEL, errText, Field, Modal, useApp, useLoad } from "../ui";
import { Documents, Letters, PortalLogin } from "../components/PersonExtras";

export default function EmployeePage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { isAdmin, toast, ask } = useApp();
  const { data: e, error, reload, setData } = useLoad<any>(() => api(`/api/employees/${id}`), [id]);
  const [tab, setTab] = useState("details");
  const [edit, setEdit] = useState(false);
  const [decide, setDecide] = useState(false);
  const [secret, setSecret] = useState<any>(null);
  if (error) return <div className="note err">{error}</div>;
  if (!e) return null;
  const tabs = [["details", "Details"], ["salary", e.category === "EMPLOYEE" ? "Salary" : "Fee / stipend"], ["onboarding", `Onboarding ${e.onboarding_done}/${e.onboarding_total}`]];
  if (e.category === "EMPLOYEE") tabs.push(["probation", "Probation"]);
  tabs.push(["balances", "Opening balances"], ["letters", "Letters"], ["documents", "Documents"]);
  if (isAdmin) tabs.push(["portal", "Portal login"]);

  return (
    <>
      <div className="head">
        <div>
          <h1>{e.name}</h1>
          <p>{e.emp_code}, {CATEGORY_LABEL[e.category]}{e.designation ? `, ${e.designation}` : ""}. Joined {dmy(e.doj)}{e.dol ? `, left ${dmy(e.dol)}` : ""}.</p>
        </div>
        <div className="row">
          <button onClick={() => nav("/people")}>Back to people</button>
          <button className="primary" onClick={() => setEdit(true)}>Edit details</button>
        </div>
      </div>
      {e.missing.length > 0 && <div className="note err">Payroll will block this person until these are filled: {e.missing.join(", ")}.</div>}
      {e.status === "REVIEW DUE" && <div className="note warn">Probation ended on {dmy(e.probation_end)}. {isAdmin ? <button onClick={() => setDecide(true)}>Decide now</button> : "An Admin must confirm before payroll."}</div>}

      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>

      {tab === "details" && (
        <dl className="kv">
          <dt>Department</dt><dd>{e.department || "–"}</dd>
          <dt>Email / phone</dt><dd>{e.email || "–"} / {e.phone || "–"}</dd>
          <dt>PAN</dt><dd>{e.pan || "–"}</dd>
          {e.category === "EMPLOYEE" && <><dt>Aadhaar</dt><dd>{secret ? secret.aadhaar || "–" : e.aadhaar_masked || "–"}</dd></>}
          <dt>Bank</dt><dd>{e.bank_name || "–"}, {secret ? secret.bank_account : e.bank_account_masked || "–"}, {e.ifsc || "–"}</dd>
          {e.category === "EMPLOYEE" && <><dt>PF</dt><dd>{e.pf_member === null ? <span className="tag err">Not chosen</span> : e.pf_member ? `Member${e.pf_on_full_wages ? ", on full wages" : ""}` : "Excluded"}; UAN {e.uan || "–"}</dd>
            <dt>ESI IP</dt><dd>{e.esi_ip || "–"}</dd></>}
          {(e.category === "PROFESSIONAL" || e.category === "PARTNER") && <><dt>TDS</dt><dd>{e.tds_rate === null ? <span className="tag err">Not chosen</span> : e.tds_rate === 0 ? "Not liable" : e.tds_mode === "FORM149" ? `${e.tds_rate}%, not deducted (Form 149 at year end)` : `${e.tds_rate}%, deducted monthly`}</dd></>}
          {e.category === "ARTICLE" && <><dt>Articleship</dt><dd>{e.article_course || "–"}, from {dmy(e.article_start)}</dd></>}
          {isAdmin && !secret && <><dt></dt><dd><button onClick={async () => { try { setSecret(await api(`/api/employees/${e.id}/sensitive`)); } catch (x) { toast(errText(x), true); } }}>Show full account and Aadhaar numbers</button> <span className="small muted">This is recorded in the audit log.</span></dd></>}
        </dl>
      )}

      {tab === "salary" && <SalaryTab e={e} onChange={setData} />}
      {tab === "onboarding" && <Onboarding e={e} reload={reload} />}
      {tab === "probation" && (
        <div>
          <dl className="kv"><dt>Probation ends</dt><dd>{dmy(e.probation_end)}</dd>
            <dt>Decision</dt><dd>{e.probation_review ? <>
              {{ UNCHANGED: "Salary unchanged", REVISION: `Revised to ₹${rs(e.probation_review.new_ctc)} from ${dmy(e.probation_review.revision_effective)}`, DIFFERENTIAL: `Differential ₹${rs(e.probation_review.differential_amount)} paid in ${dmy(e.probation_review.differential_month).slice(3)}` }[e.probation_review.decision as string]}
              {e.probation_review.remarks ? `. ${e.probation_review.remarks}` : ""}</> : "Not decided yet"}</dd></dl>
          {isAdmin && !e.probation_review && <button className="primary" style={{ marginTop: 12 }} onClick={() => setDecide(true)}>Confirm probation</button>}
          {isAdmin && e.probation_review && <button className="danger" style={{ marginTop: 12 }} onClick={async () => {
            if (!(await ask("Undo this probation decision? A revision created by it will be removed.", { confirmLabel: "Undo decision", danger: true }))) return;
            try { await api(`/api/employees/${e.id}/probation`, { method: "DELETE" }); toast("Decision undone"); reload(); } catch (x) { toast(errText(x), true); }
          }}>Undo decision</button>}
        </div>
      )}
      {tab === "balances" && <Balances e={e} />}
      {tab === "letters" && <Letters e={e} />}
      {tab === "documents" && <Documents e={e} />}
      {tab === "portal" && <PortalLogin e={e} />}

      {edit && <Modal title={`Edit ${e.name}`} wide onClose={() => setEdit(false)}><EmployeeForm initial={e} onCancel={() => setEdit(false)} onSaved={(x) => { setEdit(false); setData(x); }} /></Modal>}
      {decide && <ProbationDialog emp={{ ...e, days_left: 0, current_ctc: e.current_ctc }} onDone={() => { setDecide(false); reload(); }} onLater={() => setDecide(false)} />}
    </>
  );
}

function SalaryTab({ e, onChange }: { e: any; onChange: (x: any) => void }) {
  const { isAdmin, toast, ask } = useApp();
  const [month, setMonth] = useState(thisMonth());
  const [ctc, setCtc] = useState("");
  const [reason, setReason] = useState("");
  const [joinEdit, setJoinEdit] = useState<string | null>(null);
  const { data: pv } = useLoad<any>(() => api("/api/structure/preview", { body: { monthly_ctc: e.current_ctc || 0, category: e.category, pf_member: e.pf_member !== false, pf_on_full_wages: e.pf_on_full_wages } }), [e.current_ctc]);
  return (
    <>
      <section className="block">
        <h2>Revision history</h2>
        <div className="tablewrap"><table><thead><tr><th>Effective from</th><th className="num">Monthly amount</th><th>Reason</th>{isAdmin && <th></th>}</tr></thead><tbody>
          {e.revisions.map((r: any) => <tr key={r.id}><td>{dmy(r.effective_from)}</td><td className="num">{rs(r.monthly_ctc)}</td><td>{r.reason}</td>
            {isAdmin && <td>{r.reason === "On joining" && <button className="ghost" onClick={() => setJoinEdit(String(r.monthly_ctc))}>Edit</button>}{r.reason !== "On joining" && <button className="ghost danger" onClick={async () => {
              if (!(await ask("Delete this revision?", { confirmLabel: "Delete revision", danger: true }))) return;
              try { await api(`/api/employees/${e.id}/revisions/${r.id}`, { method: "DELETE" }); onChange(await api(`/api/employees/${e.id}`)); } catch (x) { toast(errText(x), true); }
            }}>Delete</button>}</td>}</tr>)}
        </tbody></table></div>
      </section>
      {joinEdit !== null && (
        <Modal title="Edit joining CTC" sub="Allowed only while no month from the joining date is finalised." onClose={() => setJoinEdit(null)}>
          <Field label="Monthly amount on joining (₹)"><input inputMode="decimal" value={joinEdit} onChange={(x) => setJoinEdit(x.target.value)} /></Field>
          <div className="actions"><button onClick={() => setJoinEdit(null)}>Cancel</button><button className="primary" onClick={async () => {
            try { onChange(await api(`/api/employees/${e.id}/joining-ctc`, { method: "PUT", body: { monthly_ctc: joinEdit } })); setJoinEdit(null); toast("Joining CTC updated"); }
            catch (x) { toast(errText(x), true); }
          }}>Save</button></div>
        </Modal>
      )}
      {isAdmin && (
        <section className="block">
          <h2>Add a revision</h2>
          <p className="small muted">A revision applies from the 1st of a month. Pay any part-month difference as arrears in the payroll grid.</p>
          <div className="grid">
            <Field label="Effective month"><input type="month" value={month} onChange={(x) => setMonth(x.target.value)} /></Field>
            <Field label="New monthly amount (₹)"><input inputMode="decimal" value={ctc} onChange={(x) => setCtc(x.target.value)} /></Field>
            <Field label="Reason"><input value={reason} onChange={(x) => setReason(x.target.value)} placeholder="e.g. Annual increment" /></Field>
          </div>
          <button className="primary" style={{ marginTop: 12 }} onClick={async () => {
            try { onChange(await api(`/api/employees/${e.id}/revisions`, { body: { effective_from: month + "-01", monthly_ctc: ctc, reason } })); toast("Revision added"); setCtc(""); setReason(""); }
            catch (x) { toast(errText(x), true); }
          }}>Add revision</button>
        </section>
      )}
      {pv && e.category === "EMPLOYEE" && (
        <section className="block">
          <h2>Current structure (full month)</h2>
          <div className="tablewrap" style={{ maxWidth: 520 }}><table><tbody>
            {Object.entries(pv.components).filter(([, v]) => v).map(([k, v]) => <tr key={k}><td>{k.replace("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())}</td><td className="num">{rs(v)}</td></tr>)}
            <tr><td><b>Gross</b></td><td className="num"><b>{rs(pv.gross)}</b></td></tr>
            <tr><td>Employer PF / ESI</td><td className="num">{rs(pv.employer_pf)} / {rs(pv.employer_esi)}</td></tr>
          </tbody></table></div>
        </section>
      )}
    </>
  );
}

function Onboarding({ e, reload }: { e: any; reload: () => void }) {
  const { toast } = useApp();
  return (
    <div className="tablewrap" style={{ maxWidth: 640 }}><table><tbody>
      {e.onboarding.map((o: any) => (
        <tr key={o.id}><td style={{ width: 36 }}>
          <input type="checkbox" aria-label={o.label} checked={o.done} onChange={async (x) => {
            try { await api(`/api/employees/${e.id}/onboarding/${o.id}`, { method: "PUT", body: { done: x.target.checked } }); reload(); } catch (y) { toast(errText(y), true); }
          }} /></td>
          <td>{o.label}</td><td className="small muted">{o.done ? `Done ${dmy(o.done_at)}` : ""}</td></tr>
      ))}
    </tbody></table></div>
  );
}

function Balances({ e }: { e: any }) {
  const { isAdmin, toast } = useApp();
  const { data, reload } = useLoad<any[]>(() => api(`/api/adjustments?employee_id=${e.id}`), [e.id]);
  const y = new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1;
  const [f, setF] = useState({ kind: "LEAVE", fy: String(y), quantity: "", note: "" });
  return (
    <>
      <p className="muted" style={{ maxWidth: "75ch" }}>Use this when you start using the app partway through a year: record leave days already available, or compensatory minutes already earned. Leave entitlement itself is calculated automatically.</p>
      <div className="tablewrap" style={{ maxWidth: 700, marginBottom: 18 }}><table><thead><tr><th>Type</th><th>Financial year</th><th className="num">Quantity</th><th>Note</th></tr></thead><tbody>
        {(data || []).map((a) => <tr key={a.id}><td>{({ LEAVE: "Leave (days)", COMP: "Comp (minutes)", PT_PAID: "PT already deducted (Rs)", PT_GROSS: "PT-able pay already paid (Rs)" } as any)[a.kind] || a.kind}</td><td>{a.kind.startsWith("PT") ? `Half-year from ${a.fy_start.split("-").reverse().join("-")}` : `${a.fy_start.slice(0, 4)}-${String(Number(a.fy_start.slice(0, 4)) + 1).slice(2)}`}</td><td className="num">{a.quantity}</td><td>{a.note}</td></tr>)}
        {data?.length === 0 && <tr><td colSpan={4} className="muted">No adjustments.</td></tr>}
      </tbody></table></div>
      {isAdmin && (
        <div className="grid" style={{ maxWidth: 900 }}>
          <Field label="Type"><select value={f.kind} onChange={(x) => setF({ ...f, kind: x.target.value })}><option value="LEAVE">Leave days</option><option value="COMP">Compensatory minutes</option></select></Field>
          <Field label="Financial year starting April"><input value={f.fy} onChange={(x) => setF({ ...f, fy: x.target.value })} /></Field>
          <Field label="Quantity (+ or −)"><input inputMode="decimal" value={f.quantity} onChange={(x) => setF({ ...f, quantity: x.target.value })} /></Field>
          <Field label="Note"><input value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} placeholder="e.g. Opening balance at go-live" /></Field>
          <div><button className="primary" onClick={async () => {
            try { await api("/api/adjustments", { body: { employee_id: e.id, kind: f.kind, fy_start: `${f.fy}-04-01`, quantity: f.quantity, note: f.note } }); toast("Adjustment recorded"); reload(); setF({ ...f, quantity: "", note: "" }); }
            catch (x) { toast(errText(x), true); }
          }}>Record adjustment</button></div>
        </div>
      )}
    </>
  );
}
