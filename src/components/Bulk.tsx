import { useState } from "react";
import { api, dmy, download, rs } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

export function ImportPeople({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<any>(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const run = async (commit: boolean) => {
    setErr(""); setBusy(true);
    const fd = new FormData(); fd.append("file", file!); if (commit) fd.append("commit", "1");
    try { const r = await api<any>("/api/employees/import", { form: fd }); setRes(r); if (r.committed) { toast(`${r.ok} people added`); onDone(); } }
    catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  return (
    <Modal wide title="Import people from CSV" sub="Check the file first; nothing is added unless every row is correct." onClose={onClose}>
      <p className="small">Columns: emp_code, name, category (EMPLOYEE, PROFESSIONAL, PARTNER or ARTICLE), doj (YYYY-MM-DD), designation, department, email, phone, pan, uan, esi_ip, bank_name, bank_account, ifsc, monthly_ctc, pf_member (Y/N), tds_rate, tds_mode.{" "}
        <button className="linkish" onClick={() => download("/api/employees/import.csv")}>Download the template</button></p>
      <Field label="CSV file"><input type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setRes(null); }} /></Field>
      {err && <div className="note err">{err}</div>}
      {res && <>
        <div className={`note ${res.bad ? "err" : "ok"}`}>{res.bad ? `${res.bad} row(s) need fixing. Correct the file and check again.` : `All ${res.ok} row(s) are ready to add.`}</div>
        <div className="tablewrap" style={{ maxHeight: 300 }}><table><thead><tr><th>Row</th><th>Code</th><th>Name</th><th>Problems</th></tr></thead>
          <tbody>{res.rows.map((r: any) => <tr key={r.row}><td>{r.row}</td><td>{r.emp_code}</td><td>{r.name}</td><td className={r.problems.length ? "err-text" : ""}>{r.problems.join("; ") || "OK"}</td></tr>)}</tbody></table></div>
      </>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button disabled={!file || busy} onClick={() => run(false)}>Check file</button>
        <button className="primary" disabled={!res || res.bad > 0 || busy} onClick={() => run(true)}>Add {res?.ok || ""} people</button></div>
    </Modal>
  );
}

export function BulkRevision({ people, onClose, onDone }: { people: any[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const salaried = people.filter((e) => e.category !== "PARTNER");
  const [sel, setSel] = useState<Record<string, string>>({});
  const [pct, setPct] = useState(""), [eff, setEff] = useState(""), [reason, setReason] = useState("");
  const [plan, setPlan] = useState<any[] | null>(null), [err, setErr] = useState("");
  const rows = () => Object.entries(sel).map(([employee_id, v]) => (v.endsWith("%") || v === "" ? { employee_id, percent: v ? Number(v.slice(0, -1)) : Number(pct) } : { employee_id, monthly_ctc: Number(v) }));
  const body = (commit: boolean) => ({ effective_from: eff ? eff + "-01" : "", reason, percent: Number(pct), rows: rows(), commit });
  return (
    <Modal wide title="Bulk salary revision" sub="Tick people, then give either one percentage for all, or a new CTC (or a percentage like 8%) against a person." onClose={onClose}>
      <div className="grid">
        <Field label="Effective from"><input type="month" value={eff} onChange={(e) => { setEff(e.target.value); setPlan(null); }} /></Field>
        <Field label="Increase for all ticked (%)"><input inputMode="decimal" value={pct} onChange={(e) => { setPct(e.target.value); setPlan(null); }} /></Field>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Annual increment 2027" /></Field>
      </div>
      <div className="tablewrap" style={{ maxHeight: 320 }}><table><thead><tr><th></th><th>Code</th><th>Name</th><th className="num">Current CTC</th><th>New CTC or %</th><th className="num">Revised</th></tr></thead>
        <tbody>{salaried.map((e) => {
          const p = plan?.find((x) => x.employee_id === e.id);
          return <tr key={e.id}><td><input type="checkbox" checked={e.id in sel} onChange={(ev) => { const n = { ...sel }; if (ev.target.checked) n[e.id] = ""; else delete n[e.id]; setSel(n); setPlan(null); }} /></td>
            <td>{e.emp_code}</td><td>{e.name}</td><td className="num">{rs(e.current_ctc)}</td>
            <td>{e.id in sel && <input style={{ width: 110 }} placeholder={pct ? pct + "%" : ""} value={sel[e.id]} onChange={(ev) => { setSel({ ...sel, [e.id]: ev.target.value }); setPlan(null); }} />}</td>
            <td className="num">{p ? <b>{rs(p.revised)}</b> : ""}</td></tr>;
        })}</tbody></table></div>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button>
        <button disabled={!Object.keys(sel).length} onClick={async () => { setErr(""); try { setPlan((await api<any>("/api/revisions/bulk", { body: body(false) })).plan); } catch (x) { setErr(errText(x)); } }}>Preview</button>
        <button className="primary" disabled={!plan} onClick={async () => { setErr(""); try { await api("/api/revisions/bulk", { body: body(true) }); toast(`${plan!.length} revisions saved`); onDone(); } catch (x) { setErr(errText(x)); } }}>Save revisions</button></div>
    </Modal>
  );
}

export function BulkConfirm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const pend = useLoad<any[]>(() => api("/api/probation/pending"));
  const [sel, setSel] = useState<string[]>([]), [err, setErr] = useState("");
  return (
    <Modal wide title="Confirm probations" sub="Confirms ticked people on the same salary. Use the person's page to confirm with a revision or a differential." onClose={onClose}>
      <div className="tablewrap"><table><thead><tr><th></th><th>Code</th><th>Name</th><th>Joined</th><th>Probation ends</th><th className="num">CTC</th></tr></thead>
        <tbody>{(pend.data || []).map((p) => <tr key={p.id}><td><input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} /></td>
          <td>{p.emp_code}</td><td>{p.name}</td><td>{dmy(p.doj)}</td><td>{dmy(p.probation_end)}</td><td className="num">{rs(p.current_ctc)}</td></tr>)}
          {pend.data && !pend.data.length && <tr><td colSpan={6} className="muted">No probation ends within the next 15 days.</td></tr>}</tbody></table></div>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!sel.length} onClick={async () => {
        try { const r = await api<any>("/api/probation/bulk-confirm", { body: { employee_ids: sel } }); if (r.failed.length) setErr(r.failed.join("; ")); else { toast(`${r.confirmed} confirmed`); onDone(); } }
        catch (x) { setErr(errText(x)); }
      }}>Confirm {sel.length || ""}</button></div>
    </Modal>
  );
}
