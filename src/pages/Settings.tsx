import { useEffect, useState } from "react";
import { api, dmy, rs } from "../api";
import { CATEGORY_LABEL, errText, Field, Modal, useApp, useLoad } from "../ui";
import { isStandalone } from "../store";
import { exportLocal, importLocal } from "../mockdb";

type Def = { k: string; label: string; type?: "text" | "num" | "time" | "select" | "bool" | "days"; options?: [string, string][]; hint?: string };

const SECTIONS: Record<string, { title: string; intro: string; fields: Def[] }> = {
  company: { title: "Company", intro: "Printed on payslips and registers.", fields: [
    { k: "name", label: "Company name" }, { k: "address", label: "Address" }, { k: "pt_location", label: "PT authority" }] },
  structure: { title: "Salary structure", intro: "How CTC is split for employees. Basic + DA is capped by the statutory configuration (₹21,000 by default); the excess goes to Staff Welfare Allowance, and the Code on Wages 50% add-back still applies.", fields: [
    { k: "basic_pct", label: "Basic + DA as % of", type: "num" },
    { k: "basic_basis", label: "…of", type: "select", options: [["CTC", "CTC"], ["GROSS", "Gross"]] },
    { k: "da_pct_of_basic", label: "DA as % of Basic", type: "num" },
    { k: "hra_pct_of_basic", label: "HRA as % of Basic", type: "num" },
    { k: "conveyance_fixed", label: "Fixed conveyance allowance (₹/month)", type: "num" },
    { k: "other_allowance_fixed", label: "Other allowance (₹/month)", type: "num" },
    { k: "esi_base", label: "ESI wages", type: "select", options: [["GROSS", "Gross of ESI-flagged components (never below Code wages)"], ["CODE_WAGES", "Code wages only"]] }] },
  attendance: { title: "Attendance", intro: "Late minutes beyond the daily grace count against the monthly allowance; anything over it is deducted minute for minute.", fields: [
    { k: "work_start", label: "Day starts", type: "time" }, { k: "work_end", label: "Day ends", type: "time" },
    { k: "grace_minutes", label: "Daily grace (minutes)", type: "num" }, { k: "monthly_late_allowance", label: "Late minutes allowed per month", type: "num" },
    { k: "comp_after", label: "Comp minutes counted after", type: "time" }, { k: "minutes_per_day", label: "Minutes in a working day", type: "num" },
    { k: "weekly_offs", label: "Weekly offs", type: "days" },
    { k: "comp_carry", label: "Comp minutes carry forward", type: "select", options: [["MONTH", "Within the month only"], ["FY", "Until 31 March"], ["ALWAYS", "Indefinitely"]] },
    { k: "auto_adjust_absence_to_leave", label: "Use paid leave balance for unmarked absences", type: "bool" }] },
  leave: { title: "Leave", intro: "Entitlement and encashment.", fields: [
    { k: "annual_days", label: "Paid leave per year (days)", type: "num" }, { k: "eligibility_months", label: "Eligible after (months)", type: "num" },
    { k: "rounding", label: "Round pro-rata leave", type: "select", options: [["HALF", "To nearest half day"], ["WHOLE_NEAREST", "To nearest day"], ["WHOLE_DOWN", "Down to whole day"], ["NONE", "No rounding"]] },
    { k: "encash_divisor", label: "Encashment divisor (gross ÷)", type: "num" }, { k: "encash_month", label: "Encashment month (3 = March)", type: "num" }] },
  payroll: { title: "Payroll", intro: "", fields: [
    { k: "pt_mode", label: "Professional tax deduction", type: "select", options: [["HALF_YEAR_END", "Once, in September and March"], ["MONTHLY", "Monthly, trued up in September and March"]] },
    { k: "probation_months", label: "Probation (months) for new employees", type: "num", hint: "PF, ESI and PT are not deducted during probation (firm decision; see compliance notes)." },
    { k: "block_on_incomplete_onboarding", label: "Block payroll until onboarding checklist is complete", type: "bool" }] },
};
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default function SettingsPage() {
  const { data, reload, error } = useLoad<any>(() => api("/api/settings"));
  const [tab, setTab] = useState("company");
  if (error) return <div className="note err">{error}</div>;
  if (!data) return null;
  const tabs = [...Object.entries(SECTIONS).map(([k, v]) => [k, v.title]), ["statutory", "Statutory rates"], ["components", "Pay components"], ["categories", "Categories"], ["holidays", "Holidays"], ["onboarding", "Onboarding checklist"], ["users", isStandalone() ? "Backup" : "Access"]];
  return (
    <>
      <div className="head"><div><h1>Settings</h1><p>Changes apply to months not yet finalised. Finalised months keep the figures they were calculated with.</p></div></div>
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      {SECTIONS[tab] && <SectionForm key={tab} skey={tab} value={data.settings[tab]} onSaved={reload} />}
      {tab === "statutory" && <Statutory list={data.statutory} lockedUntil={data.locked_until} reload={reload} />}
      {tab === "components" && <Components list={data.components} reload={reload} />}
      {tab === "categories" && <Categories list={data.categories} reload={reload} />}
      {tab === "holidays" && <Holidays list={data.holidays} reload={reload} />}
      {tab === "onboarding" && <OnboardingTemplate list={data.settings.onboarding_template} reload={reload} />}
      {tab === "users" && (isStandalone() ? <Backup /> : <Users />)}
    </>
  );
}

