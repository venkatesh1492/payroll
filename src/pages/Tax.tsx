import { useState } from "react";
import { api, dmy, download, monthLabel, rs } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export default function TaxPage() {
  const { isAdmin, toast } = useApp();
  const [month, setMonth] = useState("");
  const cmp = useLoad<any>(() => api("/api/tax/comparison" + (month ? `?month=${month}` : "")), [month]);
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const [edit, setEdit] = useState<any>(null);
  const [open, setOpen] = useState<any>(null);
  const subs = useLoad<any[]>(() => api("/api/tax/submissions"));
  const m = cmp.data?.month || "";
  return (
    <>
      <div className="head"><div><h1>Salary TDS</h1>
        <p>Tax on salary is worked out on the projected income for the whole tax year, less TDS already deducted, spread over the months left. Each person's regime, declarations and figures before this app are set here.</p></div></div>
      <div className="grid" style={{ marginBottom: 12, alignItems: "end" }}>
        <Field label="Month"><input type="month" value={month || m} onChange={(e) => setMonth(e.target.value)} /></Field>
        {isAdmin && <div><button onClick={async () => { toast("Preparing file…"); try { await download(`/api/reports/tax-computations.zip?month=${m}`); toast("File ready"); } catch (e) { toast(errText(e), true); } }}>All computations (ZIP)</button></div>}
      </div>
      {(subs.data || []).filter((x) => x.status === "PENDING").length > 0 && <div className="panel" style={{ marginBottom: 16 }}>
        <h3>Declarations sent from the portal</h3>
        <p className="small muted">Check the proofs, then accept to use the declaration for TDS. Accepting replaces the person's regime and declarations.</p>
        <div className="tablewrap"><table><thead><tr><th>Person</th><th>Sent</th><th>Regime</th><th className="num">80C</th><th className="num">80D</th><th className="num">Rent</th><th className="num">Home loan</th><th className="num">Previous employer</th><th></th></tr></thead>
          <tbody>{(subs.data || []).filter((x) => x.status === "PENDING").map((x) => <tr key={x.id}><td>{x.emp_code} {x.name}</td><td>{dmy(x.submitted_at)}</td><td>{x.regime === "OLD" ? "Old" : "New"}</td>
            <td className="num">{rs(x.decl.c80)}</td><td className="num">{rs(x.decl.d80)}</td><td className="num">{rs(x.decl.rent_paid_annual)}</td><td className="num">{rs(x.decl.home_loan_interest)}</td>
            <td className="num">{rs(x.decl.prev_employer_income)} / TDS {rs(x.decl.prev_employer_tds)}</td>
            <td>{isAdmin && <button onClick={async () => { try { await api(`/api/tax/submissions/${x.id}/accept`, { body: {} }); subs.reload(); cmp.reload(); emps.reload(); toast("Accepted"); } catch (e) { toast(errText(e), true); } }}>Accept</button>}</td></tr>)}</tbody></table></div>
      </div>}
      {cmp.error && <div className="note err">{cmp.error}</div>}
      <div className="tablewrap"><table>
        <thead><tr><th>Code</th><th>Name</th><th>Regime</th><th className="num">Projected salary</th><th className="num">Tax (chosen)</th><th className="num">Tax (other regime)</th>
          <th className="num">TDS so far</th><th className="num">TDS this month</th><th>Opening figures</th><th></th></tr></thead>
        <tbody>
          {(cmp.data?.rows || []).map((r: any) => {
            const better = r.other_tax < r.chosen_tax;
            return (
              <tr key={r.employee_id}>
                <td>{r.emp_code}</td><td>{r.name}</td><td>{r.regime === "OLD" ? "Old" : "New"}</td>
                <td className="num">{rs(r.projected_gross)}</td><td className="num"><b>{rs(r.chosen_tax)}</b></td>
                <td className="num">{better ? <span className="err-text" title="The other regime gives lower tax">{rs(r.other_tax)}</span> : rs(r.other_tax)}</td>
                <td className="num">{rs(r.tds_before)}</td><td className="num"><b>{rs(r.tds_this_month)}</b></td>
                <td>{r.has_opening ? <span className="tag ok">Entered</span> : <span className="tag">Not entered</span>}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {isAdmin && <button onClick={() => setEdit((emps.data || []).find((e) => e.id === r.employee_id))}>Declarations</button>}{" "}
                  <button className="ghost" onClick={async () => { try { await download(`/api/reports/tax-computation.pdf?employee_id=${r.employee_id}&month=${m}`); } catch (e) { toast(errText(e), true); } }}>Computation PDF</button>
                </td>
              </tr>
            );
          })}
          {cmp.data && !cmp.data.rows.length && <tr><td colSpan={10} className="muted">No salaried employee is in service in {monthLabel(m + "-01")}. Consultants, partners and articles are not on salary TDS.</td></tr>}
        </tbody>
      </table></div>
      <p className="small muted">{cmp.data?.note} Opening figures matter: without salary and TDS paid earlier in the year, the projection understates tax. The regime chosen by the employee for TDS can be changed when filing the return.</p>
      <h2 style={{ marginTop: 28 }}>Consultants and partners</h2>
      <p className="small muted">TDS starts once the year's payments cross the threshold (professional fees Rs 50,000; partner remuneration Rs 20,000; both editable in Settings), and then covers the whole amount paid in the year. Enter what was paid before this app so the threshold is counted correctly.</p>
      <div className="tablewrap"><table>
        <thead><tr><th>Code</th><th>Name</th><th>Type</th><th className="num">Rate</th><th>Mode</th><th className="num">Paid before app</th><th className="num">TDS before app</th>{isAdmin && <th></th>}</tr></thead>
        <tbody>{(emps.data || []).filter((e) => (e.category === "PROFESSIONAL" || e.category === "PARTNER") && e.status !== "EXITED").map((e) => (
          <tr key={e.id}><td>{e.emp_code}</td><td>{e.name}</td><td>{e.category === "PARTNER" ? "Partner" : "Consultant"}</td><td className="num">{e.tds_rate ? e.tds_rate + "%" : "–"}</td>
            <td>{!e.tds_rate ? "No TDS" : e.tds_mode === "FORM149" ? "Not deducted; Form 149" : "Deduct"}</td>
            <td className="num">{rs(e.ytd_opening?.gross || 0)}</td><td className="num">{rs(e.ytd_opening?.tds || 0)}</td>
            {isAdmin && <td><button onClick={() => setOpen(e)}>Opening figures</button></td>}</tr>
        ))}</tbody>
      </table></div>
      {open && <OpeningEdit emp={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); emps.reload(); cmp.reload(); toast("Saved"); }} />}
      {edit && <TaxEdit emp={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); cmp.reload(); emps.reload(); toast("Saved"); }} />}
    </>
  );
}

