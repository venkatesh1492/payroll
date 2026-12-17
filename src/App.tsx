import { AttendoReceiver } from "./components/Attendo";
import { useEffect, useState } from "react";
import { MemoryRouter, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import Icon from "./components/Icon";
import { api, User } from "./api";
import { connect, isStandalone, isServer } from "./store";
import { NeedSignIn, setToken, srv } from "./serverdb";
import SignIn from "./components/SignIn";
import { AppProvider, errText, Field, Modal, useApp } from "./ui";
import Overview from "./pages/Overview";
import People from "./pages/People";
import EmployeePage from "./pages/EmployeePage";
import AttendancePage from "./pages/Attendance";
import PayrollPage from "./pages/Payroll";
import HistoryPage from "./pages/History";
import LeavePage from "./pages/Leave";
import AdvancesPage from "./pages/Advances";
import SettingsPage from "./pages/Settings";
import AuditPage from "./pages/Audit";
import CompliancePage from "./pages/Compliance";
import TaxPage from "./pages/Tax";
import ExitsPage from "./pages/Exits";
import ProbationPrompt from "./components/ProbationPrompt";
import Portal, { VerifyPage } from "./pages/Portal";
import ClaimsPage from "./pages/Claims";
import NoticesPage from "./pages/Notices";

const params = new URLSearchParams(location.search);
const VERIFY_ID = params.get("verify");
if (params.get("checkin")) {
  try { sessionStorage.setItem("payroll-checkin", params.get("checkin")!); } catch { /* */ }
  history.replaceState(null, "", location.pathname);
}

export default function App() {
  if (VERIFY_ID) return <VerifyPage id={VERIFY_ID} />;
  return <MainApp />;
}

function MainApp() {
  const [user, setUser] = useState<User | null>(null);
  const [fail, setFail] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setUser(null); setFail("");
    connect().then(() => api<User>("/api/auth/me")).then((u) => { setUser(u); setSignIn(false); })
      .catch((e) => { if (e instanceof NeedSignIn) setSignIn(true); else setFail(errText(e)); });
  }, [attempt]);
  useEffect(() => {
    const out = () => { setUser(null); setSignIn(true); };
    window.addEventListener("payroll-signed-out", out);
    return () => window.removeEventListener("payroll-signed-out", out);
  }, []);
  if (signIn) return <SignIn onDone={() => setAttempt((n) => n + 1)} />;
  if (fail) return <div className="main"><div className="note err">{fail}</div></div>;
  if (!user) return <div className="main"><p className="muted">Opening payroll…</p></div>;
  if (user.view_only) return (
    <div className="main"><h1>Payroll</h1>
      <div className="note warn" style={{ marginTop: 16, maxWidth: 640 }}>You have view-only access to this app, which can't read payroll data. Ask the owner to share it with you as a Contributor (HR) or an Editor (Admin).</div>
    </div>
  );
  if (user.role === "EMPLOYEE") return <AppProvider user={user} setUser={setUser}><Portal /></AppProvider>;
  try { sessionStorage.removeItem("payroll-checkin"); } catch { /* */ }
  return (
    <AppProvider user={user} setUser={setUser}>
      <MemoryRouter><Shell /></MemoryRouter>
    </AppProvider>
  );
}

function Shell() {
  const { user, isAdmin } = useApp();
  const loc = useLocation();
  const [c, setC] = useState<any>({});
  useEffect(() => { api("/api/nav/counts").then(setC).catch(() => {}); }, [loc.pathname]);
  const L = (to: string, icon: string, label: string, count?: number, alert?: boolean) => (
    <NavLink to={to} end={to === "/"}><Icon name={icon} />{label}{count ? <span className={"count" + (alert ? " alert" : "")}>{count}</span> : null}</NavLink>);
  const initials = (user!.full_name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><div className="mark">S</div><div><b>Payroll</b><span>S V T V P &amp; Associates LLP</span></div></div>
        <nav className="nav" aria-label="Main">
          {L("/", "home", "Overview")}
          <div className="group">Every month</div>
          {L("/payroll", "payroll", "Payroll")}
          {L("/attendance", "attendance", "Attendance")}
          {L("/leave", "leave", "Leave", c.leave)}
          {L("/claims", "claims", "Expense claims", c.claims)}
          {L("/advances", "advances", "Advances and loans")}
          {isAdmin && L("/history", "history", "Earlier months")}
          <div className="group">People</div>
          {L("/people", "people", "People")}
          {L("/notices", "notice", "Noticeboard")}
          {isAdmin && L("/exits", "exits", "Exits and arrears")}
          <div className="group">Tax and compliance</div>
          {L("/tax", "tax", "Salary TDS", c.tax)}
          {L("/compliance", "compliance", "Compliance", c.overdue, true)}
          {isAdmin && <><div className="group">Firm</div>{L("/settings", "settings", "Settings")}{L("/audit", "audit", "Audit log")}</>}
        </nav>
        <div className="who">
          <div className="av">{initials}</div>
          <div><b>{user!.full_name}</b><span>{isStandalone() ? "Data kept in this browser" : user!.role === "ADMIN" ? "Admin" : "HR"}</span>
            {isServer() && <button className="linkish" onClick={async () => { try { await srv("logout", { body: {} }); } catch { /* */ } setToken(""); location.reload(); }}>Sign out</button>}</div>
        </div>
      </aside>
      <main className="main">
        {isAdmin && <ProbationPrompt />}
        <AttendoReceiver />
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/people" element={<People />} />
          <Route path="/people/:id" element={<EmployeePage />} />
          <Route path="/attendance" element={<AttendancePage />} />
          <Route path="/payroll" element={<PayrollPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/payroll/:month" element={<PayrollPage />} />
          <Route path="/leave" element={<LeavePage />} />
          <Route path="/advances" element={<AdvancesPage />} />
          <Route path="/claims" element={<ClaimsPage />} />
          <Route path="/notices" element={<NoticesPage />} />
          <Route path="/tax" element={<TaxPage />} />
          <Route path="/compliance" element={<CompliancePage />} />
          {isAdmin && <Route path="/exits" element={<ExitsPage />} />}
          {isAdmin && <Route path="/settings" element={<SettingsPage />} />}
          {isAdmin && <Route path="/audit" element={<AuditPage />} />}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}

