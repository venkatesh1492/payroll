import { useEffect, useMemo, useRef, useState } from "react";
import { AttendoPanel } from "../components/Attendo";
import { api, ApiError, download, monthLabel, thisMonth } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";

const STATUS_LABEL: Record<string, string> = { PRESENT: "Present (ignore punches)", ABSENT: "Absent", HALF_DAY: "Half day (half absent)", LEAVE: "Paid leave", HALF_LEAVE: "Half-day leave" };
const CODE: Record<string, string> = { PRESENT: "P", ABSENT: "A", HALF_DAY: "½A", LEAVE: "L", HALF_LEAVE: "½L" };

const mins = (t?: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0);

export default function AttendancePage() {
  const { toast } = useApp();
  const [month, setMonth] = useState(thisMonth());
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const att = useLoad<any[]>(() => api(`/api/attendance?month=${month}`), [month]);
  const st = useLoad<any>(() => api("/api/settings"));
  const [importErr, setImportErr] = useState<{ msg: string; list?: string[] } | null>(null);
  const [cell, setCell] = useState<any>(null);
  const [ot, setOt] = useState(false);
  const { isAdmin } = useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = () => att.reload(); addEventListener("attendo-applied", f); return () => removeEventListener("attendo-applied", f); }, [att.reload]);

  const days = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const n = new Date(y, m, 0).getDate();
    return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  }, [month]);
  const offs: number[] = st.data?.settings.attendance.weekly_offs ?? [6];
  const holidays = new Set((st.data?.holidays ?? []).map((h: any) => h.day));
  const a = st.data?.settings.attendance;
  const lateAfter = a ? mins(a.work_start) + Number(a.grace_minutes) : 575;
  const endM = a ? mins(a.work_end) : 1110;
  const isOff = (d: string) => { const wd = (new Date(d + "T00:00:00").getDay() + 6) % 7; return offs.includes(wd) || holidays.has(d); };
  const map = useMemo(() => {
    const m = new Map<string, any>();
    (att.data || []).forEach((r) => m.set(`${r.employee_id}|${r.day}`, r));
    return m;
  }, [att.data]);
  const ms = month + "-01";
  const me = days[days.length - 1];
  const people = (emps.data || []).filter((e) => e.doj <= me && (!e.dol || e.dol >= ms));

  async function upload(f: File) {
    setImportErr(null);
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r: any = await api("/api/attendance/import", { form: fd });
      toast(`Imported ${r.mode} file: ${r.created} new day(s), ${r.updated} updated`);
      att.reload();
    } catch (e) {
      setImportErr({ msg: errText(e), list: e instanceof ApiError ? e.list : undefined });
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <>
      {ot && <OvertimeDialog month={month} onClose={() => { setOt(false); att.reload(); }} />}
      <div className="head">
        <div><h1>Attendance</h1><p>Pull punches from Attendo, then fix anything shown in red. A day with only one punch blocks payroll until it is marked.</p></div>
        <div className="row">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} aria-label="Month" />
          {isAdmin && <button onClick={() => setOt(true)}>Overtime approvals</button>}
          <button onClick={() => download("/api/attendance/template.csv").catch((e) => toast(errText(e), true))}>Download template</button>
          <button onClick={() => fileRef.current?.click()}>Import CSV</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </div>
      </div>
      <AttendoPanel />
      {importErr && <div className="note err"><b>{importErr.msg}</b>{importErr.list && <ul>{importErr.list.slice(0, 30).map((x) => <li key={x}>{x}</li>)}</ul>}</div>}
      <p className="small muted">
        Key: <span className="P">✓</span> on time, <span className="late">minutes</span> late beyond grace, <span className="A">A</span> absent or no punch, <span className="L">L</span> paid leave, <span className="miss" style={{ padding: "0 4px" }}>!</span> one punch only. Shaded columns are weekly offs and holidays. Click any day to edit.
      </p>
      <div className="tablewrap">
        <table className="att">
          <thead><tr><th className="nm">{monthLabel(ms)}</th>{days.map((d) => <th key={d} title={d}>{Number(d.slice(8))}</th>)}</tr></thead>
          <tbody>
            {people.map((e) => (
              <tr key={e.id}>
                <td className="nm"><b>{e.emp_code}</b> {e.name}</td>
                {days.map((d) => {
                  const inService = d >= e.doj && (!e.dol || d <= e.dol);
                  if (!inService) return <td key={d} className="off">–</td>;
                  const r = map.get(`${e.id}|${d}`);
                  const off = isOff(d);
                  const future = d >= new Date().toLocaleDateString("en-CA");
                  let cls = "c", txt = off || future ? "" : "A", title = d;
                  if (r?.status) { txt = CODE[r.status]; cls += r.status.includes("LEAVE") ? " L" : r.status === "PRESENT" ? " P" : " A"; title += `: ${STATUS_LABEL[r.status]}`; }
                  else if (r && (!r.in_time || !r.out_time)) { txt = "!"; cls += " miss"; title += ": one punch only"; }
                  else if (r) {
                    const late = mins(r.in_time) - lateAfter;
                    const early = endM - mins(r.out_time);
                    txt = late > 0 ? String(late) : early > 0 ? `-${early}` : "✓";
                    cls += late > 0 || early > 0 ? " late" : " P";
                    title += `: ${r.in_time} to ${r.out_time}`;
                  } else if (!off) { cls += " A"; title += ": no punch (absent)"; }
                  if (off) cls += " off";
                  return <td key={d} className={cls} title={title} onClick={() => setCell({ emp: e, day: d, r })}>{txt}</td>;
                })}
              </tr>
            ))}
            {people.length === 0 && <tr><td className="muted" colSpan={days.length + 1}>No one is in service this month.</td></tr>}
          </tbody>
        </table>
      </div>
      {cell && <DayDialog cell={cell} onClose={() => setCell(null)} onSaved={() => { setCell(null); att.reload(); }} />}
    </>
  );
}