function TaxEdit({ emp, onClose, onSaved }: { emp: any; onClose: () => void; onSaved: () => void }) {
  const d = emp.tax_decl || {}, o = emp.ytd_opening || {};
  const fy = (() => { const t = new Date(); const y = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1; return `${y}-04-01`; })();
  const [regime, setRegime] = useState(emp.tax_regime || "NEW");
  const [decl, setDecl] = useState<any>({ metro: d.metro !== false, rent_paid_annual: d.rent_paid_annual || "", c80: d.c80 || "", d80: d.d80 || "", home_loan_interest: d.home_loan_interest || "", other_deductions: d.other_deductions || "", prev_employer_income: d.prev_employer_income || "", prev_employer_tds: d.prev_employer_tds || "" });
  const [op, setOp] = useState<any>({ fy: o.fy || fy, gross: o.gross || "", tds: o.tds || "", pt: o.pt || "", basic_da: o.basic_da || "", hra: o.hra || "" });
  const [err, setErr] = useState("");
  const D = (k: string) => (e: any) => setDecl({ ...decl, [k]: e.target.value });
  const O = (k: string) => (e: any) => setOp({ ...op, [k]: e.target.value });
  return (
    <Modal wide title={`Salary TDS: ${emp.name}`} sub="Old-regime deductions are used only if the old regime is chosen." onClose={onClose}>
      <div className="grid">
        <Field label="Regime for TDS"><select value={regime} onChange={(e) => setRegime(e.target.value)}><option value="NEW">New regime (default)</option><option value="OLD">Old regime (employee opted)</option></select></Field>
        <Field label="Lives in a metro city" hint="Chennai counts as metro for HRA (50%)"><select value={decl.metro ? "Y" : "N"} onChange={(e) => setDecl({ ...decl, metro: e.target.value === "Y" })}><option value="Y">Yes</option><option value="N">No</option></select></Field>
      </div>
      <h3>Declarations for the year (old regime)</h3>
      <div className="grid">
        <Field label="Rent paid in the year (₹)"><input inputMode="decimal" value={decl.rent_paid_annual} onChange={D("rent_paid_annual")} /></Field>
        <Field label="Section 80C type investments (₹)" hint="Capped at ₹1,50,000"><input inputMode="decimal" value={decl.c80} onChange={D("c80")} /></Field>
        <Field label="Health insurance, 80D type (₹)"><input inputMode="decimal" value={decl.d80} onChange={D("d80")} /></Field>
        <Field label="Home loan interest, self-occupied (₹)" hint="Capped at ₹2,00,000"><input inputMode="decimal" value={decl.home_loan_interest} onChange={D("home_loan_interest")} /></Field>
        <Field label="Other deductions (₹)"><input inputMode="decimal" value={decl.other_deductions} onChange={D("other_deductions")} /></Field>
      </div>
      <h3>Previous employer this year (both regimes)</h3>
      <div className="grid">
        <Field label="Salary from previous employer (₹)"><input inputMode="decimal" value={decl.prev_employer_income} onChange={D("prev_employer_income")} /></Field>
        <Field label="TDS by previous employer (₹)"><input inputMode="decimal" value={decl.prev_employer_tds} onChange={D("prev_employer_tds")} /></Field>
      </div>
      <h3>Paid by the firm this year before using this app</h3>
      <div className="grid">
        <Field label="Tax year starting"><input type="date" value={op.fy} onChange={O("fy")} /></Field>
        <Field label="Gross salary (₹)"><input inputMode="decimal" value={op.gross} onChange={O("gross")} /></Field>
        <Field label="TDS deducted (₹)"><input inputMode="decimal" value={op.tds} onChange={O("tds")} /></Field>
        <Field label="Professional tax (₹)"><input inputMode="decimal" value={op.pt} onChange={O("pt")} /></Field>
        <Field label="Basic + DA (₹)" hint="For the HRA exemption"><input inputMode="decimal" value={op.basic_da} onChange={O("basic_da")} /></Field>
        <Field label="HRA received (₹)"><input inputMode="decimal" value={op.hra} onChange={O("hra")} /></Field>
      </div>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        try { await api(`/api/employees/${emp.id}/tax`, { method: "PUT", body: { tax_regime: regime, tax_decl: decl, ytd_opening: op.gross || op.tds ? op : null } }); onSaved(); } catch (e) { setErr(errText(e)); }
      }}>Save</button></div>
    </Modal>
  );
}

