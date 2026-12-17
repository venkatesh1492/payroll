import { useState } from "react";
import { api, dmy, download, monthLabel, rs } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

const STATUS: Record<string, [string, string]> = { DONE: ["ok", "Done"], DUE: ["", "Due"], OVERDUE: ["err", "Overdue"] };

export default function CompliancePage() {
  const { isAdmin, toast } = useApp();
  const cal = useLoad<any>(() => api("/api/compliance/calendar"));
  const runs = useLoad<any[]>(() => api("/api/payroll/runs"));
  const finals = (runs.data || []).filter((r) => r.status === "FINALIZED").map((r) => r.id).sort().reverse();
  const [mon, setMon] = useState("");
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [mark, setMark] = useState<any>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const month = mon || finals[0] || "";
  const get = async (path: string) => {
    toast("Preparing file…");
    try { await download(path); toast("File ready"); }
    catch (e: any) { if (e?.list?.length) setProblems([e.message, ...e.list]); else toast(errText(e), true); }
  };
  return (
    <>
      <div className="head"><div><h1>Compliance</h1><p>Deadlines, what is due and what it costs to be late; the PF, ESI and TDS files; and the statutory registers.</p></div></div>
      <h2>Deadlines</h2>
      {cal.error && <div className="note err">{cal.error}</div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Due</th><th>Obligation</th><th className="num">Amount</th><th>Status</th><th className="num">Interest / fee if paid today</th><th>Paid / filed</th>{isAdmin && <th></th>}</tr></thead>
          <tbody>
            {(cal.data?.items || []).map((it: any) => {
              const [cls, lbl] = STATUS[it.status];
              return (
                <tr key={it.key}>
                  <td style={{ whiteSpace: "nowrap" }}><b>{dmy(it.due)}</b></td>
                  <td>{it.what}<div className="small muted">{it.law}. Late: {it.penalty}.</div>{!it.finalised && <div className="small muted">Amount fills in when the month is finalised.</div>}</td>
                  <td className="num">{it.amount ? rs(it.amount) : "–"}</td>
                  <td><span className={`tag ${cls}`}>{lbl}</span></td>
                  <td className="num">{it.penalty_estimate ? <span className="err-text">{rs(it.penalty_estimate)}</span> : "–"}</td>
                  <td className="small">{it.filed ? <>{it.filed.paid_on ? dmy(it.filed.paid_on) : ""}{it.filed.reference && <>{it.filed.paid_on ? " · " : ""}{it.filed.reference}</>}</> : "–"}</td>
                  {isAdmin && <td style={{ whiteSpace: "nowrap" }}>{it.filed
                    ? <button className="ghost" onClick={async () => { await api("/api/compliance/filings", { body: { key: it.key, undo: true } }); cal.reload(); }}>Undo</button>
                    : <button onClick={() => setMark(it)}>Mark done</button>}</td>}
                </tr>
              );
            })}
            {cal.data && !cal.data.items.length && <tr><td colSpan={7} className="muted">Run a payroll month to see its deadlines.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="small muted">Estimates show statutory interest or late fee only. PF and ESI penal damages are levied by order and are not estimated here.</p>

      {isAdmin && <>
        <h2 style={{ marginTop: 28 }}>Statutory files</h2>
        <div className="panel">
          <div className="grid" style={{ alignItems: "end" }}>
            <Field label="Finalised month">
              <select value={month} onChange={(e) => setMon(e.target.value)}>{finals.map((m) => <option key={m} value={m}>{monthLabel(m + "-01")}</option>)}</select>
            </Field>
          </div>
          {!finals.length && <p className="muted">Files are made from finalised months. Finalise a month first.</p>}
          {!!finals.length && <div className="btnrow" style={{ marginTop: 12 }}>
            <button onClick={() => get(`/api/payroll/runs/${month}/ecr.txt`)}>PF ECR file (.txt)</button>
            <button onClick={() => get(`/api/payroll/runs/${month}/esic.xlsx`)}>ESIC contribution sheet</button>
            <button onClick={() => get(`/api/payroll/runs/${month}/vouchers.pdf`)}>Consultant and partner vouchers</button>
          </div>}
          <p className="small muted" style={{ marginTop: 10 }}>ECR: upload on the EPFO employer portal (ECR 2.0 format). ESIC: upload under "File monthly contribution". Check the totals against the payroll register before you pay.</p>
        </div>
        <h2 style={{ marginTop: 28 }}>Registers</h2>
        <div className="panel">
          <div className="grid" style={{ alignItems: "end" }}>
            <Field label="From"><select value={from || finals[finals.length - 1] || ""} onChange={(e) => setFrom(e.target.value)}>{finals.slice().reverse().map((m) => <option key={m} value={m}>{monthLabel(m + "-01")}</option>)}</select></Field>
            <Field label="To"><select value={to || finals[0] || ""} onChange={(e) => setTo(e.target.value)}>{finals.map((m) => <option key={m} value={m}>{monthLabel(m + "-01")}</option>)}</select></Field>
          </div>
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button disabled={!finals.length} onClick={() => get(`/api/reports/registers.xlsx?from=${from || finals[finals.length - 1]}&to=${to || finals[0]}`)}>Register of wages, muster roll and deductions (Excel)</button>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>One workbook with three sheets: wages, attendance (day by day) and deductions with their legal basis. Keep them for inspection.</p>
        </div>
      </>}
      {mark && <MarkDone item={mark} onClose={() => setMark(null)} onSaved={() => { setMark(null); cal.reload(); toast("Recorded"); }} />}
      {problems && <Modal title="Fix these first" onClose={() => setProblems(null)}><ul>{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        <p className="small muted">Add the missing numbers on each person's page, then make the file again.</p><div className="actions"><button className="primary" onClick={() => setProblems(null)}>OK</button></div></Modal>}
    </>
  );
}

function MarkDone({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ paid_on: new Date().toISOString().slice(0, 10), reference: "", amount: String(item.amount || "") });
  const [err, setErr] = useState("");
  return (
    <Modal title={item.what} sub={`Due ${dmy(item.due)}`} onClose={onClose}>
      <div className="grid">
        <Field label="Paid / filed on"><input type="date" value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></Field>
        <Field label="Challan / acknowledgement no."><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Amount paid (₹)"><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
      </div>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        try { await api("/api/compliance/filings", { body: { key: item.key, ...f } }); onSaved(); } catch (e) { setErr(errText(e)); }
      }}>Mark done</button></div>
    </Modal>
  );
}
