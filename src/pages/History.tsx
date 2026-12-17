import { useRef, useState } from "react";
import { api, download, monthLabel, rs } from "../api";
import { errText, useApp, useLoad } from "../ui";

/** Months paid before the app: loaded from the books so the year's registers, TDS and returns are complete. */
export default function HistoryPage() {
  const { toast, ask } = useApp();
  const h = useLoad<any>(() => api("/api/history"));
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<any>(null), [busy, setBusy] = useState(false), [replace, setReplace] = useState(false), [err, setErr] = useState("");
  const send = async (f: File, commit: boolean, rep = replace) => {
    setBusy(true); setErr("");
    const form = new FormData(); form.append("file", f); form.append("commit", commit ? "1" : "0"); form.append("replace", rep ? "1" : "0");
    try {
      const r = await api<any>("/api/history/import", { method: "POST", form });
      setRes(r);
      if (r.committed) { toast(`${r.months.length} month(s) loaded`); h.reload(); setFile(null); }
    } catch (e) { setErr(errText(e)); setRes(null); }
    setBusy(false);
  };
  const d = h.data;
  const fyLabel = d ? `${d.fy.slice(0, 4)}-${String(Number(d.fy.slice(2, 4)) + 1).padStart(2, "0")}` : "";
  const tot = (k: string) => (res?.months || []).reduce((t: number, m: any) => t + (m[k] || 0), 0);
  return (
    <>
      <div className="head">
        <div><h1>Earlier months</h1><p>Load the salaries already paid this year, as recorded in the books, so the year's registers, Form 16, Form 24Q and PF/ESI totals are complete and agree with the accounts. Each row is one person for one month.</p></div>
        <div className="row">
          <button onClick={() => download(`/api/history/template.xlsx?fy=${d?.fy || ""}`).catch((e) => toast(errText(e), true))}>Download template</button>
          <button className="primary" onClick={() => fileRef.current?.click()}>Upload filled file</button>
          <input ref={fileRef} type="file" accept=".xlsx,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); setRes(null); send(f, false); } }} />
        </div>
      </div>

      {d && <div className="split" style={{ marginBottom: 18 }}>
        <div><b>FY {fyLabel}</b><span>Financial year</span></div>
        <div><b>{d.months.length}</b><span>months loaded from the books</span></div>
        <div><b>{d.first_app_month ? monthLabel(d.first_app_month + "-01") : "–"}</b><span>first month run in this app</span></div>
      </div>}

      {!file && !res && <div className="hist-drop">
        <p style={{ margin: "0 0 6px" }}><b>How to load the earlier months</b></p>
        <p className="small muted" style={{ margin: 0 }}>Download the template (it lists everyone for each month before the app was used), fill in what was paid from the salary register or the books, and upload it. You see a check of every row before anything is saved.</p>
      </div>}

      {err && <div className="note err">{err}</div>}
      {busy && <p className="muted">Checking {file?.name}…</p>}

      {res && !busy && <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{res.committed ? "Loaded" : "Check before saving"}: {file?.name}</h3>
          <span className="small muted">{res.rows} rows</span>
        </div>
        {res.problems.length > 0 && <div className="note err"><b>{res.problems.length} row(s) need fixing before anything can be saved</b><ul>{res.problems.slice(0, 30).map((p: string, i: number) => <li key={i}>{p}</li>)}</ul>
          {res.problems.length > 30 && <div className="small">…and {res.problems.length - 30} more.</div>}</div>}
        {res.warnings.length > 0 && <div className="note warn"><b>Please check</b> (these do not stop the import)<ul>{res.warnings.slice(0, 30).map((p: string, i: number) => <li key={i}>{p}</li>)}</ul>
          {res.warnings.length > 30 && <div className="small">…and {res.warnings.length - 30} more.</div>}</div>}
        {res.openings_replaced?.length > 0 && <div className="note">Opening salary figures entered on the Salary TDS page for {res.openings_replaced.join(", ")} will be replaced by these months, so nothing is counted twice.</div>}
        <div className="tablewrap"><table>
          <thead><tr><th>Month</th><th className="num">People</th><th className="num">Gross pay</th><th className="num">PF (both)</th><th className="num">ESI (both)</th><th className="num">PT</th><th className="num">TDS</th><th className="num">Net pay</th></tr></thead>
          <tbody>{res.months.map((m: any) => <tr key={m.month}><td>{monthLabel(m.month + "-01")}</td><td className="num">{m.people}</td><td className="num">{rs(m.gross)}</td><td className="num">{rs(m.pf)}</td><td className="num">{rs(m.esi)}</td><td className="num">{rs(m.pt)}</td><td className="num">{rs(m.tds)}</td><td className="num"><b>{rs(m.net)}</b></td></tr>)}</tbody>
          {res.months.length > 1 && <tfoot><tr><td><b>Total</b></td><td></td><td className="num"><b>{rs(tot("gross"))}</b></td><td className="num"><b>{rs(tot("pf"))}</b></td><td className="num"><b>{rs(tot("esi"))}</b></td><td className="num"><b>{rs(tot("pt"))}</b></td><td className="num"><b>{rs(tot("tds"))}</b></td><td className="num"><b>{rs(tot("net"))}</b></td></tr></tfoot>}
        </table></div>
        <p className="small muted">Match these totals with the salary, PF, ESI, PT and TDS ledgers for each month before saving.</p>
        {!res.committed && <div className="actions" style={{ justifyContent: "space-between" }}>
          <label className="check"><input type="checkbox" checked={replace} onChange={(e) => { setReplace(e.target.checked); if (file) send(file, false, e.target.checked); }} /> Replace months already imported</label>
          <span className="row"><button onClick={() => { setRes(null); setFile(null); }}>Cancel</button>
            <button className="primary" disabled={res.problems.length > 0 || !res.rows} onClick={() => file && send(file, true)}>Save {res.months.length} month(s)</button></span>
        </div>}
      </div>}

      {d && d.months.length > 0 && <>
        <h2 style={{ margin: "26px 0 10px", fontSize: 18 }}>Loaded from the books</h2>
        <div className="tablewrap"><table>
          <thead><tr><th>Month</th><th className="num">People</th><th className="num">Gross pay</th><th className="num">Net pay</th><th>From file</th><th></th></tr></thead>
          <tbody>{d.months.map((m: any) => <tr key={m.month}><td><b>{monthLabel(m.month + "-01")}</b></td><td className="num">{m.people}</td><td className="num">{rs(m.gross)}</td><td className="num">{rs(m.net)}</td><td className="small muted">{m.file}</td>
            <td><button className="ghost" onClick={async () => {
              if (!(await ask(`Remove the ${monthLabel(m.month + "-01")} figures loaded from the books? Loan recoveries for that month are removed with them. You can load the month again.`, { confirmLabel: "Remove", danger: true }))) return;
              try { await api(`/api/history/${m.month}`, { method: "DELETE" }); h.reload(); toast("Removed"); } catch (e) { toast(errText(e), true); }
            }}>Remove</button></td></tr>)}</tbody>
        </table></div>
        <p className="small muted">Loaded months show in the registers, payslips, Form 16 and the year's tax working like any other finalised month. To correct one, upload the file again with "Replace months already imported" ticked.</p>
      </>}
    </>
  );
}
