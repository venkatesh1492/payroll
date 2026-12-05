import { Link, useNavigate } from "react-router-dom";
import { api, dmy, monthLabel } from "../api";
import { CATEGORY_LABEL, useApp, useLoad } from "../ui";

export default function Overview() {
  const { isAdmin } = useApp();
  const nav = useNavigate();
  const { data, error } = useLoad(() => api("/api/dashboard"));
  if (error) return <div className="note err">{error}</div>;
  if (!data) return null;
  const d: any = data;
  const nm = d.next_month.slice(0, 7);
  return (
    <>
      <div className="head">
        <div>
          <h1>Overview</h1>
          <p>{d.headcount} people on the rolls: {Object.entries(d.by_category).map(([k, v]) => `${v} ${CATEGORY_LABEL[k]?.toLowerCase() ?? k}${Number(v) > 1 && k !== "ARTICLE" ? "s" : ""}`).join(", ") || "none yet"}.</p>
        </div>
        <button className="primary" onClick={() => nav(`/payroll/${nm}`)}>Open {monthLabel(nm)} payroll</button>
      </div>

      {d.setup.length > 0 && (
        <div className="note warn"><b>Finish setting up</b><ul>{d.setup.map((s: string) => <li key={s}>{s}</li>)}</ul></div>
      )}
      {d.last_run && (
        <p className="muted">Last payroll: {monthLabel(d.last_run.month)}, {d.last_run.status === "FINALIZED" ? "finalised" : "draft, not finalised"}.</p>
      )}

      <section className="block">
        <h2>Probation decisions due</h2>
        {d.probation_due.length === 0 ? <p className="muted">None. You'll be asked automatically when a probation period ends.</p> : (
          <div className="tablewrap"><table><thead><tr><th>Code</th><th>Name</th><th>Probation ended</th><th></th></tr></thead><tbody>
            {d.probation_due.map((p: any) => <tr key={p.id}><td>{p.emp_code}</td><td>{p.name}</td><td>{dmy(p.probation_end)}</td>
              <td><Link to={`/people/${p.id}`}>{isAdmin ? "Decide" : "View"}</Link></td></tr>)}
          </tbody></table></div>
        )}
      </section>

      <section className="block">
        <h2>Missing master data</h2>
        {d.missing_data.length === 0 ? <p className="muted">Every record has PAN, bank details and statutory choices filled in.</p> : (
          <div className="tablewrap"><table><thead><tr><th>Code</th><th>Name</th><th>Missing</th></tr></thead><tbody>
            {d.missing_data.map((p: any) => <tr key={p.id}><td><Link to={`/people/${p.id}`}>{p.emp_code}</Link></td><td>{p.name}</td>
              <td>{p.missing.map((m: string) => <span key={m} className="tag err" style={{ marginRight: 4 }}>{m}</span>)}</td></tr>)}
          </tbody></table></div>
        )}
      </section>

      <section className="block">
        <h2>Onboarding checklist pending</h2>
        {d.onboarding_pending.length === 0 ? <p className="muted">All onboarding checklists are complete.</p> : (
          <div className="tablewrap"><table><thead><tr><th>Code</th><th>Name</th><th>Still to do</th></tr></thead><tbody>
            {d.onboarding_pending.map((p: any) => <tr key={p.id}><td><Link to={`/people/${p.id}`}>{p.emp_code}</Link></td><td>{p.name}</td>
              <td className="small">{p.pending.join("; ")}</td></tr>)}
          </tbody></table></div>
        )}
      </section>
    </>
  );
}
