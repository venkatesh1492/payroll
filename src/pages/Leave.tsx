import { useState } from "react";
import { api, dmy, monthLabel, n2, rs, thisMonth } from "../api";
import { useLoad } from "../ui";

export default function LeavePage() {
  const [month, setMonth] = useState(thisMonth());
  const { data, error } = useLoad<any[]>(() => api(`/api/leave/balances?month=${month}`), [month]);
  return (
    <>
      <div className="head">
        <div>
          <h1>Leave</h1>
          <p>15 paid days a financial year. New joiners become eligible after 6 months and get a pro-rata share for the rest of the year. Unused leave is encashed in March payroll at gross ÷ 30. To record leave taken, mark the day as Paid leave in Attendance.</p>
        </div>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} aria-label="Month" />
      </div>
      {error && <div className="note err">{error}</div>}
      <p className="small muted">Position as at {monthLabel(month + "-01")}, counting only finalised months as availed.</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Code</th><th>Name</th><th>Year</th><th>Eligible from</th><th className="num">Entitlement</th><th className="num">Credited</th><th className="num">Adjustments</th><th className="num">Availed</th><th className="num">Balance</th><th className="num">Encashed (₹)</th></tr></thead>
          <tbody>
            {(data || []).map((r) => (
              <tr key={r.employee_id}><td>{r.emp_code}</td><td>{r.name}</td><td>{r.fy}</td><td>{dmy(r.eligible_from)}</td>
                <td className="num">{n2(r.entitlement)}</td><td className="num">{n2(r.credited)}</td><td className="num">{n2(r.adjustments)}</td>
                <td className="num">{n2(r.availed)}</td><td className="num"><b>{n2(r.balance)}</b></td><td className="num">{rs(r.encashed_amount)}</td></tr>
            ))}
            {data?.length === 0 && <tr><td colSpan={10} className="muted">No one with paid leave is in service this month.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
