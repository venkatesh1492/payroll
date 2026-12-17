import { Link, useNavigate } from "react-router-dom";
import { api, dmy, monthLabel, rs } from "../api";
import { CATEGORY_LABEL, useApp, useLoad } from "../ui";

export function Cycle({ steps, light }: { steps: any[]; light?: boolean }) {
  const now = steps.findIndex((s) => !s.done);
  return (
    <div className={"cycle" + (light ? " light" : "")} style={{ ["--n" as any]: steps.length }}>
      {steps.map((s, i) => (
        <div key={s.key} className={"st" + (s.done ? " done" : i === now ? " now" : "")}>
          <div className="dot">{s.done ? "✓" : i + 1}</div>
          <b>{s.label}</b><span>{s.detail}</span>
        </div>
      ))}
    </div>
  );
}

const short = (m: string) => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short" });
const lakh = (v: number) => (v >= 100000 ? `${(v / 100000).toFixed(v >= 1000000 ? 1 : 2)}L` : rs(v));

export default function Overview() {
  const { isAdmin } = useApp();
  const nav = useNavigate();
  const { data, error } = useLoad<any>(() => api("/api/dashboard?full=1"));
  if (error) return <div className="note err">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const d = data;
  const cyc = d.cycle;
  const nm = cyc.month;
  const run = cyc.run;
  const max = Math.max(1, ...d.history.map((h: any) => h.net));
  const today = new Date().toISOString().slice(0, 10);
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  const queue = [
    { n: d.queue.claims, label: d.queue.claims ? `claims to decide (Rs ${rs(d.queue.claims_amount)})` : "claims to decide", to: "/claims" },
    { n: d.queue.leave, label: "leave requests", to: "/leave" },
    { n: d.queue.tax, label: "tax declarations", to: "/tax" },
    { n: d.probation_due.length, label: "probation reviews", to: d.probation_due[0] ? `/people/${d.probation_due[0].id}` : "/people" },
  ];
  return (
    <>
      <div className="head">
        <div><h1>{greeting}</h1>
          <p>{d.headcount} people on the rolls: {Object.entries(d.by_category).map(([k, v]) => `${v} ${(CATEGORY_LABEL[k] || k).toLowerCase()}${Number(v) > 1 && k !== "ARTICLE" ? "s" : ""}`).join(", ") || "none yet"}.</p></div>
      </div>

      {d.setup.length > 0 && <div className="note warn"><b>Finish setting up</b><ul>{d.setup.map((s: string) => <li key={s}>{s}</li>)}</ul></div>}

      <section className="hero" aria-label={`${monthLabel(nm + "-01")} payroll`}>
        <div className="top">
          <div>
            <h2>{monthLabel(nm + "-01")} payroll</h2>
            <div className="sub">{!run ? "Not started yet." : run.status === "FINALIZED" ? `Finalised for ${run.employees} people.` : `Draft for ${run.employees} people${run.with_errors ? `; ${run.with_errors} still need attention before it can be finalised` : ", ready to finalise"}.`}</div>
            <div className="btnrow" style={{ marginTop: 16 }}>
              <button onClick={() => nav(`/payroll/${nm}`)}>{run ? "Open payroll" : "Start payroll"}</button>
              <button className="quiet" onClick={() => nav("/attendance")}>Attendance</button>
            </div>
          </div>
          {run && <div className="figure"><small>Net pay {run.status === "FINALIZED" ? "" : "so far"}</small><b>Rs {rs(run.net_total)}</b><small>Gross Rs {rs(run.gross_total)}</small></div>}
        </div>
        <Cycle steps={cyc.steps} />
      </section>

      <div className="ov">
        <div className="col">
          <section className="card">
            <header><h2>Waiting for you</h2></header>
            <div className="queue">
              {queue.map((x) => <Link key={x.label} to={x.to}><b className={x.n ? "" : "zero"}>{x.n}</b><span>{x.label}</span></Link>)}
            </div>
          </section>

          <section className="card">
            <header><h2>Records that block payroll</h2><Link to="/people">People</Link></header>
            {d.gaps.length === 0 ? <div className="empty">Every record has PAN, bank details and statutory choices filled in.</div> : (
              <ul className="list gaps">{d.gaps.map((g: any) => (
                <li key={g.field}>
                  <div className="what"><b>{g.field} missing for {g.people.length} {g.people.length === 1 ? "person" : "people"}</b>
                    <span>{g.people.slice(0, 6).map((p: any, i: number) => <span key={p.id}>{i ? ", " : ""}<Link to={`/people/${p.id}`}>{p.name}</Link></span>)}{g.people.length > 6 ? ` and ${g.people.length - 6} more` : ""}</span></div>
                </li>))}</ul>
            )}
          </section>

          <section className="card">
            <header><h2>Net pay, last {d.history.length || ""} finalised months</h2></header>
            <div className="body">
              {d.history.length === 0 ? <p className="muted" style={{ margin: 0 }}>The chart fills in as months are finalised.</p> : (
                <div className="bars" role="img" aria-label={d.history.map((h: any) => `${monthLabel(h.month + "-01")}: Rs ${rs(h.net)}`).join("; ")}>
                  {d.history.map((h: any, i: number) => (
                    <div key={h.month} className={"b" + (i === d.history.length - 1 ? " last" : "")}>
                      <em>{lakh(h.net)}</em><i style={{ height: `${Math.max(3, (h.net / max) * 82)}%` }} /><span>{short(h.month)}</span>
                    </div>))}
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="col">
          <section className="card">
            <header><h2>Next deadlines</h2><Link to="/compliance">Calendar</Link></header>
            {d.deadlines.length === 0 ? <div className="empty">Nothing due. Deadlines appear once a month is run.</div> : (
              <ul className="list">{d.deadlines.map((x: any) => {
                const [y, m, day] = x.due.split("-");
                return (
                  <li key={x.key} className={x.due < today ? "over" : ""}>
                    <div className="when"><b>{Number(day)}</b><span>{new Date(`${y}-${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short" })}</span></div>
                    <div className="what"><b>{x.what}</b><span>{x.due < today ? `Overdue${x.penalty_estimate ? `, about Rs ${rs(x.penalty_estimate)} interest or fee so far` : ""}` : x.finalised ? "Due" : "Amount fills in when the month is finalised"}</span></div>
                    {x.amount > 0 && <div className="amt">Rs {rs(x.amount)}</div>}
                  </li>);
              })}</ul>
            )}
          </section>

          <section className="card">
            <header><h2>On the rolls</h2></header>
            <div className="body">
              <div className="split">
                {["EMPLOYEE", "PROFESSIONAL", "PARTNER", "ARTICLE"].filter((k) => d.by_category[k]).map((k) => (
                  <div key={k}><b>{d.by_category[k]}</b><span>{CATEGORY_LABEL[k]}{d.by_category[k] > 1 && k !== "ARTICLE" ? "s" : ""}</span></div>))}
                {d.on_probation > 0 && <div><b>{d.on_probation}</b><span>on probation</span></div>}
              </div>
            </div>
          </section>

          {d.onboarding_pending.length > 0 && (
            <section className="card">
              <header><h2>Onboarding not finished</h2></header>
              <ul className="list">{d.onboarding_pending.slice(0, 6).map((p: any) => (
                <li key={p.id}><div className="what"><b><Link to={`/people/${p.id}`}>{p.name}</Link></b><span>{p.pending.length} item{p.pending.length > 1 ? "s" : ""} left: {p.pending.slice(0, 2).join("; ")}{p.pending.length > 2 ? "…" : ""}</span></div></li>))}</ul>
            </section>
          )}
          {isAdmin && d.probation_due.length > 0 && (
            <section className="card">
              <header><h2>Probation ended</h2></header>
              <ul className="list">{d.probation_due.map((p: any) => (
                <li key={p.id}><div className="what"><b>{p.name}</b><span>Ended {dmy(p.probation_end)}</span></div><Link to={`/people/${p.id}`}>Decide</Link></li>))}</ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
