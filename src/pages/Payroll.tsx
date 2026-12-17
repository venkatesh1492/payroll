import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, download, dmy, monthLabel, n2, rs, thisMonth } from "../api";
import { CATEGORY_LABEL, errText, Field, Modal, useApp, useLoad } from "../ui";

const NAME_ERRORS = ["probation", "pf_member", "pan", "bank", "tds_rate", "onboarding", "differential"];
const ERR_LABEL: Record<string, string> = {
  incentive: "Incentive", conveyance_actual: "Conveyance", arrears: "Arrears", arrears_flags: "Arrears PF/ESI/PT",
  advance: "Advance", net_pay: "Net pay", monthly_ctc: "CTC", attendance: "Attendance", probation: "Probation",
  pf_member: "PF membership", pan: "PAN", bank: "Bank", tds_rate: "TDS rate", onboarding: "Onboarding", differential: "Differential",
};

const fyStartYear = (mon: string) => { const [y, m] = mon.split("-").map(Number); return m >= 4 ? y : y - 1; };
const fyOf = (mon: string) => `${fyStartYear(mon)}-04-01`;
const fyLabelOf = (mon: string) => { const y = fyStartYear(mon); return `${y}-${String(y + 1).slice(2)}`; };

export default function PayrollPage() {
  const { month: m } = useParams();
  const month = m || thisMonth();
  const nav = useNavigate();
  const { isAdmin, toast, ask } = useApp();
  const runs = useLoad<any[]>(() => api("/api/payroll/runs"));
  const run = runs.data?.find((r) => r.month.startsWith(month));
  const [detail, setDetail] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<any>(null);
  const [reopen, setReopen] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    setDetail(null); setErr("");
    if (run) api(`/api/payroll/runs/${run.id}`).then(setDetail).catch((e) => setErr(errText(e)));
  }, [run?.id]);

  const [checks, setChecks] = useState(false);
  const [problems, setProblems] = useState<string[] | null>(null);
  const statFile = (path: string) => { toast("Preparing file…"); download(path).then(() => toast("File ready")).catch((e: any) => e?.list?.length ? setProblems([e.message, ...e.list]) : toast(errText(e), true)); };
  async function act(fn: () => Promise<any>, ok?: string) {
    setBusy(true); setErr("");
    try { const d = await fn(); if (d?.run) setDetail(d); if (ok) toast(ok); runs.reload(); }
    catch (e) { setErr(errText(e)); toast(errText(e), true); }
    finally { setBusy(false); }
  }

  const locked = detail?.run.status === "FINALIZED";
  const rows: any[] = detail?.rows || [];
  const issues = useMemo(() => rows.flatMap((r) => Object.entries(r.errors as Record<string, string[]>).flatMap(([k, msgs]) => msgs.map((msg) => ({ r, k, msg })))), [rows]);
  const warnings = useMemo(() => rows.flatMap((r) => (r.warnings as string[]).map((w) => ({ r, w }))), [rows]);
  const tot = (f: (r: any) => number) => rows.reduce((s, r) => s + Number(f(r) || 0), 0);
  const E = (r: any, k: string) => (r.line.earned?.[k] ?? 0);
  const allowances = (r: any) => E(r, "CONVEYANCE") + E(r, "SPECIAL") + E(r, "STAFF_WELFARE") + E(r, "OTHER") + Number(r.line.leave_encashment || 0);
  const basic = (r: any) => E(r, "BASIC") + E(r, "FEE") + E(r, "STIPEND");

  async function saveInput(r: any, patch: any) {
    const body = { ...r.inputs, ...patch };
    await act(() => api(`/api/payroll/runs/${detail.run.id}/inputs/${r.employee_id}`, { method: "PUT", body }));
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Payroll, {monthLabel(month + "-01")}</h1>
          <p>{!run ? "Not started." : locked ? `Finalised ${dmy(detail?.run.finalized_at)}. Locked: attendance, inputs and revisions for this month can't change.` : "Draft. Red cells must be fixed before an Admin can finalise."}</p>
        </div>
        <div className="row">
          <input type="month" value={month} onChange={(e) => nav(`/payroll/${e.target.value}`)} style={{ width: 170 }} aria-label="Payroll month" />
          {runs.data && runs.data.length > 0 && (
            <select style={{ width: 220 }} value="" onChange={(e) => e.target.value && nav(`/payroll/${e.target.value}`)} aria-label="Previous months">
              <option value="">Previous months…</option>
              {runs.data.map((r) => <option key={r.id} value={r.month.slice(0, 7)}>{monthLabel(r.month)}, {r.status === "FINALIZED" ? "finalised" : "draft"}</option>)}
            </select>
          )}
        </div>
      </div>
      {err && <div className="note err">{err}</div>}

      {runs.data && !run && (
        <div className="note">
          <p style={{ marginTop: 0 }}>Starting the month pulls in everyone in service, their attendance, advances and leave, and calculates a draft. Months run in order, so the previous month must be finalised first.</p>
          <button className="primary" disabled={busy} onClick={() => act(() => api("/api/payroll/runs", { body: { month } }), "Draft calculated")}>Start {monthLabel(month + "-01")} payroll</button>
        </div>
      )}

      {detail && (
        <div className="payroll-layout">
          <div className="tablewrap" style={{ maxHeight: "calc(100vh - 170px)" }}>
            <table className="ledger">
              <thead><tr>
                <th className="sticky1">Code</th><th className="sticky2">Name</th><th className="num">Paid days</th><th className="num">CTC</th>
                <th className="num">Basic</th><th className="num">DA</th><th className="num">HRA</th><th className="num">Allowances</th>
                <th className="num">Incentive</th><th className="num">Conveyance (actual)</th><th className="num">Arrears</th><th>Arrears: PF / ESI / PT</th>
                <th className="num">Gross pay</th><th className="num">PF</th><th className="num">ESI</th><th className="num">PT</th><th className="num">TDS</th>
                <th className="num">LOP</th><th className="num">Advance</th><th className="num">Net salary</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const e = r.errors as Record<string, string[]>;
                  const bad = (k: string) => (e[k] ? " bad" : "");
                  const nameBad = NAME_ERRORS.some((k) => e[k]);
                  const l = r.line;
                  return (
                    <tr key={r.employee_id} id={`row-${r.employee_id}`} className={r.has_errors ? "rowbad" : ""}>
                      <td className="sticky1">{r.emp_code}</td>
                      <td className={"sticky2 click" + (nameBad ? " bad" : "")} onClick={() => setOpen(r)} title="Open breakdown">
                        <b>{r.name}</b><div className="small muted">{CATEGORY_LABEL[r.category]}{l.statutory_share < 1 && r.category === "EMPLOYEE" ? ", probation" : ""}</div>
                      </td>
                      <td className={"num click" + bad("attendance")} onClick={() => setOpen(r)}>{n2(l.paid_days)}</td>
                      <td className={"num" + bad("monthly_ctc")}>{rs(l.monthly_ctc)}</td>
                      <td className="num">{rs(basic(r))}</td><td className="num">{rs(E(r, "DA"))}</td><td className="num">{rs(E(r, "HRA"))}</td>
                      <td className="num">{rs(allowances(r))}</td>
                      <MoneyIn r={r} k="incentive" bad={!!e.incentive} locked={locked} onSave={saveInput} />
                      <MoneyIn r={r} k="conveyance_actual" bad={!!e.conveyance_actual} locked={locked} onSave={saveInput} />
                      <MoneyIn r={r} k="arrears" bad={!!e.arrears} locked={locked} onSave={saveInput} extra={l.differential ? `+ ₹${rs(l.differential)} differential` : ""} />
                      <td className={bad("arrears_flags")}>
                        {Number(r.inputs?.arrears) > 0 ? (
                          <div className="flags">
                            {(["arrears_pf", "arrears_esi", "arrears_pt"] as const).map((k) => {
                              const v = r.inputs?.[k];
                              return <button key={k} disabled={locked} className={v === true ? "on" : v === null ? "unset" : ""}
                                title={`${k.split("_")[1].toUpperCase()}: ${v === null ? "not chosen" : v ? "yes" : "no"} (click to change)`}
                                onClick={() => saveInput(r, { [k]: v === true ? false : true })}>{k.split("_")[1].toUpperCase()}{v === null ? "?" : v ? "✓" : "✗"}</button>;
                            })}
                          </div>
                        ) : <span className="muted small">n/a</span>}
                      </td>
                      <td className="num">{rs(l.gross_pay)}</td>
                      <td className="num">{rs(l.pf_employee)}</td><td className="num">{rs(l.esi_employee)}</td><td className="num">{rs(l.pt)}</td><td className="num">{l.tds_not_deducted > 0 ? <span title={`TDS of ₹${rs(l.tds_not_deducted)} not deducted; goes into the Form 149 working`}>0 <span className="tag">F149</span></span> : rs(l.tds)}</td>
                      <td className="num" title={`${n2(l.lop_days)} day(s)`}>{rs(l.lop_amount)}</td>
                      <MoneyIn r={r} k="advance_override" bad={!!e.advance} locked={locked} onSave={saveInput} placeholder={rs(l.advance_deduction)} optional
                        extra={l.advance_balance_after > 0 || l.advance_deduction > 0 ? `bal ₹${rs(l.advance_balance_after)}` : ""} />
                      <td className={"num net" + bad("net_pay")}>{rs(l.net_pay)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td className="sticky1"></td><td className="sticky2">Total ({rows.length})</td><td></td>
                <td className="num">{rs(tot((r) => r.line.monthly_ctc))}</td><td className="num">{rs(tot(basic))}</td><td className="num">{rs(tot((r) => E(r, "DA")))}</td>
                <td className="num">{rs(tot((r) => E(r, "HRA")))}</td><td className="num">{rs(tot(allowances))}</td>
                <td className="num">{rs(tot((r) => r.line.incentive))}</td><td className="num">{rs(tot((r) => r.line.conveyance_actual))}</td>
                <td className="num">{rs(tot((r) => r.line.arrears + r.line.differential))}</td><td></td>
                <td className="num">{rs(tot((r) => r.line.gross_pay))}</td><td className="num">{rs(tot((r) => r.line.pf_employee))}</td>
                <td className="num">{rs(tot((r) => r.line.esi_employee))}</td><td className="num">{rs(tot((r) => r.line.pt))}</td><td className="num">{rs(tot((r) => r.line.tds))}</td>
                <td className="num">{rs(tot((r) => r.line.lop_amount))}</td><td className="num">{rs(tot((r) => r.line.advance_deduction))}</td>
                <td className="num">{rs(tot((r) => r.line.net_pay))}</td>
              </tr></tfoot>
            </table>
          </div>

          <aside className="rail">
            <div className="box goldbar">
              <div className="total"><small>Net salary payable</small>₹{rs(detail.run.net_total)}</div>
              <p className="small muted" style={{ marginBottom: 0 }}>Gross ₹{rs(detail.run.gross_total)}. Employer cost ₹{rs(tot((r) => r.line.employer_cost))}.</p>
            </div>
            <div className="box">
              {issues.length === 0
                ? <p style={{ margin: 0 }} className={locked ? "" : "tag ok"}>{locked ? "Finalised." : "No blocking issues. Ready to finalise."}</p>
                : <><h3>{issues.length} blocking issue{issues.length > 1 ? "s" : ""}</h3>
                  <ul className="issues">{issues.slice(0, 200).map((x, i) => (
                    <li key={i}><b>{x.r.emp_code} {ERR_LABEL[x.k] ?? x.k}:</b> {x.msg}{" "}
                      <button onClick={() => { document.getElementById(`row-${x.r.employee_id}`)?.scrollIntoView({ block: "center" }); }}>Show</button></li>
                  ))}</ul></>}
              {warnings.length > 0 && <details style={{ marginTop: 10 }}><summary className="small">{warnings.length} note(s) that don't block</summary>
                <ul className="issues">{warnings.map((x, i) => <li key={i}><span className="muted">{x.r.emp_code}:</span> {x.w}</li>)}</ul></details>}
            </div>
            <div className="box" style={{ display: "grid", gap: 8 }}>
              {!locked && <>
                <button disabled={busy} onClick={() => act(() => api(`/api/payroll/runs/${detail.run.id}/compute`, { method: "POST" }), "Recalculated with the latest attendance and master data")}>Recalculate</button>
                <button disabled={busy || !issues.some((x) => ["incentive", "conveyance_actual", "arrears"].includes(x.k))}
                  onClick={async () => { if (await ask("Set every blank Incentive, Conveyance and Arrears cell to 0? This is recorded in the audit log.", { confirmLabel: "Set blanks to 0" })) act(() => api(`/api/payroll/runs/${detail.run.id}/fill-zero`, { method: "POST" }), "Blank cells set to 0"); }}>
                  Set blank variable cells to 0</button>
                {isAdmin && <button className="primary" disabled={busy || issues.length > 0}
                  onClick={async () => { if (await ask(`Finalise ${monthLabel(month + "-01")}? The month will be locked and advance recoveries recorded.`, { confirmLabel: "Finalise payroll" })) act(() => api(`/api/payroll/runs/${detail.run.id}/finalize`, { method: "POST" }), "Payroll finalised"); }}>
                  Finalise payroll</button>}
                {!isAdmin && <p className="small muted" style={{ margin: 0 }}>An Admin finalises the month.</p>}
              </>}
              <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${detail.run.id}/register.xlsx`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Download register (Excel)</button>
              <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${detail.run.id}/register.pdf`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Download register (PDF)</button>
              <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${detail.run.id}/payslips.pdf`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Download all payslips (PDF)</button>
              {locked && <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${detail.run.id}/payslips.zip`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Payslips as separate files (ZIP)</button>}
              {isAdmin && locked && <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${detail.run.id}/bank.xlsx`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Download bank transfer file</button>}
              {isAdmin && <button onClick={() => { toast("Preparing file…"); download(`/api/reports/form149.xlsx?fy=${fyOf(detail.run.id)}`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Form 149 working, FY {fyLabelOf(detail.run.id)} (Excel)</button>}
              {isAdmin && locked && <>
                <button onClick={() => statFile(`/api/payroll/runs/${detail.run.id}/ecr.txt`)}>PF ECR file</button>
                <button onClick={() => statFile(`/api/payroll/runs/${detail.run.id}/esic.xlsx`)}>ESIC contribution sheet</button>
                <button onClick={() => statFile(`/api/payroll/runs/${detail.run.id}/vouchers.pdf`)}>Consultant and partner vouchers</button>
              </>}
              <button onClick={() => setChecks(true)}>Checks and comparison with last month</button>
              {isAdmin && locked && <button className="danger" onClick={() => setReopen(true)}>Reopen month</button>}
              {!locked && <p className="small muted" style={{ margin: 0 }}>Downloads before finalising are marked DRAFT.</p>}
            </div>
          </aside>
        </div>
      )}

      {checks && detail && <ChecksDialog month={detail.run.id} onClose={() => setChecks(false)} />}
      {problems && <Modal title="Fix these first" onClose={() => setProblems(null)}><ul>{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        <div className="actions"><button className="primary" onClick={() => setProblems(null)}>OK</button></div></Modal>}
      {open && <Breakdown r={rows.find((x) => x.employee_id === open.employee_id) || open} runId={detail.run.id} onClose={() => setOpen(null)} />}
      {reopen && <ReopenDialog onClose={() => setReopen(false)} onConfirm={(reason) => { setReopen(false); act(() => api(`/api/payroll/runs/${detail.run.id}/reopen`, { body: { reason } }), "Month reopened"); }} />}
    </>
  );
}

function MoneyIn({ r, k, bad, locked, onSave, placeholder, optional, extra }: { r: any; k: string; bad: boolean; locked: boolean; onSave: (r: any, p: any) => void; placeholder?: string; optional?: boolean; extra?: string }) {
  const v = r.inputs?.[k];
  const [val, setVal] = useState(v === null || v === undefined ? "" : String(v));
  useEffect(() => { setVal(v === null || v === undefined ? "" : String(v)); }, [v]);
  const commit = () => {
    const nv = val.trim() === "" ? null : Number(val.replace(/,/g, ""));
    if (nv !== null && (isNaN(nv) || nv < 0)) { setVal(v === null ? "" : String(v)); return; }
    if (nv !== (v ?? null)) onSave(r, { [k]: nv });
  };
  return (
    <td className={"in" + (bad ? " bad" : "")}>
      <input aria-label={`${k} for ${r.name}`} inputMode="decimal" value={val} disabled={locked}
        placeholder={placeholder ?? (optional ? "" : "enter")} onChange={(e) => setVal(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      {extra && <div className="small muted" style={{ textAlign: "right", paddingRight: 6 }}>{extra}</div>}
    </td>
  );
}

function Breakdown({ r, runId, onClose }: { r: any; runId: number; onClose: () => void }) {
  const { toast } = useApp();
  const l = r.line, a = l.attendance;
  const rowsE: [string, number][] = ([
    ["Basic", l.earned.BASIC], ["DA", l.earned.DA], ["HRA", l.earned.HRA], ["Conveyance (fixed)", l.earned.CONVEYANCE],
    ["Special allowance", l.earned.SPECIAL], ["Staff welfare allowance", l.earned.STAFF_WELFARE], ["Other allowance", l.earned.OTHER],
    ["Professional fee", l.earned.FEE], ["Stipend", l.earned.STIPEND], ["Incentive", l.incentive], ["Conveyance (actual)", l.conveyance_actual],
    ["Arrears", l.arrears], ["Probation differential", l.differential], ["Leave encashment", l.leave_encashment],
  ] as [string, number][]).filter(([, v]) => v);
  const rowsD: [string, number][] = ([["PF", l.pf_employee], ["ESI", l.esi_employee], ["Professional tax", l.pt], ["TDS", l.tds], ["Advance recovery", l.advance_deduction]] as [string, number][]).filter(([, v]) => v);
  return (
    <Modal wide title={`${r.name} (${r.emp_code})`} sub={`Full-month gross ₹${rs(l.full_gross)} on CTC ₹${rs(l.monthly_ctc)}.`} onClose={onClose}>
      {Object.keys(r.errors).length > 0 && <div className="note err"><ul style={{ margin: 0 }}>{Object.values(r.errors as Record<string, string[]>).flat().map((m, i) => <li key={i}>{m}</li>)}</ul></div>}
      {r.warnings.length > 0 && <div className="note warn"><ul style={{ margin: 0 }}>{r.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul></div>}
      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <div className="tablewrap"><table><thead><tr><th>Earnings</th><th className="num">₹</th></tr></thead><tbody>
          {rowsE.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{rs(v)}</td></tr>)}
          <tr><td><b>Gross pay</b></td><td className="num"><b>{rs(l.gross_pay)}</b></td></tr>
        </tbody></table></div>
        <div className="tablewrap"><table><thead><tr><th>Deductions</th><th className="num">₹</th></tr></thead><tbody>
          {rowsD.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{rs(v)}</td></tr>)}
          {rowsD.length === 0 && <tr><td className="muted" colSpan={2}>None</td></tr>}
          <tr><td><b>Net salary</b></td><td className="num"><b>{rs(l.net_pay)}</b></td></tr>
        </tbody></table></div>
      </div>
      <h3 style={{ margin: "18px 0 8px" }}>How it was worked out</h3>
      <dl className="kv">
        {l.tds_not_deducted > 0 && <><dt>TDS</dt><dd>Not deducted by choice: ₹{rs(l.tds_not_deducted)} goes into the Form 149 working for the year.</dd></>}
        <dt>Days</dt><dd>{l.service_days} of {l.calendar_days} in service; {n2(l.paid_days)} paid; LOP {n2(l.lop_days)} day(s) = ₹{rs(l.lop_amount)}{l.prorata_reduction ? `; ₹${rs(l.prorata_reduction)} not in service` : ""}</dd>
        <dt>Attendance</dt><dd>{a.working_days} working days, {n2(a.present_days)} present, {n2(a.absent_days)} absent, {n2(a.leave_availed)} paid leave{a.leave_shortfall ? `, ${n2(a.leave_shortfall)} leave without balance` : ""}</dd>
        <dt>Late minutes</dt><dd>{a.late_minutes} beyond grace; {a.late_allowed} allowed; {a.late_excess_minutes} deducted</dd>
        <dt>Early exits</dt><dd>{a.early_minutes} min; covered by comp minutes {a.comp_used}; {a.uncovered_early_minutes} deducted</dd>
        <dt>Comp minutes</dt><dd>{a.comp_opening} opening + {a.comp_earned} earned after 7:30 pm − {a.comp_used} used = {a.comp_closing} carried</dd>
        <dt>Leave balance</dt><dd>{n2(a.leave_balance_after)} day(s) after this month</dd>
        {r.category === "EMPLOYEE" && <>
          <dt>Code wages</dt><dd>₹{rs(l.code_wages_full)} full month{l.code_wages_addback ? ` (includes ₹${rs(l.code_wages_addback)} 50% add-back)` : ""}</dd>
          <dt>PF</dt><dd>On ₹{rs(l.pf_wages)}: employee ₹{rs(l.pf_employee)}, employer ₹{rs(l.pf_employer)}</dd>
          <dt>ESI</dt><dd>{l.esi_wages ? `On ₹${rs(l.esi_wages)}: employee ₹${rs(l.esi_employee)}, employer ₹${rs(l.esi_employer)}` : "Not applicable"}</dd>
          <dt>PT</dt><dd>PT-able pay this month ₹{rs(l.pt_gross)}; deducted ₹{rs(l.pt)} (half-yearly slab)</dd>
          <dt>Statutory share</dt><dd>{Math.round(l.statutory_share * 100)}% of the month after probation</dd>
        </>}
      </dl>
      <div className="actions">
        <button onClick={() => { toast("Preparing file…"); download(`/api/payroll/runs/${runId}/payslips.pdf?employee_id=${r.employee_id}`).then(() => toast("File ready")).catch((e) => toast(errText(e), true)); }}>Download payslip</button>
        <button className="primary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

function ReopenDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <Modal title="Reopen this month" sub="Only the latest month can be reopened. Advance recoveries are reversed until you finalise again." onClose={onClose}>
      <Field label="Reason (recorded in the audit log)"><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="danger" disabled={reason.trim().length < 5} onClick={() => onConfirm(reason)}>Reopen month</button></div>
    </Modal>
  );
}

function ChecksDialog({ month, onClose }: { month: string; onClose: () => void }) {
  const { data, error } = useLoad<any>(() => api(`/api/payroll/runs/${month}/checks`), [month]);
  const cls: Record<string, string> = { error: "err", warn: "", info: "ok" };
  const lbl: Record<string, string> = { error: "Fix", warn: "Check", info: "Note" };
  return (
    <Modal wide title={`Checks for ${monthLabel(month + "-01")}`} sub={data?.prev_month ? `Compared with ${monthLabel(data.prev_month + "-01")} (finalised)` : "No finalised previous month to compare with."} onClose={onClose}>
      {error && <div className="note err">{error}</div>}
      {data && <>
        {data.checks.length === 0 ? <p>Nothing unusual found.</p> :
          <ul className="issues">{data.checks.map((c: any, i: number) => <li key={i}><span className={`tag ${cls[c.level]}`}>{lbl[c.level]}</span> <b>{c.who}:</b> {c.msg}</li>)}</ul>}
        <h3>Month on month</h3>
        <div className="tablewrap"><table>
          <thead><tr><th>Code</th><th>Name</th><th className="num">Gross, last month</th><th className="num">Gross</th><th className="num">Net, last month</th><th className="num">Net</th><th className="num">Change in net</th></tr></thead>
          <tbody>{data.diff.map((d: any) => <tr key={d.emp_code}><td>{d.emp_code}</td><td>{d.name}</td><td className="num">{rs(d.prev_gross)}</td><td className="num">{rs(d.gross)}</td>
            <td className="num">{rs(d.prev_net)}</td><td className="num">{rs(d.net)}</td><td className="num">{d.prev_net !== null && d.net !== null ? rs(d.net - d.prev_net) : "–"}</td></tr>)}</tbody>
        </table></div>
      </>}
      <div className="actions"><button className="primary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
