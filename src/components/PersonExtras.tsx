import { useState } from "react";
import { api, dmy, download } from "../api";
import { errText, Field, Modal, useApp, useLoad } from "../ui";
import { UploadDoc } from "../pages/Portal";

const TYPES: [string, string][] = [["OFFER", "Offer letter"], ["APPOINTMENT", "Appointment letter"], ["CONFIRMATION", "Confirmation letter"],
  ["EXPERIENCE", "Experience certificate"], ["RELIEVING", "Relieving letter"], ["SALARY_CERTIFICATE", "Salary certificate"]];

export function Letters({ e }: { e: any }) {
  const { isAdmin, toast, ask } = useApp();
  const list = useLoad<any[]>(() => api(`/api/letters?employee_id=${e.id}`), [e.id]);
  const [draft, setDraft] = useState<any>(null);
  const [replaces, setReplaces] = useState<string | null>(null);
  const start = async (type: string) => { try { setDraft(await api("/api/letters/draft", { body: { type, employee_id: e.id } })); } catch (x) { toast(errText(x), true); } };
  return (
    <>
      <p className="small muted" style={{ maxWidth: 720 }}>Each letter carries a QR code. Anyone who scans it sees whether the firm issued it and whether it has been revoked, with the reference, name and date only (never the letter's contents).</p>
      {isAdmin && <div className="btnrow" style={{ marginBottom: 12 }}>{TYPES.map(([k, l]) => <button key={k} onClick={() => start(k)}>{l}</button>)}</div>}
      <div className="tablewrap"><table><thead><tr><th>Letter</th><th>Reference</th><th>Date</th><th>Issued by</th><th>Status</th><th></th></tr></thead>
        <tbody>{(list.data || []).map((l) => <tr key={l.id}><td>{l.title}</td><td>{l.ref_no}</td><td>{dmy(l.letter_date)}</td><td>{l.issued_by_name}</td>
          <td><span className={`tag ${l.status === "ISSUED" ? "ok" : "err"}`}>{l.status === "ISSUED" ? "Issued" : "Revoked"}</span>{l.revoke_reason && <div className="small muted">{l.revoke_reason}</div>}</td>
          <td style={{ whiteSpace: "nowrap" }}><button onClick={() => download(`/api/letters/${l.id}/pdf`).catch((x) => toast(errText(x), true))}>PDF</button>{" "}
            {isAdmin && l.status === "ISSUED" && <button className="ghost" onClick={() => { setReplaces(l.id); setDraft({ type: l.type, title: l.title, subject: l.subject, body: l.body, signatory: l.signatory, signatory_title: l.signatory_title }); }}>Edit and reissue</button>}
            {isAdmin && l.status === "ISSUED" && <button className="ghost" onClick={async () => {
              const reason = window.prompt("Why is this letter being revoked? (The check page will show it as revoked.)");
              if (!reason) return;
              if (!(await ask(`Revoke ${l.ref_no}?`, { danger: true, confirmLabel: "Revoke" }))) return;
              try { await api(`/api/letters/${l.id}/revoke`, { body: { reason } }); list.reload(); } catch (x) { toast(errText(x), true); }
            }}>Revoke</button>}</td></tr>)}
          {list.data && !list.data.length && <tr><td colSpan={6} className="muted">No letters issued yet.</td></tr>}</tbody></table></div>
      {draft && <IssueLetter e={e} draft={draft} replaces={replaces} onClose={() => { setDraft(null); setReplaces(null); }} onDone={(id) => { setDraft(null); setReplaces(null); list.reload(); download(`/api/letters/${id}/pdf`).catch(() => {}); }} />}
    </>
  );
}

function IssueLetter({ e, draft, onClose, onDone, replaces }: { e: any; draft: any; onClose: () => void; onDone: (id: string) => void; replaces?: string | null }) {
  const { ask } = useApp();
  const [f, setF] = useState({ subject: draft.subject, body: draft.body, letter_date: new Date().toISOString().slice(0, 10), signatory: draft.signatory, signatory_title: draft.signatory_title, visible_to_employee: true });
  const [errs, setErrs] = useState<Record<string, string>>({}), [err, setErr] = useState("");
  const left = (f.body.match(/\[[^\]]{2,60}\]/g) || []);
  return (
    <Modal wide title={`${draft.title} for ${e.name}`} sub={replaces ? "Issuing this creates a new reference and QR code; the earlier letter is marked as replaced, so anyone checking it is told." : "Edit the text as needed. Text in [square brackets] is a blank to fill."} onClose={onClose}>
      <div className="grid">
        <Field label="Letter date"><input type="date" value={f.letter_date} onChange={(x) => setF({ ...f, letter_date: x.target.value })} /></Field>
        <Field label="Signed by" error={errs.signatory}><input value={f.signatory} onChange={(x) => setF({ ...f, signatory: x.target.value })} placeholder="Name" /></Field>
        <Field label="Signatory's title"><input value={f.signatory_title} onChange={(x) => setF({ ...f, signatory_title: x.target.value })} placeholder="Partner" /></Field>
      </div>
      <Field label="Subject"><input value={f.subject} onChange={(x) => setF({ ...f, subject: x.target.value })} /></Field>
      <Field label="Letter text" error={errs.body}><textarea rows={16} value={f.body} onChange={(x) => setF({ ...f, body: x.target.value })} style={{ fontFamily: "inherit" }} /></Field>
      {left.length > 0 && <div className="note warn">Blanks still in the text: {left.join(", ")}</div>}
      <label className="check"><input type="checkbox" checked={f.visible_to_employee} onChange={(x) => setF({ ...f, visible_to_employee: x.target.checked })} /> Show on the employee's portal</label>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={async () => {
        setErrs({}); setErr("");
        if (left.length && !(await ask(`The letter still has ${left.length} blank(s) in [square brackets]. Issue it anyway?`, { confirmLabel: "Issue as it is" }))) return;
        try { const r = await api<any>("/api/letters", { body: { ...f, type: draft.type, employee_id: e.id, allow_placeholders: left.length > 0, replaces: replaces || undefined } }); onDone(r.id); }
        catch (x: any) { if (x?.fields) setErrs(x.fields); else setErr(errText(x)); }
      }}>{replaces ? "Issue replacement" : "Issue letter"}</button></div>
    </Modal>
  );
}