function SectionForm({ skey, value, onSaved }: { skey: string; value: any; onSaved: () => void }) {
  const { toast } = useApp();
  const [v, setV] = useState<any>(value);
  useEffect(() => setV(value), [value]);
  const s = SECTIONS[skey];
  return (
    <fieldset style={{ maxWidth: 900 }}><legend>{s.title}</legend>
      {s.intro && <p className="small muted" style={{ marginTop: 0 }}>{s.intro}</p>}
      <div className="grid">
        {s.fields.map((f) => (
          <Field key={f.k} label={f.label} hint={f.hint}>
            {f.type === "select" ? <select value={v[f.k]} onChange={(e) => setV({ ...v, [f.k]: e.target.value })}>{f.options!.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select>
              : f.type === "bool" ? <select value={v[f.k] ? "y" : "n"} onChange={(e) => setV({ ...v, [f.k]: e.target.value === "y" })}><option value="n">No</option><option value="y">Yes</option></select>
              : f.type === "days" ? <div className="row">{DAYS.map((d, i) => <label key={d} className="check small"><input type="checkbox" checked={v[f.k].includes(i)} onChange={(e) => setV({ ...v, [f.k]: e.target.checked ? [...v[f.k], i].sort() : v[f.k].filter((x: number) => x !== i) })} />{d}</label>)}</div>
              : <input type={f.type === "time" ? "time" : "text"} inputMode={f.type === "num" ? "decimal" : undefined} value={v[f.k] ?? ""} onChange={(e) => setV({ ...v, [f.k]: f.type === "num" && ["grace_minutes", "monthly_late_allowance", "minutes_per_day", "eligibility_months", "encash_month", "probation_months"].includes(f.k) ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value })} />}
          </Field>
        ))}
      </div>
      <div style={{ marginTop: 14 }}><button className="primary" onClick={async () => {
        try { await api(`/api/settings/${skey}`, { method: "PUT", body: v }); toast(`${s.title} saved`); onSaved(); } catch (e) { toast(errText(e), true); }
      }}>Save {s.title.toLowerCase()}</button></div>
    </fieldset>
  );
}

function Statutory({ list, lockedUntil, reload }: { list: any[]; lockedUntil: string; reload: () => void }) {
  const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <p className="muted" style={{ maxWidth: "80ch" }}>Each row applies from its date until the next row. When a rate changes, add a new dated row rather than editing an old one; a change in the middle of a month is applied day-weighted for the PF ceiling. Rows used by finalised months (up to {dmy(lockedUntil)}) cannot be edited.</p>
      <div className="tablewrap"><table>
        <thead><tr><th>From</th><th className="num">PF employee / employer %</th><th className="num">PF ceiling</th><th className="num">ESI employee / employer %</th><th className="num">ESI ceiling</th><th className="num">Basic+DA cap</th><th className="num">Code wages min %</th><th>PT slabs (half-yearly)</th><th>Source</th><th></th></tr></thead>
        <tbody>{list.map((c) => (
          <tr key={c.id}><td>{dmy(c.effective_from)}</td><td className="num">{c.pf_employee_rate} / {c.pf_employer_rate}</td><td className="num">{rs(c.pf_wage_ceiling)}</td>
            <td className="num">{c.esi_employee_rate} / {c.esi_employer_rate}</td><td className="num">{rs(c.esi_wage_ceiling)}</td><td className="num">{rs(c.basic_da_cap)}</td><td className="num">{c.code_wages_min_pct}</td>
            <td className="small">{c.pt_slabs.map((s: any) => `${s.upto === null ? "above" : "≤ " + rs(s.upto)}: ₹${rs(s.amount)}`).join("; ")}</td>
            <td className="small" style={{ maxWidth: 280 }}>{c.source_note}</td>
            <td>{c.effective_from > lockedUntil && <button className="ghost" onClick={() => setEdit(c)}>Edit</button>}</td></tr>
        ))}</tbody>
      </table></div>
      <button className="primary" style={{ marginTop: 12 }} onClick={() => setEdit({ ...list[list.length - 1], id: null, effective_from: "", source_note: "" })}>Add dated configuration</button>
      {edit && <StatDialog c={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}

function StatDialog({ c, onClose, onSaved }: { c: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...c, pt_text: c.pt_slabs.map((s: any) => `${s.upto ?? ""}=${s.amount}`).join("\n") });
  const [err, setErr] = useState("");
  const num = (k: string, l: string) => <Field label={l}><input inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  return (
    <Modal wide title={c.id ? "Edit statutory configuration" : "New statutory configuration"} onClose={onClose}>
      <div className="grid">
        <Field label="Effective from"><input type="date" value={f.effective_from} onChange={(e) => setF({ ...f, effective_from: e.target.value })} /></Field>
        {num("pf_employee_rate", "PF employee %")}{num("pf_employer_rate", "PF employer %")}{num("pf_wage_ceiling", "PF wage ceiling (₹)")}
        {num("esi_employee_rate", "ESI employee %")}{num("esi_employer_rate", "ESI employer %")}{num("esi_wage_ceiling", "ESI wage ceiling (₹)")}
        {num("basic_da_cap", "Basic + DA cap (₹)")}{num("code_wages_min_pct", "Code wages minimum % of pay")}
      </div>
      <div className="grid" style={{ marginTop: 14, gridTemplateColumns: "1fr 2fr" }}>
        <Field label="PT slabs, one per line: upper limit=amount" hint="Leave the last limit blank, e.g. =1250"><textarea rows={7} value={f.pt_text} onChange={(e) => setF({ ...f, pt_text: e.target.value })} /></Field>
        <Field label="Source (notification, circular, date)"><textarea rows={7} value={f.source_note} onChange={(e) => setF({ ...f, source_note: e.target.value })} /></Field>
      </div>
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        const pt_slabs = f.pt_text.split("\n").map((l: string) => l.trim()).filter(Boolean).map((l: string) => { const [a, b] = l.split("="); return { upto: a.trim() === "" ? null : Number(a), amount: Number(b) }; });
        const body = { ...f, pt_slabs };
        delete body.pt_text; delete body.id;
        try { await api(c.id ? `/api/settings/statutory/${c.id}` : "/api/settings/statutory", { method: c.id ? "PUT" : "POST", body }); onSaved(); } catch (e) { setErr(errText(e)); }
      }}>Save configuration</button></div>
    </Modal>
  );
}

