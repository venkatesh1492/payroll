import { useEffect, useRef, useState } from "react";
import { api, dmy } from "../api";
import { errText, Modal, useApp, useLoad } from "../ui";

export const ATTENDO_ORIGIN = "https://payroll.petpooja.com";
const PAYROLL = typeof location !== "undefined" ? location.origin : "https://payroll.svtvp.in";

/**
 * Bookmark the browser runs on the Attendo Daily Punch Report. It presses the page's own Search button, takes the report the page
 * receives (with Attendo's own sign-in, which never leaves Attendo) and passes the rows to this payroll window.
 */
export function bookmarkletCode(target = PAYROLL) {
  const src = `(()=>{const T=${JSON.stringify(target)};
if(!/petpooja\\.com$|attendohr\\.com$/.test(location.hostname)){alert('Open Attendo (payroll.petpooja.com) and sign in first.');return;}
if(!/daily-punch/.test(location.pathname)){location.href='/daily-punch-report';alert('Opening the Daily Punch Report. Click the bookmark again once it has loaded.');return;}
const send=d=>{let w=window.opener&&!window.opener.closed?window.opener:null;if(!w)w=window.open(T+'/?attendo=1','svtvp_payroll');let n=0,done=false;
const iv=setInterval(()=>{try{w.postMessage(d,T)}catch(e){}if(++n>60){clearInterval(iv);if(!done)alert('Payroll did not answer. Sign in to SVTVP Payroll and click the bookmark again.')}},500);
addEventListener('message',e=>{if(e.origin===T&&e.data==='svtvp-attendo-ok'&&!done){done=true;clearInterval(iv);alert('Sent '+d.rows.length+' people ('+d.from+' to '+d.to+') to SVTVP Payroll. Review and apply it there.')}})};
const grab=(t,b)=>{try{const j=JSON.parse(t),q=JSON.parse(b||'{}');if(j&&Array.isArray(j.data))send({type:'svtvp-attendo',rows:j.data,from:q.filter_start_date,to:q.filter_end_date})}catch(e){}};
const P=XMLHttpRequest.prototype,oo=P.open,os=P.send,of=window.fetch;
P.open=function(m,u){this.__u=u;return oo.apply(this,arguments)};
P.send=function(b){if(String(this.__u).includes('daily_punch')){this.addEventListener('load',()=>{grab(this.responseText,b);P.open=oo;P.send=os})}return os.apply(this,arguments)};
window.fetch=async function(u,o){const r=await of.apply(this,arguments);if(String((u&&u.url)||u).includes('daily_punch')){r.clone().text().then(t=>grab(t,o&&o.body));window.fetch=of}return r};
const btn=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Search');
if(btn)btn.click();else alert('The Search button was not found on this page. Choose the dates and press Search, then click the bookmark again.');})()`;
  return "javascript:" + encodeURIComponent(src.replace(/\n/g, ""));
}

/** Listens for Attendo data sent by the bookmark and shows it for review. Mounted once in the app shell. */
export function AttendoReceiver() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== ATTENDO_ORIGIN || !e.data || e.data.type !== "svtvp-attendo" || !Array.isArray(e.data.rows)) return;
      try { (e.source as Window)?.postMessage("svtvp-attendo-ok", e.origin); } catch { /* */ }
      setData((cur: any) => cur || { rows: e.data.rows, from: e.data.from, to: e.data.to });
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, []);
  if (!data) return null;
  return <AttendoPreview payload={data} onClose={() => setData(null)} />;
}