export function Documents({ e }: { e: any }) {
  const { isAdmin, toast, ask } = useApp();
  const list = useLoad<any[]>(() => api(`/api/documents?employee_id=${e.id}`), [e.id]);
  const [up, setUp] = useState(false), [vis, setVis] = useState(true);
  return (
    <>
      <div className="btnrow" style={{ marginBottom: 12 }}><button onClick={() => setUp(true)}>Upload a document</button></div>
      <div className="tablewrap"><table><thead><tr><th>Title</th><th>File</th><th>Added</th><th>By</th><th>Employee sees it</th><th></th></tr></thead>
        <tbody>{(list.data || []).map((d) => <tr key={d.id}><td>{d.title}</td><td className="small">{d.name} ({Math.round(d.size / 1024)} KB)</td><td>{dmy(d.uploaded_at)}</td>
          <td>{d.source === "EMPLOYEE" ? "Employee" : d.uploaded_by_name}</td><td>{d.visible_to_employee ? "Yes" : "No"}</td>
          <td style={{ whiteSpace: "nowrap" }}><button onClick={() => download(`/api/documents/${d.id}`).catch((x) => toast(errText(x), true))}>Download</button>{" "}
            <button className="ghost" onClick={async () => { const t = window.prompt("Document title", d.title); if (t === null) return; await api(`/api/documents/${d.id}`, { method: "PUT", body: { title: t } }); list.reload(); }}>Rename</button>
            <button className="ghost" onClick={async () => { await api(`/api/documents/${d.id}`, { method: "PUT", body: { visible_to_employee: !d.visible_to_employee } }); list.reload(); }}>{d.visible_to_employee ? "Hide from employee" : "Show to employee"}</button>
            {isAdmin && <button className="ghost" onClick={async () => { if (!(await ask(`Delete ${d.title}?`, { danger: true, confirmLabel: "Delete" }))) return; await api(`/api/documents/${d.id}`, { method: "DELETE" }); list.reload(); }}>Delete</button>}</td></tr>)}
          {list.data && !list.data.length && <tr><td colSpan={6} className="muted">No documents yet.</td></tr>}</tbody></table></div>
      {up && <UploadDoc office onClose={() => setUp(false)} onDone={() => { setUp(false); list.reload(); }}
        extra={<label className="check"><input type="checkbox" checked={vis} onChange={(x) => setVis(x.target.checked)} /> Show on the employee's portal</label>}
        send={(b) => api("/api/documents", { body: { ...b, employee_id: e.id, visible_to_employee: vis } })} />}
    </>
  );
}

export function PortalLogin({ e }: { e: any }) {
  const { toast } = useApp();
  const users = useLoad<any>(() => api("/api/portal/users"));
  const [f, setF] = useState({ email: e.email || "", password: "" });
  const [err, setErr] = useState("");
  if (!users.data) return <p className="muted">{users.error || "Loading…"}</p>;
  if (!users.data.available) return <div className="note warn">Employee logins work on the hosted app (payroll.svtvp.in), not in this local copy.</div>;
  const mine = users.data.users.find((u: any) => u.employee_id === e.id);
  if (mine) return <div className="panel"><p>{e.name} signs in to the portal as <b>{mine.email}</b>{mine.active ? "" : " (switched off)"}.</p>
    <p className="small muted">To reset the password or switch the login off, use Settings → Users.</p></div>;
  return (
    <div className="panel" style={{ maxWidth: 560 }}>
      <h3>Give {e.name} a portal login</h3>
      <p className="small muted">They will see only their own payslips, leave, claims, tax declaration, documents and letters. Give them the temporary password in person and ask them to change it under Account.</p>
      <Field label="Email (their login)"><input type="email" value={f.email} onChange={(x) => setF({ ...f, email: x.target.value })} /></Field>
      <Field label="Temporary password" hint="At least 10 characters"><input type="text" autoComplete="off" value={f.password} onChange={(x) => setF({ ...f, password: x.target.value })} /></Field>
      {err && <div className="note err">{err}</div>}
      <div className="actions"><button className="primary" onClick={async () => {
        setErr("");
        try { await api("/api/portal/users", { body: { employee_id: e.id, ...f } }); toast("Login created"); users.reload(); } catch (x) { setErr(errText(x)); }
      }}>Create login</button></div>
    </div>
  );
}
