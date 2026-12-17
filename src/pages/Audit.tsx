import { useEffect, useState } from "react";
import { api, download } from "../api";
import { profiles } from "../store";
import { errText, useApp, useLoad } from "../ui";

export default function AuditPage() {
  const { data, error } = useLoad<any[]>(() => api("/api/audit?limit=500"));
  const [names, setNames] = useState<Record<string, string>>({});
  const { toast } = useApp();
  const get = async (p: string) => { try { await download(p); } catch (e) { toast(errText(e), true); } };
  useEffect(() => { if (data) profiles([...new Set(data.map((a) => a.user))]).then(setNames); }, [data]);
  return (
    <>
      <div className="head"><div><h1>Audit log</h1><p>Every change to people, attendance, inputs, rates and payroll status, with who made it. Entries cannot be edited. The screen shows the latest 500; the downloads have everything.</p></div>
        <div className="btnrow"><button onClick={() => get("/api/audit.csv")}>Download CSV</button><button onClick={() => get("/api/audit.pdf")}>Download PDF</button></div></div>
      {error && <div className="note err">{error}</div>}
      <div className="tablewrap"><table>
        <thead><tr><th>When</th><th>User</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead>
        <tbody>{(data || []).map((a, i) => (
          <tr key={i}><td className="small" style={{ whiteSpace: "nowrap" }}>{new Date(a.ts).toLocaleString("en-IN")}</td><td>{names[a.user] || "…"}</td><td>{a.action.replace(/_/g, " ")}</td>
            <td>{a.entity.replace(/_/g, " ")} {a.entity_id ?? ""}</td><td className="small" style={{ maxWidth: 520, wordBreak: "break-word" }}>{JSON.stringify(a.detail)}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}