export function AttendoPreview({ payload, onClose }: { payload: any; onClose: () => void }) {
  const { toast } = useApp();
  const [res, setRes] = useState<any>(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [map, setMap] = useState<Record<string, string>>({});
  const emps = useLoad<any[]>(() => api("/api/employees"));
  const run = async (apply: boolean) => {
    setBusy(true); setErr("");
    try {
      const r = await api<any>("/api/attendance/attendo", { body: { rows: payload.rows, from: payload.from, to: payload.to, apply, map, via: payload.via || "bookmark" } });
      setRes(r);
      if (apply) { toast(`Attendance updated for ${r.people.length} people (${r.days} days)`); window.dispatchEvent(new Event("attendo-applied")); onClose(); }
    } catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  useEffect(() => { run(false); /* eslint-disable-next-line */ }, [JSON.stringify(map)]);
  return (
    <Modal wide title="Attendance from Attendo" sub={`${dmy(payload.from)} to ${dmy(payload.to)}. Check the matches, then apply. Days already finalised, and days entered by hand here, are left as they are.`} onClose={onClose}>
      {err && <div className="note err">{err}</div>}
      {!res && !err && <p className="muted">Matching people…</p>}
      {res && <>
        <div className="split" style={{ marginBottom: 14 }}>
          <div><b>{res.people.length}</b><span>people matched</span></div>
          <div><b>{res.days}</b><span>days to update</span></div>
          <div><b>{res.absents}</b><span>absent days (no punch)</span></div>
          {res.kept_manual > 0 && <div><b>{res.kept_manual}</b><span>hand-entered days kept</span></div>}
          {res.skipped_locked > 0 && <div><b>{res.skipped_locked}</b><span>days in finalised months skipped</span></div>}
        </div>
        {res.unmatched.length > 0 && <div className="note warn"><b>Not matched to anyone in payroll</b>
          <div className="small" style={{ margin: "4px 0 8px" }}>Choose the person, or leave as "Ignore" (for example, partners who are not on payroll). The link is remembered.</div>
          {res.unmatched.map((u: any) => (
            <div key={u.code} className="row" style={{ marginTop: 6 }}><span style={{ minWidth: 220 }}>{u.name} <span className="muted">(Attendo {u.code})</span>{u.note ? <span className="small muted"> {u.note}</span> : null}</span>
              <select style={{ maxWidth: 260 }} value={map[u.code] || ""} onChange={(e) => setMap({ ...map, [u.code]: e.target.value })}>
                <option value="">Ignore</option>{(emps.data || []).map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.name}</option>)}</select></div>))}
        </div>}
        <div className="tablewrap" style={{ maxHeight: 340 }}><table>
          <thead><tr><th>Person</th><th>Attendo</th><th>Matched by</th><th className="num">Present</th><th className="num">One punch only</th><th className="num">Absent</th><th className="num">Leave</th><th>Notes</th></tr></thead>
          <tbody>{res.people.map((p: any) => <tr key={p.employee_id}><td><b>{p.name}</b><div className="small muted">{p.emp_code}</div></td><td className="small">{p.attendo_name} ({p.attendo_code})</td>
            <td className="small">{p.matched_by}</td><td className="num">{p.present}</td><td className="num">{p.single_punch ? <span className="tag warn">{p.single_punch}</span> : 0}</td>
            <td className="num">{p.absent}</td><td className="num">{p.leave}</td><td className="small">{[...(p.kept_manual ? [`${p.kept_manual} hand-entered kept`] : []), ...p.notes].join("; ")}</td></tr>)}</tbody>
        </table></div>
        <p className="small muted" style={{ marginTop: 8 }}>A day with only one punch keeps the in-time and needs the out-time before payroll can be finalised. Days with no punch become Absent unless they are weekly offs or holidays.</p>
      </>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!res || busy} onClick={() => run(true)}>{busy ? "Applying…" : "Apply to attendance"}</button></div>
    </Modal>
  );
}

export function AttendoPanel() {
  const status = useLoad<any>(() => api("/api/attendance/attendo/status"));
  useEffect(() => { const f = () => status.reload(); addEventListener("attendo-applied", f); return () => removeEventListener("attendo-applied", f); }, [status.reload]);
  const [setup, setSetup] = useState(false);
  const s = status.data;
  return (
    <div className="attendo">
      <div className="attendo-mark">A</div>
      <div className="grow">
        <b>Attendo (Petpooja)</b>
        <span>{s ? `Last updated ${new Date(s.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by ${s.via === "scheduled" ? "the nightly sync" : s.by_name}: ${s.people} people, ${s.days} days (${dmy(s.from)} to ${dmy(s.to)}).` : "Not linked yet."}</span>
      </div>
      <button className="primary" onClick={() => { window.open(`${ATTENDO_ORIGIN}/daily-punch-report`, "attendo"); }}>Pull from Attendo</button>
      <button className="ghost" onClick={() => setSetup(true)}>How it works</button>
      {setup && <BookmarkSetup onClose={() => setSetup(false)} />}
    </div>
  );
}

function BookmarkSetup({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => { ref.current?.setAttribute("href", bookmarkletCode()); }, []);
  return (
    <Modal wide title="Linking Attendo" sub="Attendo has no public API, so payroll reads the Daily Punch Report from your signed-in Attendo tab." onClose={onClose}>
      <ol className="steps">
        <li><b>Once:</b> drag this button to your browser's bookmarks bar: <a ref={ref} className="bookmarklet" onClick={(e) => { e.preventDefault(); alert("Drag this button to the bookmarks bar instead of clicking it."); }}>Send to SVTVP Payroll</a></li>
        <li><b>Each time:</b> click <b>Pull from Attendo</b> here. Attendo's Daily Punch Report opens (sign in if asked). Change the dates if you need another period.</li>
        <li>Click the <b>Send to SVTVP Payroll</b> bookmark. The report comes back to this tab; check the matches and click <b>Apply</b>.</li>
      </ol>
      <div className="note">Attendo can change its screens without notice. If it does, the bookmark tells you it could not find the report, and you can still enter or import attendance here as before.</div>
      <p className="small muted">The bookmark uses Attendo's own sign-in inside the Attendo tab. Your Attendo password is never stored in payroll, and only the punch report is passed across.</p>
      <div className="actions"><button className="primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}
