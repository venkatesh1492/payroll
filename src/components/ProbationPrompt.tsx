import { useEffect, useState } from "react";
import { api, dmy, rs } from "../api";
import { errText, Field, Modal, useApp } from "../ui";

type Pending = { id: number; emp_code: string; name: string; doj: string; probation_end: string; days_left: number; current_ctc: number };

const dismissed = new Set<number>(JSON.parse(sessionStorage.getItem("probation_later") || "[]"));
const remember = () => sessionStorage.setItem("probation_later", JSON.stringify([...dismissed]));

/** Pops up for every employee whose probation has ended without an Admin decision. */
export default function ProbationPrompt() {
  const [list, setList] = useState<Pending[]>([]);
  const load = () => api<Pending[]>("/api/probation/pending").then((l) => setList(l.filter((p) => p.days_left <= 0 && !dismissed.has(p.id)))).catch(() => {});
  useEffect(() => {
    load();
    const id = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, []);
  const p = list[0];
  if (!p) return null;
  return (
    <ProbationDialog
      emp={p}
      onDone={() => { setList((l) => l.slice(1)); }}
      onLater={() => { dismissed.add(p.id); remember(); setList((l) => l.slice(1)); }}
    />
  );
}

export function ProbationDialog({ emp, onDone, onLater }: { emp: Pending; onDone: () => void; onLater: () => void }) {
  const { toast } = useApp();
  const [decision, setDecision] = useState<"UNCHANGED" | "REVISION" | "DIFFERENTIAL" | "">("");
  const after = new Date(emp.probation_end + "T00:00:00");
  after.setDate(after.getDate() + 1);
  const nextMonth = `${after.getFullYear()}-${String(after.getMonth() + 1).padStart(2, "0")}`;
  const [ctc, setCtc] = useState("");
  const [eff, setEff] = useState(nextMonth);
  const [amt, setAmt] = useState("");
  const [payMonth, setPayMonth] = useState(nextMonth);
  const [flags, setFlags] = useState<{ pf: boolean | null; esi: boolean | null; pt: boolean | null }>({ pf: null, esi: null, pt: null });
  const [remarks, setRemarks] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setErr("");
    const body: any = { decision, remarks };
    if (decision === "REVISION") Object.assign(body, { new_ctc: ctc, revision_effective: eff + "-01" });
    if (decision === "DIFFERENTIAL") Object.assign(body, { differential_amount: amt, differential_month: payMonth + "-01", diff_pf: flags.pf, diff_esi: flags.esi, diff_pt: flags.pt });
    setBusy(true);
    try {
      await api(`/api/employees/${emp.id}/probation`, { body });
      toast(`Probation confirmed for ${emp.name}`);
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }

  const Opt = ({ v, title, desc }: { v: typeof decision; title: string; desc: string }) => (
    <label className={"choice" + (decision === v ? " sel" : "")}>
      <input type="radio" name="dec" checked={decision === v} onChange={() => setDecision(v)} />
      <span><b>{title}</b><span className="small muted">{desc}</span></span>
    </label>
  );
  const Tri = ({ k, label }: { k: "pf" | "esi" | "pt"; label: string }) => (
    <Field label={label} error={flags[k] === null ? "Choose" : undefined}>
      <select value={flags[k] === null ? "" : flags[k] ? "y" : "n"} onChange={(e) => setFlags({ ...flags, [k]: e.target.value === "" ? null : e.target.value === "y" })}>
        <option value="">Choose…</option><option value="y">Yes</option><option value="n">No</option>
      </select>
    </Field>
  );

  return (
    <Modal title={`Probation complete: ${emp.name}`} sub={<>{emp.emp_code}, joined {dmy(emp.doj)}. Probation ended on {dmy(emp.probation_end)}; current CTC ₹{rs(emp.current_ctc)}. Payroll for this person stays blocked until you choose.</>} onClose={onLater}>
      <Opt v="UNCHANGED" title="Salary continues unchanged" desc="Confirm the employee on the current CTC. PF, ESI and PT start from the day after probation." />
      <Opt v="REVISION" title="Salary revision" desc="Confirm with a new monthly CTC from the start of a month." />
      <Opt v="DIFFERENTIAL" title="Differential amount payable" desc="Confirm and pay a one-time differential in a chosen payroll month." />
      {decision === "REVISION" && (
        <div className="grid" style={{ marginTop: 14 }}>
          <Field label="New monthly CTC (₹)"><input inputMode="decimal" value={ctc} onChange={(e) => setCtc(e.target.value)} /></Field>
          <Field label="Effective from"><input type="month" value={eff} onChange={(e) => setEff(e.target.value)} /></Field>
        </div>
      )}
      {decision === "DIFFERENTIAL" && (
        <div className="grid" style={{ marginTop: 14 }}>
          <Field label="Differential amount (₹)"><input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
          <Field label="Pay in payroll of"><input type="month" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} /></Field>
          <Tri k="pf" label="Attracts PF?" /><Tri k="esi" label="Attracts ESI?" /><Tri k="pt" label="Attracts PT?" />
        </div>
      )}
      {decision && <div style={{ marginTop: 12 }}><Field label="Remarks (optional)"><input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field></div>}
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions">
        <button onClick={onLater}>Remind me later</button>
        <button className="primary" disabled={!decision || busy} onClick={save}>Confirm probation</button>
      </div>
    </Modal>
  );
}