function DayDialog({ cell, onClose, onSaved }: { cell: any; onClose: () => void; onSaved: () => void }) {
  const [i, setI] = useState(cell.r?.in_time || "");
  const [o, setO] = useState(cell.r?.out_time || "");
  const [s, setS] = useState(cell.r?.status || "");
  const [note, setNote] = useState(cell.r?.note || "");
  const [err, setErr] = useState("");
  async function save(clear = false) {
    try {
      await api("/api/attendance", { method: "PUT", body: clear ? { employee_id: cell.emp.id, day: cell.day } : { employee_id: cell.emp.id, day: cell.day, in_time: i || null, out_time: o || null, status: s || null, note } });
      onSaved();
    } catch (e) { setErr(errText(e)); }
  }
  return (
    <Modal title={`${cell.emp.name}, ${cell.day.split("-").reverse().join("-")}`} sub="Punch times are used for late, early and compensatory minutes. A status overrides the punches." onClose={onClose}>
      <div className="grid">
        <Field label="In"><input type="time" value={i} onChange={(e) => setI(e.target.value)} /></Field>
        <Field label="Out"><input type="time" value={o} onChange={(e) => setO(e.target.value)} /></Field>
        <Field label="Status">
          <select value={s} onChange={(e) => setS(e.target.value)}>
            <option value="">From punches</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
      </div>
      <div style={{ marginTop: 12 }}><Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for the change" /></Field></div>
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      <div className="actions">
        {cell.r && <button className="danger" onClick={() => save(true)}>Clear day</button>}
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={() => save()}>Save day</button>
      </div>
    </Modal>
  );
}

function OvertimeDialog({ month, onClose }: { month: string; onClose: () => void }) {
  const { toast } = useApp();
  const d = useLoad<any>(() => api(`/api/overtime?month=${month}`), [month]);
  const [mins_, setMins] = useState<Record<string, string>>({});
  const act = async (r: any, decision: string) => {
    try { await api("/api/overtime/decide", { body: { employee_id: r.employee_id, day: r.day, decision, minutes: mins_[r.employee_id + r.day] ?? r.extra_minutes } }); d.reload(); }
    catch (e) { toast(errText(e), true); }
  };
  const h = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  return (
    <Modal wide title={`Overtime, ${monthLabel(month + "-01")}`} sub="Days where someone stayed past their shift end. Approve only the time to be paid as overtime; approved minutes don't also earn compensatory minutes." onClose={onClose}>
      {d.data && !d.data.enabled && <div className="note warn">Overtime pay is off. Turn it on in Settings → Overtime before approving.</div>}
      {d.data && <p className="small muted">Pay: {d.data.rule.multiplier} × (monthly wages ÷ {d.data.rule.days_divisor} ÷ {d.data.rule.hours_per_day}) per hour. Shown from {d.data.rule.min_minutes} minutes past shift end.</p>}
      <div className="tablewrap" style={{ maxHeight: 420 }}><table>
        <thead><tr><th>Day</th><th>Person</th><th>In</th><th>Out</th><th>Shift ends</th><th className="num">Extra</th><th>Minutes to pay</th><th>Status</th><th></th></tr></thead>
        <tbody>{(d.data?.rows || []).map((r: any) => (
          <tr key={r.employee_id + r.day}><td>{r.day.split("-").reverse().join("-")}</td><td>{r.emp_code} {r.name}</td><td>{r.in_time}</td><td>{r.out_time}</td><td>{r.shift_end}</td>
            <td className="num">{h(r.extra_minutes)}</td>
            <td>{r.status === "PENDING" ? <input style={{ width: 80 }} inputMode="numeric" value={mins_[r.employee_id + r.day] ?? String(r.extra_minutes)} onChange={(e) => setMins({ ...mins_, [r.employee_id + r.day]: e.target.value })} /> : r.status === "APPROVED" ? h(r.approved_minutes) : "–"}</td>
            <td><span className={`tag ${r.status === "APPROVED" ? "ok" : r.status === "REJECTED" ? "err" : "warn"}`}>{r.status[0] + r.status.slice(1).toLowerCase()}</span></td>
            <td style={{ whiteSpace: "nowrap" }}>{r.status === "PENDING" ? <><button onClick={() => act(r, "APPROVE")} disabled={!d.data.enabled}>Approve</button> <button className="ghost" onClick={() => act(r, "REJECT")}>Reject</button></>
              : <>{r.status === "APPROVED" && <button className="ghost" onClick={() => { const v = window.prompt("Minutes to pay as overtime", String(r.approved_minutes)); if (v === null) return; setMins({ ...mins_, [r.employee_id + r.day]: v }); api("/api/overtime/decide", { body: { employee_id: r.employee_id, day: r.day, decision: "APPROVE", minutes: v } }).then(d.reload).catch((e) => toast(errText(e), true)); }}>Change</button>}
                {r.status === "REJECTED" && <button className="ghost" onClick={() => act(r, "APPROVE")} disabled={!d.data.enabled}>Approve</button>}
                <button className="ghost" onClick={() => act(r, "UNDO")}>Undo</button></>}</td></tr>))}
          {d.data && !d.data.rows.length && <tr><td colSpan={9} className="muted">No late stays this month.</td></tr>}</tbody>
      </table></div>
      <div className="actions"><button className="primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}
