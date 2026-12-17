import { useEffect, useState } from "react";
import { api, ApiError, rs } from "../api";
import { errText, Field, useApp } from "../ui";

const blank = { attendo_id: "",
  emp_code: "", name: "", category: "EMPLOYEE", doj: "", dol: "", department: "", designation: "", email: "", phone: "",
  bank_name: "", bank_account: "", ifsc: "", pan: "", aadhaar: "", pf_member: "", pf_on_full_wages: false, uan: "",
  esi_ip: "", tds_rate: "", tds_mode: "DEDUCT", article_course: "", article_start: "", monthly_ctc: "", probation_end: "", shift_id: "", address: "",
};

export default function EmployeeForm({ initial, onSaved, onCancel }: { initial?: any; onSaved: (e: any) => void; onCancel: () => void }) {
  const { toast, isAdmin } = useApp();
  const editing = !!initial;
  const [f, setF] = useState<any>(() => initial ? {
    ...blank, ...Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, v ?? ""])),
    pf_member: initial.pf_member === null ? "" : initial.pf_member ? "y" : "n",
    tds_rate: initial.tds_rate === null ? "" : String(initial.tds_rate), tds_mode: initial.tds_mode || "DEDUCT", bank_account: "", aadhaar: "",
  } : blank);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [shifts, setShifts] = useState<any[]>([]);
  const [customRate, setCustomRate] = useState(false);
  useEffect(() => { api<any>("/api/settings").then((r) => setShifts(r.settings.shifts || [])).catch(() => {}); }, []);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [confirmed, setConfirmed] = useState<boolean | null>(null);
  const longServing = !!f.doj && (Date.now() - Date.parse(f.doj)) / 86400000 > 92;
  const alreadyConfirmed = confirmed ?? longServing;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const cat = f.category;
  const amountLabel = cat === "EMPLOYEE" ? "Monthly CTC (₹)" : cat === "PROFESSIONAL" ? "Monthly fee (₹)" : cat === "PARTNER" ? "Monthly remuneration (₹)" : "Monthly stipend (₹)";

  useEffect(() => {
    if (editing || cat !== "EMPLOYEE" || !Number(f.monthly_ctc)) { setPreview(null); return; }
    const id = setTimeout(() => {
      api("/api/structure/preview", { body: { monthly_ctc: f.monthly_ctc, category: cat, pf_member: f.pf_member !== "n", pf_on_full_wages: f.pf_on_full_wages, on_date: f.doj || undefined } })
        .then(setPreview).catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(id);
  }, [f.monthly_ctc, f.pf_member, f.pf_on_full_wages, f.doj, cat, editing]);

  async function save() {
    setBusy(true); setErrs({}); setMsg("");
    const body: any = { ...f };
    for (const k of ["dol", "article_start", "probation_end"]) if (!body[k]) body[k] = null;
    body.pf_member = f.pf_member === "" ? null : f.pf_member === "y";
    body.tds_rate = f.tds_rate === "" ? null : Number(f.tds_rate);
    body.tds_mode = f.tds_mode || "DEDUCT";
    body.monthly_ctc = editing ? null : f.monthly_ctc || null;
    body.already_confirmed = !editing && cat === "EMPLOYEE" && isAdmin && alreadyConfirmed;
    if (editing) {
      if (!f.bank_account) body.bank_account = null;
      if (!f.aadhaar) body.aadhaar = null;
      if (!isAdmin || f.probation_end === (initial.probation_end ?? "")) body.probation_end = null;
    }
    try {
      const e = await api(editing ? `/api/employees/${initial.id}` : "/api/employees", { method: editing ? "PUT" : "POST", body });
      toast((editing ? "Changes saved" : `${e.name} added`) + (e.warnings?.length ? `. Check: ${e.warnings.join(" ")}` : ""), !!e.warnings?.length);
      onSaved(e);
    } catch (ex) {
      if (ex instanceof ApiError && ex.fields) setErrs(ex.fields);
      setMsg(errText(ex));
    } finally { setBusy(false); }
  }

  const F = (k: string, label: string, props: any = {}) => (
    <Field label={label} error={errs[k]} hint={props.hint}><input value={f[k]} onChange={set(k)} {...props} hint={undefined} /></Field>
  );

  return (
    <div>
      <fieldset><legend>Who</legend>
        <div className="grid">
          <Field label="Category" error={errs.category}>
            <select value={f.category} onChange={set("category")} disabled={editing && !isAdmin}>
              <option value="EMPLOYEE">Employee</option><option value="PROFESSIONAL">Professional / consultant</option><option value="PARTNER">Partner (LLP)</option><option value="ARTICLE">CA / CMA Article</option>
            </select>
          </Field>
          {F("emp_code", "Code", { maxLength: 30 })}
          {F("name", "Full name")}
          {F("doj", "Date of joining", { type: "date" })}
          {editing && F("dol", "Date of leaving", { type: "date" })}
          {F("department", "Department")}
          {F("designation", "Designation")}
          {F("email", "Email", { type: "email" })}
          {F("phone", "Phone")}
          {F("address", "Address (for letters)")}
          {F("attendo_id", "Attendo employee ID", { hint: "The ID in Attendo (Petpooja). Filled in on the first Attendo pull when the names match." })}
          {cat !== "PARTNER" && shifts.length > 0 && <Field label="Shift"><select value={f.shift_id || ""} onChange={set("shift_id")}><option value="">Default hours</option>
            {shifts.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.start}–{x.end})</option>)}</select></Field>}
          {!editing && F("monthly_ctc", amountLabel, { inputMode: "decimal" })}
          {!editing && cat === "EMPLOYEE" && isAdmin && (
            <label className="check" style={{ alignSelf: "end", paddingBottom: 10 }}>
              <input type="checkbox" checked={alreadyConfirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              Already confirmed (existing employee)
            </label>
          )}
          {editing && cat === "EMPLOYEE" && isAdmin && !initial.probation_review && F("probation_end", "Probation ends on", { type: "date", hint: "Change only to extend probation." })}
        </div>
      </fieldset>

      <fieldset><legend>Identity and bank</legend>
        <div className="grid">
          {F("pan", cat === "ARTICLE" ? "PAN (optional)" : "PAN", { maxLength: 10, style: { textTransform: "uppercase" } })}
          {cat === "EMPLOYEE" && isAdmin && F("aadhaar", "Aadhaar", { inputMode: "numeric", maxLength: 14, placeholder: editing ? initial.aadhaar_masked || "Not recorded" : "", hint: editing ? "Leave blank to keep the stored number." : "Visible to Admins only; others see the last 4 digits." })}
          {cat === "EMPLOYEE" && !isAdmin && <Field label="Aadhaar"><input disabled placeholder={editing ? initial.aadhaar_masked || "An Admin records this" : "An Admin records this"} /></Field>}
          {F("bank_name", "Bank")}
          {F("bank_account", "Account number", { inputMode: "numeric", placeholder: editing ? initial.bank_account_masked || "Not recorded" : "", hint: editing ? "Leave blank to keep the stored number." : "Shown masked; needed for the bank transfer file." })}
          {F("ifsc", "IFSC", { maxLength: 11, style: { textTransform: "uppercase" } })}
        </div>
      </fieldset>

      {cat === "EMPLOYEE" && (
        <fieldset><legend>Statutory</legend>
          <div className="grid">
            <Field label="PF member?" error={errs.pf_member || (f.pf_member === "" ? "Required before payroll" : undefined)}>
              <select value={f.pf_member} onChange={set("pf_member")}>
                <option value="">Choose…</option><option value="y">Yes, deduct PF</option><option value="n">No (excluded employee)</option>
              </select>
            </Field>
            {F("uan", "UAN", { inputMode: "numeric", maxLength: 12 })}
            {F("esi_ip", "ESI IP number", { inputMode: "numeric", maxLength: 17 })}
            <label className="check" style={{ alignSelf: "end", paddingBottom: 10 }}>
              <input type="checkbox" checked={f.pf_on_full_wages} onChange={set("pf_on_full_wages")} /> PF on full wages (above ceiling)
            </label>
          </div>
        </fieldset>
      )}
      {cat === "PARTNER" && (
        <fieldset><legend>TDS on partner remuneration</legend>
          <div className="grid">
            <Field label="TDS rate" error={errs.tds_rate || (f.tds_rate === "" ? "Required before payroll" : undefined)}>
              <select value={["", "10", "20"].includes(String(f.tds_rate)) && !customRate ? f.tds_rate : "custom"} onChange={(e) => { if (e.target.value === "custom") { setCustomRate(true); return; } setCustomRate(false); setF({ ...f, tds_rate: e.target.value, tds_mode: "DEDUCT" }); }}>
                <option value="">Choose…</option>
                <option value="10">10%, partner remuneration (s.393(3), earlier s.194T)</option>
                <option value="20">20%, no PAN</option>
                <option value="custom">Other rate (e.g. lower-deduction certificate)…</option>
              </select>
            </Field>
            {(customRate || !["", "10", "20"].includes(String(f.tds_rate))) && <Field label="Rate (%)"><input inputMode="decimal" value={f.tds_rate} onChange={set("tds_rate")} /></Field>}
          </div>
          <p className="small muted" style={{ margin: "8px 0 0", maxWidth: "68ch" }}>TDS applies once the year's salary, remuneration, commission, bonus and interest to the partner exceed Rs 20,000. Remuneration is deductible to the LLP only within the partnership deed and the section 40(b) limits (earlier Act); check the deed before payment.</p>
        </fieldset>
      )}
      {cat === "PROFESSIONAL" && (
        <fieldset><legend>TDS on fees</legend>
          <div className="grid">
            <Field label="TDS rate" error={errs.tds_rate || (f.tds_rate === "" ? "Required before payroll" : undefined)}>
              <select value={["", "10", "2", "20", "0"].includes(String(f.tds_rate)) && !customRate ? f.tds_rate : "custom"} onChange={(e) => { if (e.target.value === "custom") { setCustomRate(true); return; } setCustomRate(false); setF({ ...f, tds_rate: e.target.value, tds_mode: e.target.value === "20" ? "DEDUCT" : f.tds_mode }); }}>
                <option value="">Choose…</option>
                <option value="10">10%, professional services</option>
                <option value="2">2%, technical services</option>
                <option value="20">20%, no PAN</option>
                <option value="0">Not liable (no TDS)</option>
                <option value="custom">Other rate (e.g. lower-deduction certificate)…</option>
              </select>
            </Field>
            {(customRate || !["", "10", "2", "20", "0"].includes(String(f.tds_rate))) && <Field label="Rate (%)"><input inputMode="decimal" value={f.tds_rate} onChange={set("tds_rate")} /></Field>}
            {Number(f.tds_rate) > 0 && f.tds_rate !== "20" && (
              <Field label="Deduction" error={errs.tds_mode}>
                <select value={f.tds_mode} onChange={set("tds_mode")}>
                  <option value="DEDUCT">Deduct from every payment</option>
                  <option value="FORM149">Don't deduct: payee pays the tax, Form 149 at year end</option>
                </select>
              </Field>
            )}
          </div>
          {f.tds_mode === "FORM149" && Number(f.tds_rate) > 0 && (
            <p className="small muted" style={{ margin: "8px 0 0", maxWidth: "68ch" }}>The full fee is paid. Each month records the TDS that was not deducted, and Payroll gives you a Form 149 working with interest at 1% a month. You will need the payee's return acknowledgement and an accountant's certificate.</p>
          )}
        </fieldset>
      )}
      {cat === "ARTICLE" && (
        <fieldset><legend>Articleship</legend>
          <div className="grid">
            <Field label="Course" error={errs.article_course}>
              <input list="courses" value={f.article_course} onChange={set("article_course")} placeholder="CA, CMA or other" /><datalist id="courses"><option>CA</option><option>CMA</option><option>CS</option></datalist>
            </Field>
            {F("article_start", "Articleship started on", { type: "date" })}
          </div>
        </fieldset>
      )}

      {preview && (
        <fieldset><legend>Salary structure from this CTC</legend>
          {preview.errors.length > 0 && <div className="note err">{preview.errors.join(" ")}</div>}
          <div className="tablewrap"><table><tbody>
            {[["Basic", "BASIC"], ["DA", "DA"], ["HRA", "HRA"], ["Conveyance", "CONVEYANCE"], ["Special allowance", "SPECIAL"], ["Staff welfare allowance", "STAFF_WELFARE"], ["Other allowance", "OTHER"]]
              .filter(([, k]) => preview.components[k]).map(([l, k]) => <tr key={k}><td>{l}</td><td className="num">{rs(preview.components[k])}</td></tr>)}
            <tr><td><b>Gross</b></td><td className="num"><b>{rs(preview.gross)}</b></td></tr>
            <tr><td>Employer PF</td><td className="num">{rs(preview.employer_pf)}</td></tr>
            <tr><td>Employer ESI {preview.esi_applicable ? "" : "(not applicable)"}</td><td className="num">{rs(preview.employer_esi)}</td></tr>
            <tr><td><b>CTC</b></td><td className="num"><b>{rs(preview.ctc)}</b></td></tr>
          </tbody></table></div>
          <p className="small muted" style={{ marginBottom: 0 }}>
            Code wages ₹{rs(preview.code_wages)}{preview.addback ? `, including ₹${rs(preview.addback)} added back because allowances exceed 50% of pay` : ""}. PF wages ₹{rs(preview.pf_wages)}; employee PF ₹{rs(preview.employee_pf)}.
            PF, ESI and PT are not deducted during probation.
          </p>
        </fieldset>
      )}

      {msg && <div className="note err">{msg}</div>}
      <div className="actions" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{editing ? "Save changes" : "Add person"}</button>
      </div>
    </div>
  );
}