function Components({ list, reload }: { list: any[]; reload: () => void }) {
  const { toast } = useApp();
  const toggle = async (c: any, k: string) => {
    try { await api(`/api/settings/components/${c.code}`, { method: "PUT", body: { pf: c.pf, esi: c.esi, pt: c.pt, [k]: !c[k] } }); reload(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <>
      <p className="muted" style={{ maxWidth: "80ch" }}>For fixed components, the first column says whether the component counts as wages under the Code on Wages s.2(y): wages are all pay except the listed exclusions (HRA, conveyance and the like), plus any add-back when exclusions exceed 50% of pay. PF is calculated on wages. For variable pay it says whether the item attracts PF directly. Arrears and probation differentials are chosen case by case in payroll.</p>
      <div className="tablewrap" style={{ maxWidth: 1000 }}><table>
        <thead><tr><th>Component</th><th>Type</th><th>Wages / PF</th><th>ESI</th><th>PT</th><th>Note</th></tr></thead>
        <tbody>{list.map((c) => (
          <tr key={c.code}><td>{c.name}</td><td>{c.kind === "FIXED" ? "Fixed" : "Variable"}</td>
            {(["pf", "esi", "pt"] as const).map((k) => <td key={k}>{false ? null : <input type="checkbox" checked={c[k]} onChange={() => toggle(c, k)} aria-label={`${c.name} ${k}`} />}</td>)}
            <td className="small">{c.note}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}

function Categories({ list, reload }: { list: any[]; reload: () => void }) {
  const { toast } = useApp();
  const save = async (c: any, patch: any) => {
    try { await api(`/api/settings/categories/${c.category}`, { method: "PUT", body: { ...c, ...patch } }); reload(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <div className="tablewrap"><table>
      <thead><tr><th>Category</th><th>PF / ESI / PT</th><th>TDS on fees</th><th>Paid leave</th><th>Attendance and LOP</th><th>Statement title</th><th>TDS label</th></tr></thead>
      <tbody>{list.map((c) => (
        <tr key={c.category}><td>{CATEGORY_LABEL[c.category] ?? c.label}</td>
          {(["statutory", "tds", "leave", "attendance"] as const).map((k) => <td key={k}><input type="checkbox" checked={c[k]} onChange={() => save(c, { [k]: !c[k] })} aria-label={`${c.label} ${k}`} /></td>)}
          <td><input defaultValue={c.payslip_title} onBlur={(e) => e.target.value !== c.payslip_title && save(c, { payslip_title: e.target.value })} /></td>
          <td><input defaultValue={c.tds_section_label} onBlur={(e) => e.target.value !== c.tds_section_label && save(c, { tds_section_label: e.target.value })} /></td></tr>
      ))}</tbody>
    </table></div>
  );
}

function Holidays({ list, reload }: { list: any[]; reload: () => void }) {
  const { toast } = useApp();
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  return (
    <>
      <div className="row" style={{ marginBottom: 12, maxWidth: 640 }}>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} style={{ width: 180 }} aria-label="Holiday date" />
        <input placeholder="Holiday name" value={name} onChange={(e) => setName(e.target.value)} className="grow" style={{ width: "auto" }} />
        <button className="primary" disabled={!day || !name} onClick={async () => {
          try { await api("/api/settings/holidays", { body: { day, name } }); setDay(""); setName(""); reload(); } catch (e) { toast(errText(e), true); }
        }}>Add holiday</button>
      </div>
      <div className="tablewrap" style={{ maxWidth: 640 }}><table><tbody>
        {list.map((h) => <tr key={h.day}><td>{dmy(h.day)}</td><td>{h.name}</td><td><button className="ghost danger" onClick={async () => {
          try { await api(`/api/settings/holidays/${h.day}`, { method: "DELETE" }); reload(); } catch (e) { toast(errText(e), true); }
        }}>Remove</button></td></tr>)}
        {list.length === 0 && <tr><td className="muted">No holidays added. Paid holidays are treated like weekly offs.</td></tr>}
      </tbody></table></div>
    </>
  );
}

function OnboardingTemplate({ list, reload }: { list: string[]; reload: () => void }) {
  const { toast } = useApp();
  const [text, setText] = useState(list.join("\n"));
  return (
    <fieldset style={{ maxWidth: 700 }}><legend>Checklist for new joiners</legend>
      <p className="small muted" style={{ marginTop: 0 }}>One item per line. Applies to people added from now on.</p>
      <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} />
      <div style={{ marginTop: 12 }}><button className="primary" onClick={async () => {
        try { await api("/api/settings/onboarding_template", { method: "PUT", body: text.split("\n").map((s) => s.trim()).filter(Boolean) }); toast("Checklist saved"); reload(); } catch (e) { toast(errText(e), true); }
      }}>Save checklist</button></div>
    </fieldset>
  );
}

function Backup() {
  const { toast, ask } = useApp();
  const [busy, setBusy] = useState(false);
  const download = () => {
    const blob = new Blob([exportLocal()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `SVTVP_Payroll_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast("Backup downloaded");
  };
  const restore = async (file: File | undefined) => {
    if (!file) return;
    if (!(await ask(`Replace everything in this browser with the backup "${file.name}"? Anything entered since that backup will be lost.`, { confirmLabel: "Restore backup" }))) return;
    setBusy(true);
    try { const n = importLocal(await file.text()); toast(`Restored ${n} records. Reloading…`); setTimeout(() => location.reload(), 800); }
    catch (e: any) { toast(e?.message || "The file couldn't be read.", true); setBusy(false); }
  };
  return (
    <fieldset style={{ maxWidth: 760 }}><legend>Backup and restore</legend>
      <p style={{ marginTop: 0 }}>This copy of the app keeps all payroll data in this browser on this computer. Nothing is sent to a server, and other computers can't see it.
        Clearing the browser's site data, or using another browser, starts empty.</p>
      <p>Download a backup after every payroll run, and keep it somewhere safe. It holds salaries, PAN and bank details.</p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="primary" onClick={download}>Download backup</button>
        <label className="btn" style={{ cursor: busy ? "default" : "pointer" }}>
          Restore from backup…
          <input type="file" accept=".json,application/json" hidden disabled={busy} onChange={(e) => { restore(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
      </div>
    </fieldset>
  );
}

function Users() {
  return (
    <fieldset style={{ maxWidth: 820 }}><legend>Who can do what</legend>
      <p style={{ marginTop: 0 }}>Access follows how this app is shared from its page in Claude (the Share button).</p>
      <div className="tablewrap"><table>
        <thead><tr><th>Share level</th><th>Role in this app</th><th>Can do</th></tr></thead>
        <tbody>
          <tr><td>Owner, Editor</td><td>Admin</td><td>Everything: settings and rates, salary revisions, probation decisions, Aadhaar numbers, opening balances, finalise and reopen months, bank transfer file, audit log</td></tr>
          <tr><td>Contributor</td><td>HR</td><td>People, attendance, advances, monthly inputs, start and recalculate payroll, registers and payslips</td></tr>
          <tr><td>Viewer, Commenter</td><td>No access</td><td>Can open the page but can't read any payroll data</td></tr>
        </tbody>
      </table></div>
      <p className="small muted">These limits are enforced by the app's database rules, not just hidden in the screens. Share only with people who should see salaries and bank details.</p>
    </fieldset>
  );
}
