import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, dmy, rs } from "../api";
import EmployeeForm from "../components/EmployeeForm";
import { CATEGORY_LABEL, Modal, useApp, useLoad } from "../ui";
import { BulkConfirm, BulkRevision, ImportPeople } from "../components/Bulk";

const STATUS_TAG: Record<string, string> = { CONFIRMED: "ok", ACTIVE: "ok", PROBATION: "gold", "REVIEW DUE": "err", EXITED: "" };

export default function People() {
  const nav = useNavigate();
  const { data, error, reload } = useLoad<any[]>(() => api("/api/employees"));
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState<"" | "import" | "revise" | "confirm">("");
  const { isAdmin } = useApp();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [showExited, setShowExited] = useState(false);
  const rows = useMemo(() => (data || []).filter((e) =>
    (!cat || e.category === cat) && (showExited || e.status !== "EXITED") &&
    (!q || (e.name + " " + e.emp_code + " " + e.department).toLowerCase().includes(q.toLowerCase()))), [data, q, cat, showExited]);

  return (
    <>
      <div className="head">
        <div><h1>People</h1><p>Employees, professionals and articled assistants. Red tags show data payroll cannot run without.</p></div>
        <div className="btnrow">
          <button onClick={() => setBulk("import")}>Import from CSV</button>
          {isAdmin && <button onClick={() => setBulk("revise")}>Bulk salary revision</button>}
          {isAdmin && <button onClick={() => setBulk("confirm")}>Confirm probations</button>}
          <button className="primary" onClick={() => setAdding(true)}>Add person</button>
        </div>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input style={{ maxWidth: 280 }} placeholder="Search name, code or department" value={q} onChange={(e) => setQ(e.target.value)} />
        <select style={{ maxWidth: 200 }} value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All categories</option><option value="EMPLOYEE">Employees</option><option value="PROFESSIONAL">Professionals</option><option value="PARTNER">Partners</option><option value="ARTICLE">Articles</option>
        </select>
        <label className="check"><input type="checkbox" checked={showExited} onChange={(e) => setShowExited(e.target.checked)} /> Show people who have left</label>
      </div>
      {error && <div className="note err">{error}</div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Person</th><th>Category</th><th>Department</th><th>Joined</th><th className="num">Monthly CTC / fee</th><th>Status</th><th>Onboarding</th><th>Needs</th></tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id} onClick={() => nav(`/people/${e.id}`)} style={{ cursor: "pointer" }}>
                <td><div className="person"><div className={`av c-${e.category}`}>{e.name.split(/\s+/).filter((w: string) => w.length > 1).map((w: string) => w[0]).slice(0, 2).join("").toUpperCase()}</div>
                  <div><b><Link to={`/people/${e.id}`} onClick={(ev) => ev.stopPropagation()} style={{ textDecoration: "none" }}>{e.name}</Link></b><span>{e.emp_code}{e.designation ? `, ${e.designation}` : ""}</span></div></div></td>
                <td>{CATEGORY_LABEL[e.category]}</td><td>{e.department || "–"}</td><td>{dmy(e.doj)}</td>
                <td className="num">{rs(e.current_ctc)}</td>
                <td><span className={"tag " + (STATUS_TAG[e.status] ?? "")}>{e.status === "REVIEW DUE" ? "Probation review due" : e.status.charAt(0) + e.status.slice(1).toLowerCase()}</span></td>
                <td className="small">{e.onboarding_done}/{e.onboarding_total}</td>
                <td>{e.missing.map((m: string) => <span key={m} className="tag err" style={{ marginRight: 4 }}>{m}</span>)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={8} className="muted">{data?.length ? "No one matches this filter." : "No one added yet. Start with Add person."}</td></tr>}
          </tbody>
        </table>
      </div>
      {bulk === "import" && <ImportPeople onClose={() => setBulk("")} onDone={() => { setBulk(""); reload(); }} />}
      {bulk === "revise" && <BulkRevision people={(data || []).filter((e) => e.status !== "EXITED")} onClose={() => setBulk("")} onDone={() => { setBulk(""); reload(); }} />}
      {bulk === "confirm" && <BulkConfirm onClose={() => setBulk("")} onDone={() => { setBulk(""); reload(); }} />}
      {adding && (
        <Modal title="Add person" wide onClose={() => setAdding(false)}>
          <EmployeeForm onCancel={() => setAdding(false)} onSaved={(e) => { setAdding(false); reload(); nav(`/people/${e.id}`); }} />
        </Modal>
      )}
    </>
  );
}
