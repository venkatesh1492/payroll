import { useState } from "react";
import { api, dmy } from "../api";
import { errText, Field, useApp, useLoad } from "../ui";

export default function NoticesPage() {
  const { toast, ask } = useApp();
  const list = useLoad<any[]>(() => api("/api/notices"));
  const [f, setF] = useState({ title: "", body: "", pinned: false, expires_on: "" });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [editId, setEditId] = useState<string | null>(null);
  return (
    <>
      <div className="head"><div><h1>Noticeboard</h1><p>Notices appear on every employee's portal home page until they expire or you remove them.</p></div></div>
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault(); setErrs({});
        try {
          if (editId) await api(`/api/notices/${editId}`, { method: "PUT", body: f }); else await api("/api/notices", { body: f });
          setF({ title: "", body: "", pinned: false, expires_on: "" }); setEditId(null); list.reload(); toast(editId ? "Notice updated" : "Published");
        }
        catch (x: any) { if (x?.fields) setErrs(x.fields); else toast(errText(x), true); }
      }}>
        <Field label="Title" error={errs.title}><input value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Notice" error={errs.body}><textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <div className="grid">
          <Field label="Remove after (optional)"><input type="date" value={f.expires_on} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field>
          <Field label="Pin"><label className="check"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} /> Keep at the top</label></Field>
        </div>
        <div className="actions">{editId && <button type="button" onClick={() => { setEditId(null); setF({ title: "", body: "", pinned: false, expires_on: "" }); }}>Cancel editing</button>}
          <button className="primary" type="submit">{editId ? "Save changes" : "Publish notice"}</button></div>
      </form>
      <h2 style={{ marginTop: 24 }}>Published</h2>
      {(list.data || []).map((n) => (
        <article key={n.id} className="panel" style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <h3 style={{ margin: 0 }}>{n.pinned ? "Pinned: " : ""}{n.title}</h3>
            <div className="btnrow"><button className="ghost" onClick={() => { setEditId(n.id); setF({ title: n.title, body: n.body, pinned: !!n.pinned, expires_on: n.expires_on || "" }); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button>
            <button className="ghost" onClick={async () => { if (!(await ask(`Remove "${n.title}"?`, { danger: true, confirmLabel: "Remove" }))) return; await api(`/api/notices/${n.id}`, { method: "DELETE" }); list.reload(); }}>Remove</button></div>
          </div>
          <p className="small muted">{dmy(n.published_at)} · {n.by_name}{n.expires_on ? ` · until ${dmy(n.expires_on)}` : ""}</p>
          <p style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}>{n.body}</p>
        </article>
      ))}
      {list.data && !list.data.length && <p className="muted">No notices yet.</p>}
    </>
  );
}