function OpeningEdit({ emp, onClose, onSaved }: { emp: any; onClose: () => void; onSaved: () => void }) {
  const o = emp.ytd_opening || {};
  const fy = (() => { const t = new Date(); const y = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1; return `${y}-04-01`; })();
  const [f, setF] = useState<any>({ fy: o.fy || fy, gross: o.gross || "", tds: o.tds || "" });
  const [err, setErr] = useState("");
  return (
    <Modal title={`Paid before the app: ${emp.name}`} onClose={onClose}>
      <div className="grid">
        <Field label="Tax year starting"><input type="date" value={f.fy} onChange={(e) => setF({ ...f, fy: e.target.value })} /></Field>
        <Field label="Amount paid this year (Rs)"><input inputMode="decimal" value={f.gross} onChange={(e) => setF({ ...f, gross: e.target.value })} /></Field>
        <Field label="TDS deducted on it (Rs)"><input inputMode="decimal" value={f.tds} onChange={(e) => setF({ ...f, tds: e.target.value })} /></Field>
      </div>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        try { await api(`/api/employees/${emp.id}/tax`, { method: "PUT", body: { tax_regime: emp.tax_regime, tax_decl: emp.tax_decl, ytd_opening: f } }); onSaved(); } catch (e) { setErr(errText(e)); }
      }}>Save</button></div>
    </Modal>
  );
}
