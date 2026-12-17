"""End-to-end test of the built app against the local stand-in database, in headless Chrome."""
import json
import sys
from playwright.sync_api import sync_playwright

import os
import urllib.request

# E2E_SERVER=http://localhost:8766/ runs the same checks through the Netlify server build (sign-in + Postgres).
# The server must start with an empty database and PAYROLL_SETUP_CODE=e2e-setup-code-1.
SERVER = os.environ.get("E2E_SERVER", "")
URL = SERVER or "http://localhost:8765/"
fails = []
TOK = {}


def srv(path, body):
    req = urllib.request.Request(URL + "srv/" + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", **({"authorization": "Bearer " + TOK["ADMIN"]} if "ADMIN" in TOK else {})})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


if SERVER:
    TOK["ADMIN"] = srv("setup", {"code": "e2e-setup-code-1", "name": "Test Admin", "email": "admin@example.com", "password": "admin-password-1"})["token"]
    srv("users", {"name": "Test HR", "email": "hr@example.com", "role": "HR", "password": "hr-password-12"})
    TOK["HR"] = srv("login", {"email": "hr@example.com", "password": "hr-password-12"})["token"]


def check(name, cond, info=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{info}]" if info and not cond else ""))
    if not cond:
        fails.append(name)


JS_SETUP = r"""
async () => {
  const A = window.__api;
  const r = {};
  const aad = (p11) => { const D=[[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
    const P=[[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
    const inv=[0,4,3,2,1,5,6,7,8,9]; let c=0; [...p11].reverse().forEach((ch,i)=>{c=D[c][P[(i+1)%8][+ch]]}); return p11+inv[c]; };
  await A("/api/settings/company", { method: "PUT", body: { name: "Demo Company Pvt Ltd", address: "No. 1, Demo Street, Chennai 600001" } });
  const people = [
    { emp_code: "E001", name: "Arun Kumar", category: "EMPLOYEE", doj: "2024-06-03", monthly_ctc: 30000, pan: "AKPPK1234L", aadhaar: aad("23456789012"), pf_member: true, uan: "101234567890" },
    { emp_code: "E002", name: "Priya Raman", category: "EMPLOYEE", doj: "2023-04-01", monthly_ctc: 60000, pan: "BRPPR2345M", aadhaar: aad("34567890123"), pf_member: true },
    { emp_code: "E003", name: "Karthik S", category: "EMPLOYEE", doj: "2026-08-16", monthly_ctc: 18000, pan: "CKSPS3456N", aadhaar: aad("45678901234"), pf_member: true },
    { emp_code: "E004", name: "Divya M", category: "EMPLOYEE", doj: "2025-11-10", monthly_ctc: 22000, pan: "DMPPD4567P", aadhaar: aad("56789012345"), pf_member: true },
    { emp_code: "P001", name: "Suresh N", category: "PROFESSIONAL", doj: "2025-04-01", monthly_ctc: 45000, pan: "ESNPS5678Q", tds_rate: 10 },
    { emp_code: "P002", name: "Lakshmi V", category: "PROFESSIONAL", doj: "2025-04-01", monthly_ctc: 30000, pan: "FLVPL6789R", tds_rate: 10, tds_mode: "FORM149" },
    { emp_code: "A001", name: "Meena R", category: "ARTICLE", doj: "2025-07-01", monthly_ctc: 9000, article_course: "CA", article_start: "2025-07-01" },
  ];
  const ids = {};
  for (const p of people) {
    const e = await A("/api/employees", { body: { department: "Audit", designation: "Associate", bank_name: "HDFC Bank", bank_account: "50100123456" + p.emp_code.slice(1), ifsc: "HDFC0001234", ...p } });
    ids[p.emp_code] = e.id;
    for (const it of e.onboarding) if (!(p.emp_code === "E003" && it.label.includes("Zoho"))) await A(`/api/employees/${e.id}/onboarding/${it.id}`, { method: "PUT", body: { done: true } });
  }
  r.e003 = await A(`/api/employees/${ids.E003}`);
  for (const c of ["E001", "E002", "E004"]) await A(`/api/employees/${ids[c]}/probation`, { body: { decision: "UNCHANGED" } });
  const rows = ["emp_code,date,in_time,out_time,status"];
  const special = { "E001|3": ["09:50","18:30",""], "E001|4": ["10:10","18:30",""], "E001|5": ["09:30","17:30",""], "E001|6": ["09:30","20:00",""],
    "E002|12": ["","","LEAVE"], "E002|13": ["","","ABSENT"], "E004|18": ["09:28","",""] };
  for (let d = 1; d <= 30; d++) {
    const ds = `2026-11-${String(d).padStart(2,"0")}`;
    if (new Date(ds + "T00:00:00Z").getUTCDay() === 0) continue;
    for (const c of Object.keys(ids)) { const s = special[`${c}|${d}`] || ["09:2" + (d % 10), "18:3" + (d % 7), ""]; rows.push(`${c},${ds},${s[0]},${s[1]},${s[2]}`); }
  }
  const fd = new FormData(); fd.append("file", new File([rows.join("\n")], "nov.csv"));
  r.import = await A("/api/attendance/import", { form: fd });
  const bad = new FormData(); bad.append("file", new File(["emp_code,date,in_time,out_time\nZZZ,2026-11-02,09:30,18:30\n"], "bad.csv"));
  try { await A("/api/attendance/import", { form: bad }); r.badImport = "accepted"; } catch (e) { r.badImport = e.list?.[0] || e.message; }
  // Fees paid Apr-Oct before the app: the year's threshold is already crossed
  await A(`/api/employees/${ids.P001}/tax`, { method: "PUT", body: { ytd_opening: { fy: "2026-04-01", gross: 315000, tds: 31500 } } });
  await A(`/api/employees/${ids.P002}/tax`, { method: "PUT", body: { ytd_opening: { fy: "2026-04-01", gross: 210000, tds: 21000 } } });
  await A("/api/advances", { body: { employee_id: ids.E001, given_on: "2026-10-20", amount: 10000, installment: 2500, recovery_start: "2026-11-01", note: "Medical" } });
  let run = await A("/api/payroll/runs", { body: { month: "2026-11" } });
  r.firstErrors = Object.fromEntries(run.rows.map((x) => [x.emp_code, Object.keys(x.errors).sort()]));
  try { await A("/api/payroll/runs/2026-11/finalize", { method: "POST" }); r.finalizeBlocked = false; } catch (e) { r.finalizeBlocked = e.message; }
  await A(`/api/payroll/runs/2026-11/inputs/${ids.E002}`, { method: "PUT", body: { incentive: 5000, conveyance_actual: 1200, arrears: 0 } });
  await A(`/api/employees/${ids.E003}/probation`, { body: { decision: "UNCHANGED", remarks: "Confirmed" } });
  await A("/api/attendance", { method: "PUT", body: { employee_id: ids.E004, day: "2026-11-18", in_time: "09:28", out_time: "18:31", note: "fix" } });
  await A("/api/payroll/runs/2026-11/fill-zero", { method: "POST" });
  run = await A(`/api/payroll/runs/2026-11/inputs/${ids.E001}`, { method: "PUT", body: { incentive: 0, conveyance_actual: 650, arrears: 1500, arrears_pf: true, arrears_esi: false, arrears_pt: true } });
  r.preErrors = run.rows.filter((x) => x.has_errors).map((x) => [x.emp_code, x.errors]);
  const fin = await A("/api/payroll/runs/2026-11/finalize", { method: "POST" });
  r.final = { status: fin.run.status, net: fin.run.net_total, gross: fin.run.gross_total,
    lines: Object.fromEntries(fin.rows.map((x) => [x.emp_code, [x.line.paid_days, x.line.gross_pay, x.line.pf_employee, x.line.esi_employee, x.line.pt, x.line.tds, x.line.advance_deduction, x.line.net_pay]])),
    nd: Object.fromEntries(fin.rows.map((x) => [x.emp_code, x.line.tds_not_deducted])) };
  const tryErr = async (f) => { try { await f(); return "allowed"; } catch (e) { return e.status; } };
  r.lockAtt = await tryErr(() => A("/api/attendance", { method: "PUT", body: { employee_id: ids.E001, day: "2026-11-05", status: "ABSENT" } }));
  r.lockInput = await tryErr(() => A(`/api/payroll/runs/2026-11/inputs/${ids.E001}`, { method: "PUT", body: { incentive: 1 } }));
  r.lockRev = await tryErr(() => A(`/api/employees/${ids.E001}/revisions`, { body: { effective_from: "2026-11-01", monthly_ctc: 40000, reason: "Annual" } }));
  r.skipMonth = await tryErr(() => A("/api/payroll/runs", { body: { month: "2027-01" } }));
  const sizes = {};
  for (const k of ["register.xlsx", "register.pdf", "payslips.pdf", "bank.xlsx"]) { window.__lastDownload = null; await A(`/api/payroll/runs/2026-11/${k}`); sizes[k] = window.__lastDownload ? [window.__lastDownload.filename, window.__lastDownload.blob.size] : null; }
  r.sizes = sizes;
  window.__lastDownload = null; await A("/api/reports/form149.xlsx?fy=2026-04-01");
  const dl = window.__lastDownload; r.f149name = dl?.filename;
  r.f149 = dl ? btoa(String.fromCharCode(...new Uint8Array(await dl.blob.arrayBuffer()))) : null;
  r.f149none = await tryErr(() => A("/api/reports/form149.xlsx?fy=2025-04-01"));
  const base = { category: "PROFESSIONAL", doj: "2026-11-01", monthly_ctc: 10000, bank_name: "HDFC Bank", bank_account: "50100999999", ifsc: "HDFC0001234", tds_rate: 20, tds_mode: "FORM149" };
  const fieldErr = async (b) => { try { await A("/api/employees", { body: b }); return "allowed"; } catch (e) { return JSON.stringify(e.fields || e.message); } };
  r.f149at20 = await fieldErr({ ...base, emp_code: "X1", name: "X One", pan: "GXOPX1234S" });
  r.f149nopan = await fieldErr({ ...base, emp_code: "X2", name: "X Two", tds_rate: 10 });
  r.p002 = await A(`/api/employees/${ids.P002}`);
  // December: advance and the leave/attendance carry
  const rows2 = ["emp_code,date,in_time,out_time,status"];
  for (let d = 1; d <= 31; d++) { const ds = `2026-12-${String(d).padStart(2,"0")}`; if (new Date(ds + "T00:00:00Z").getUTCDay() === 0) continue; for (const c of Object.keys(ids)) rows2.push(`${c},${ds},09:30,18:30,`); }
  const fd2 = new FormData(); fd2.append("file", new File([rows2.join("\n")], "dec.csv"));
  await A("/api/attendance/import", { form: fd2 });
  const dec = await A("/api/payroll/runs", { body: { month: "2026-12" } });
  const e1 = dec.rows.find((x) => x.emp_code === "E001");
  r.decAdvance = [e1.line.advance_deduction, e1.line.advance_balance_after];
  r.reopenNovBlocked = await tryErr(() => A("/api/payroll/runs/2026-11/reopen", { body: { reason: "Correct incentive" } }));
  await A("/api/payroll/runs/2026-12/fill-zero", { method: "POST" });
  await A("/api/payroll/runs/2026-12/finalize", { method: "POST" });
  r.advAfterDec = (await A("/api/advances")).map((a) => a.balance);
  r.reopenNoReason = await tryErr(() => A("/api/payroll/runs/2026-12/reopen", { body: { reason: "" } }));
  r.reopen = (await A("/api/payroll/runs/2026-12/reopen", { body: { reason: "Correct incentive" } })).run.status;
  r.advAfterReopen = (await A("/api/advances")).map((a) => a.balance);
  // ---- Phase 1 compliance
  const fetchFile = async (path) => { window.__lastDownload = null; try { await A(path); } catch (e) { return { err: e.status, msg: e.message, list: e.list || [] }; } const d = window.__lastDownload; return d ? { name: d.filename, size: d.blob.size, text: d.filename.endsWith(".txt") ? await d.blob.text() : null, b64: d.filename.endsWith(".xlsx") ? btoa(String.fromCharCode(...new Uint8Array(await d.blob.arrayBuffer()))) : null } : null; };
  r.ecr1 = await fetchFile("/api/payroll/runs/2026-11/ecr.txt");
  const nums = { E002: ["101234567892", ""], E003: ["101234567893", "3112345678"], E004: ["101234567894", "3112345679"] };
  for (const [c, [uan, ip]] of Object.entries(nums)) { const e = await A(`/api/employees/${ids[c]}`); await A(`/api/employees/${ids[c]}`, { method: "PUT", body: { ...e, uan, esi_ip: ip || null } }); }
  r.ecr2 = await fetchFile("/api/payroll/runs/2026-11/ecr.txt");
  r.esic2 = await fetchFile("/api/payroll/runs/2026-11/esic.xlsx");
  r.ecrDraft = await fetchFile("/api/payroll/runs/2026-12/ecr.txt");
  r.esic = await fetchFile("/api/payroll/runs/2026-11/esic.xlsx");
  r.vouchers = await fetchFile("/api/payroll/runs/2026-11/vouchers.pdf");
  r.registers = await fetchFile("/api/reports/registers.xlsx?from=2026-11&to=2026-11");
  r.checks = await A("/api/payroll/runs/2026-12/checks");
  r.cal = await A("/api/compliance/calendar");
  await A("/api/compliance/filings", { body: { key: "TDS_2026-11", paid_on: "2026-12-05", reference: "CIN123", amount: 1 } });
  r.cal2 = (await A("/api/compliance/calendar")).items.find((x) => x.key === "TDS_2026-11");
  r.taxCmp = await A("/api/tax/comparison?month=2026-12");
  r.taxPdf = await fetchFile(`/api/reports/tax-computation.pdf?employee_id=${ids.E002}&month=2026-12`);
  const part = await A("/api/employees", { body: { emp_code: "PT01", name: "Partner One", category: "PARTNER", doj: "2026-12-01", monthly_ctc: 100000, pan: "GPOPP1234T", tds_rate: 10,
    department: "Partners", designation: "Partner", bank_name: "HDFC Bank", bank_account: "50100123499", ifsc: "HDFC0001234" } });
  r.partnerBadRate = await tryErr(() => A("/api/employees", { body: { emp_code: "PT02", name: "Partner Two", category: "PARTNER", doj: "2026-12-01", monthly_ctc: 1000, pan: "GPOPP1235T", tds_rate: 2, bank_name: "HDFC Bank", bank_account: "50100123498", ifsc: "HDFC0001234" } }));
  const dec2 = await A("/api/payroll/runs/2026-12/compute", { method: "POST" });
  const pl = dec2.rows.find((x) => x.emp_code === "PT01");
  r.partner = pl ? [pl.line.gross_pay, pl.line.tds, pl.line.pf_employee, pl.line.esi_employee, pl.line.pt] : null;
  r.arrPrev = await A("/api/arrears/preview", { body: { employee_id: ids.E002, effective_from: "2026-11-01", monthly_ctc: 66000 } });
  r.arrApply = await A("/api/arrears/apply", { body: { employee_id: ids.E002, effective_from: "2026-11-01", monthly_ctc: 66000 } });
  const dec3 = await A("/api/payroll/runs/2026-12");
  const e2 = dec3.rows.find((x) => x.emp_code === "E002");
  r.arrInDec = [e2.line.arrears, e2.line.monthly_ctc];
  r.fnfPrev = await A("/api/fnf/preview", { body: { employee_id: ids.E002, last_day: "2026-12-31", reason: "RESIGNATION", leave_days: 10, notice_shortfall_days: 5 } });
  r.fnfShort = await A("/api/fnf/preview", { body: { employee_id: ids.E004, last_day: "2026-12-31", reason: "RESIGNATION" } });
  r.fnfSave = await A("/api/fnf", { body: { employee_id: ids.E002, last_day: "2026-12-31", reason: "RESIGNATION", leave_days: 10, notice_shortfall_days: 5 } });
  r.fnfList = (await A("/api/fnf")).length;
  r.fnfPdf = await fetchFile(`/api/fnf/${ids.E002}/statement.pdf`);
  // ---- Phase 2 (admin side)
  const fdOf = (csv, commit) => { const fd = new FormData(); fd.append("file", new File([csv], "p.csv", { type: "text/csv" })); if (commit) fd.append("commit", "1"); return fd; };
  const csvBad = "emp_code,name,category,doj,pan,bank_name,bank_account,ifsc,monthly_ctc,pf_member\nE001,Dup Code,EMPLOYEE,2026-12-01,ABCPD1234E,HDFC Bank,50100123456781,HDFC0001234,20000,N\nN002,No Pan,EMPLOYEE,2026-12-01,BADPAN,HDFC Bank,50100123456782,HDFC0001234,20000,N\n";
  r.impBad = await A("/api/employees/import", { form: fdOf(csvBad, false) });
  const csvOk = "emp_code,name,category,doj,pan,bank_name,bank_account,ifsc,monthly_ctc,pf_member,designation\nN101,New One,EMPLOYEE,2026-12-01,ABCPN1234E,HDFC Bank,50100123456783,HDFC0001234,20000,N,Executive\nN102,New Two,PROFESSIONAL,2026-12-01,ABCPN1235E,HDFC Bank,50100123456784,HDFC0001234,30000,,Consultant\n";
  r.impOk = await A("/api/employees/import", { form: fdOf(csvOk, true) });
  r.empCount = (await A("/api/employees")).length;
  r.bulkPrev = await A("/api/revisions/bulk", { body: { effective_from: "2027-01-01", reason: "Annual increment", percent: 10, rows: [{ employee_id: ids.E003 }, { employee_id: ids.E004, monthly_ctc: 30000 }] } });
  r.bulkDo = await A("/api/revisions/bulk", { body: { effective_from: "2027-01-01", reason: "Annual increment", percent: 10, rows: [{ employee_id: ids.E003 }, { employee_id: ids.E004, monthly_ctc: 30000 }], commit: true } });
  r.e3revs = (await A(`/api/employees/${ids.E003}`)).revisions.map((x) => [x.effective_from, x.monthly_ctc]);
  r.bulkConfirmEmpty = await tryErr(() => A("/api/probation/bulk-confirm", { body: { employee_ids: [] } }));
  const before3 = (await A("/api/payroll/runs/2026-12/compute", { method: "POST" })).rows.find((x) => x.emp_code === "E003").line;
  const cl = await A("/api/claims", { body: { employee_id: ids.E003, date: "2026-12-05", amount: 1200, category: "Travel", description: "Client visit auto fare", receipt: { name: "r.pdf", type: "application/pdf", b64: btoa("%PDF-1.4 test receipt") } } });
  r.claimBadReject = await tryErr(() => A(`/api/claims/${cl.id}/decide`, { body: { decision: "REJECT", note: "" } }));
  await A(`/api/claims/${cl.id}/decide`, { body: { decision: "APPROVE", approved_amount: 1000 } });
  r.claimRow = (await A("/api/claims")).find((x) => x.id === cl.id);
  const after3 = (await A("/api/payroll/runs/2026-12/compute", { method: "POST" })).rows.find((x) => x.emp_code === "E003").line;
  r.reimb = [after3.reimbursement, after3.net_pay - before3.net_pay, after3.gross_pay - before3.gross_pay, after3.tds - before3.tds];
  r.receipt = await fetchFile(`/api/claims/${cl.id}/receipt`);
  await A("/api/settings/overtime", { method: "PUT", body: { enabled: true } });
  r.otBadMult = await tryErr(() => A("/api/settings/overtime", { method: "PUT", body: { multiplier: 1.5 } }));
  await A("/api/settings/overtime", { method: "PUT", body: { multiplier: 2 } });
  await A("/api/attendance", { method: "PUT", body: { employee_id: ids.E004, day: "2026-12-02", in_time: "09:30", out_time: "20:30" } });
  r.otList = (await A("/api/overtime?month=2026-12")).rows.filter((x) => x.emp_code === "E004").map((x) => [x.day, x.extra_minutes, x.status]);
  await A("/api/overtime/decide", { body: { employee_id: ids.E004, day: "2026-12-02", decision: "APPROVE", minutes: 120 } });
  const l4 = (await A("/api/payroll/runs/2026-12/compute", { method: "POST" })).rows.find((x) => x.emp_code === "E004").line;
  r.ot = [l4.overtime, Math.round(l4.code_wages_full / 26 / 8 * 2 * 2), l4.attendance.comp_earned];
  r.shiftBad = await tryErr(() => A("/api/settings/shifts", { method: "PUT", body: [{ id: "s1", name: "Night", start: "22:00", end: "06:00" }] }));
  await A("/api/settings/shifts", { method: "PUT", body: [{ id: "s1", name: "Late", start: "11:00", end: "20:00" }] });
  { const e4 = await A(`/api/employees/${ids.E004}`); await A(`/api/employees/${ids.E004}`, { method: "PUT", body: { ...e4, shift_id: "s1" } }); }
  r.otShift = (await A("/api/overtime?month=2026-12")).rows.filter((x) => x.emp_code === "E004" && x.day === "2026-12-02").map((x) => [x.shift_end, x.extra_minutes]);
  const lr = await A("/api/leave/requests", { body: { employee_id: ids.E003, from: "2026-12-07", to: "2026-12-08", reason: "Family function" } });
  await A(`/api/leave/requests/${lr.id}/decide`, { body: { decision: "APPROVE" } });
  r.leaveAtt = (await A(`/api/attendance?month=2026-12&employee_id=${ids.E003}`)).filter((x) => x.day >= "2026-12-07" && x.day <= "2026-12-08").map((x) => x.status);
  r.leaveReq = (await A("/api/leave/requests")).find((x) => x.id === lr.id);
  r.tcal = (await A("/api/calendar?month=2026-12")).people.find((p) => p.emp_code === "E003").days["07"];
  await A(`/api/leave/requests/${lr.id}/decide`, { body: { decision: "CANCEL" } });
  r.leaveAfterCancel = (await A(`/api/attendance?month=2026-12&employee_id=${ids.E003}`)).filter((x) => x.day === "2026-12-07").map((x) => x.status);
  await A("/api/notices", { body: { title: "Office closed on 25 Dec", body: "Christmas holiday.", pinned: true } });
  r.notices = (await A("/api/notices")).length;
  await A("/api/documents", { body: { employee_id: ids.E001, title: "Degree certificate", file: { name: "deg.pdf", type: "application/pdf", b64: btoa("%PDF-1.4 degree") } } });
  r.docBadType = await tryErr(() => A("/api/documents", { body: { employee_id: ids.E001, file: { name: "x.exe", type: "application/x-msdownload", b64: btoa("MZ") } } }));
  const docs = await A(`/api/documents?employee_id=${ids.E001}`);
  r.docDl = await fetchFile(`/api/documents/${docs[0].id}`);
  const dr = await A("/api/letters/draft", { body: { type: "EXPERIENCE", employee_id: ids.E001 } });
  r.draftHasPh = dr.placeholders;
  r.issuePh = await tryErr(() => A("/api/letters", { body: { type: "EXPERIENCE", employee_id: ids.E001, body: dr.body, subject: dr.subject, signatory: "A Partner" } }));
  const fixed = dr.body.replace(/\[[^\]]+\]/g, (m) => m === "[he/she]" ? "he" : m === "[his/her]" ? "his" : "handled statutory audits with care");
  const lt = await A("/api/letters", { body: { type: "EXPERIENCE", employee_id: ids.E001, body: fixed, subject: dr.subject, signatory: "A Partner", signatory_title: "Partner" } });
  r.letterRef = lt.ref_no;
  r.letterPdf = await fetchFile(`/api/letters/${lt.id}/pdf`);
  await A(`/api/letters/${lt.id}/revoke`, { body: { reason: "Issued in error" } });
  r.letterStatus = (await A(`/api/letters?employee_id=${ids.E001}`))[0].status;
  r.salCert = (await A("/api/letters/draft", { body: { type: "SALARY_CERTIFICATE", employee_id: ids.E001 } })).body.includes("November 2026");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await A("/api/settings/company", { method: "PUT", body: { logo: png, logo_w: 1, logo_h: 1 } });
  r.zip = await fetchFile("/api/payroll/runs/2026-11/payslips.zip");
  r.zipDraft = await fetchFile("/api/payroll/runs/2026-12/payslips.zip");
  r.taxZip = await fetchFile("/api/reports/tax-computations.zip?month=2026-12");
  r.auditCsv = await (async () => { await A("/api/audit.csv"); return (await window.__lastDownload.blob.text()).split("\n").length; })();
  r.auditPdf = await fetchFile("/api/audit.pdf");
  await A("/api/checkin/rotate", { body: {} });
  r.poster = await fetchFile("/api/checkin/poster.pdf");
  r.portalLocal = await A("/api/portal/users");
  // ---- editability
  const advs = await A("/api/advances");
  const adv = advs.find((a) => a.recoveries.length > 0) || advs[0];
  r.advLow = await tryErr(() => A(`/api/advances/${adv.id}`, { method: "PUT", body: { amount: 1 } }));
  await A(`/api/advances/${adv.id}`, { method: "PUT", body: { installment: 0, note: "Paused for December" } });
  const advLine = (await A("/api/payroll/runs/2026-12/compute", { method: "POST" })).rows.find((x) => x.employee_id === adv.employee_id).line;
  r.advPaused = [advLine.advance_deduction, (await A("/api/advances")).find((a) => a.id === adv.id).installment];
  await A(`/api/advances/${adv.id}`, { method: "PUT", body: { installment: 1500 } });
  await A(`/api/payroll/runs/2026-12/inputs/${adv.employee_id}`, { method: "PUT", body: { advance_override: 700 } });
  const advLine2 = (await A("/api/payroll/runs/2026-12")).rows.find((x) => x.employee_id === adv.employee_id).line;
  r.advOverride = [advLine2.advance_deduction, advLine2.incentive];
  const e5 = await A(`/api/employees/${ids.E004}`);
  const saved = await A(`/api/employees/${ids.E004}`, { method: "PUT", body: { ...e5, pan: "BADPAN1" } });
  r.panWarn = [saved.pan, saved.warnings.length > 0];
  await A(`/api/employees/${ids.E004}`, { method: "PUT", body: { ...e5 } });
  const p1 = await A(`/api/employees/${ids.P001}`);
  const p1s = await A(`/api/employees/${ids.P001}`, { method: "PUT", body: { ...p1, tds_rate: 7.5 } });
  r.customRate = [p1s.tds_rate, p1s.warnings.length > 0];
  const p1line = (await A("/api/payroll/runs/2026-12/compute", { method: "POST" })).rows.find((x) => x.emp_code === "P001").line;
  r.customTds = [p1line.tds, p1line.gross_pay];
  await A(`/api/employees/${ids.P001}`, { method: "PUT", body: { ...p1 } });
  const cl2 = (await A("/api/claims")).find((x) => x.status === "APPROVED");
  await A(`/api/claims/${cl2.id}`, { method: "PUT", body: { approved_amount: 900, description: "Client visit auto fare, corrected" } });
  r.claimEdit = (await A("/api/claims")).find((x) => x.id === cl2.id);
  const lr2 = await A("/api/leave/requests", { body: { employee_id: ids.E003, from: "2026-12-09", to: "2026-12-09", reason: "Personal", approve: true } });
  await A(`/api/leave/requests/${lr2.id}`, { method: "PUT", body: { from: "2026-12-10", to: "2026-12-10" } });
  const att3 = await A(`/api/attendance?month=2026-12&employee_id=${ids.E003}`);
  r.leaveMoved = [att3.find((x) => x.day === "2026-12-09")?.status ?? null, att3.find((x) => x.day === "2026-12-10")?.status, (await A("/api/leave/requests")).find((x) => x.id === lr2.id).status];
  const nt = (await A("/api/notices"))[0];
  await A(`/api/notices/${nt.id}`, { method: "PUT", body: { title: "Office closed on 25 and 26 Dec" } });
  r.noticeEdit = (await A("/api/notices"))[0].title;
  const d2 = await A("/api/letters/draft", { body: { type: "EXPERIENCE", employee_id: ids.E002 } });
  const l1 = await A("/api/letters", { body: { type: "EXPERIENCE", employee_id: ids.E002, body: d2.body, subject: d2.subject, signatory: "A Partner", allow_placeholders: true } });
  const l2 = await A("/api/letters", { body: { type: "EXPERIENCE", employee_id: ids.E002, body: d2.body.replace(/\[[^\]]+\]/g, "x"), subject: d2.subject, signatory: "A Partner", replaces: l1.id } });
  const ls = await A(`/api/letters?employee_id=${ids.E002}`);
  r.reissue = [ls.find((x) => x.id === l1.id).status, ls.find((x) => x.id === l1.id).revoke_reason.includes(l2.ref_no), ls.find((x) => x.id === l2.id).status];
  await A("/api/settings/letter_templates", { method: "PUT", body: { OFFER: { subject: "Offer for {designation}", body: "Dear {first_name},\n\nWe offer you Rs {ctc} a month from {doj} at {firm}." } } });
  r.tpl = await A("/api/letters/draft", { body: { type: "OFFER", employee_id: ids.E001 } });
  r.leave = (await A("/api/leave/balances?month=2026-12")).map((x) => [x.emp_code, x.balance]);
  r.audit = (await A("/api/audit")).length;
  r.ids = ids;
  return r;
}
"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1500, "height": 950}, accept_downloads=True)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(URL)
    pg.evaluate("localStorage.clear(); localStorage.setItem('mockRole','ADMIN')")
    if SERVER: pg.evaluate(f"localStorage.setItem('svtvp-payroll-session', '{TOK['ADMIN']}')")
    pg.goto(URL)
    pg.wait_for_function("window.__api !== undefined", timeout=10000)
    pg.wait_for_timeout(800)
    r = pg.evaluate(JS_SETUP)
    check("employee E003 probation end = 15-11-2026", r["e003"]["probation_end"] == "2026-11-15")
    check("attendance import 7x25 days", r["import"]["created"] == 175, r["import"])
    check("bad CSV rejected whole", "unknown employee code" in str(r["badImport"]), r["badImport"])
    fe = r["firstErrors"]
    check("blank inputs red", set(["incentive", "conveyance_actual", "arrears"]) <= set(fe["E001"]), fe)
    check("probation blocks E003", "probation" in fe["E003"], fe)
    check("missing punch blocks E004", "attendance" in fe["E004"], fe)
    check("finalise refused while red", isinstance(r["finalizeBlocked"], str) and "still have errors" in r["finalizeBlocked"], r["finalizeBlocked"])
    check("no errors before finalise", r["preErrors"] == [], r["preErrors"])
    expected = {  # from the finalised Python backend run of the same month
        "A001": [30, 9000, 0, 0, 0, 0, 0, 9000], "E001": [29.9074, 29654, 2583, 0, 0, 0, 2500, 24571],
        "E002": [29, 61300, 3000, 0, 0, 0, 0, 58300], "E003": [30, 16087, 695, 61, 0, 0, 0, 15331],
        "E004": [30, 19662, 1699, 148, 0, 0, 0, 17815], "P001": [30, 45000, 0, 0, 0, 4500, 0, 40500],
        "P002": [30, 30000, 0, 0, 0, 0, 0, 30000]}
    for k, v in expected.items():
        got = r["final"]["lines"][k]
        check(f"{k} figures match hand calculation", all(abs(a - b) < 1e-6 for a, b in zip(got, v)), f"got {got} want {v}")
    check("net total 1,95,517", r["final"]["net"] == 195517, r["final"]["net"])
    check("Form 149 payee: TDS not deducted 3,000, deductee P001 has none", r["final"]["nd"]["P002"] == 3000 and r["final"]["nd"]["P001"] == 0, r["final"]["nd"])
    check("employee shows tds_mode", r["p002"].get("tds_mode") == "FORM149", r["p002"].get("tds_mode"))
    check("Form 149 working: nothing for FY 2025-26", r["f149none"] == 404, r["f149none"])
    import base64, io, openpyxl
    check("Form 149 working file", r["f149name"] == "Form149_Working_FY2026-27.xlsx", r["f149name"])
    if r["f149"]:
        open("/tmp/f149.xlsx", "wb").write(base64.b64decode(r["f149"]))
        wb = openpyxl.load_workbook("/tmp/f149.xlsx")
        d = wb["Monthly detail"]; sm = wb["By payee"]
        check("Form 149 detail row", [d["B6"].value, d["C6"].value, d["D6"].value, d["F6"].value] == ["Lakshmi V", "FLVPL6789R", 30000, 3000],
              [d["B6"].value, d["C6"].value, d["D6"].value, d["F6"].value])
        check("Form 149 detail has one row", d["B7"].value is None, d["B7"].value)
        check("Form 149 summary payee", sm["A6"].value == "Lakshmi V" and str(sm["D6"].value).startswith("=SUMIFS"), [sm["A6"].value, sm["D6"].value])
    check("finalised", r["final"]["status"] == "FINALIZED")
    check("attendance locked", r["lockAtt"] == 409, r["lockAtt"])
    check("inputs locked", r["lockInput"] == 409, r["lockInput"])
    check("revision into finalised month blocked", r["lockRev"] == 409, r["lockRev"])
    check("months must run in order", r["skipMonth"] == 409, r["skipMonth"])
    for k, v in r["sizes"].items():
        check(f"export {k}", v is not None and v[1] > 3000, v)
    check("Dec advance recovery 2500, balance 5000", r["decAdvance"] == [2500, 5000], r["decAdvance"])
    check("only latest month can be reopened", r["reopenNovBlocked"] == 409, r["reopenNovBlocked"])
    check("advance balance after Dec 5000", r["advAfterDec"] == [5000], r["advAfterDec"])
    check("reopen needs reason", r["reopenNoReason"] == 422, r["reopenNoReason"])
    check("reopen works", r["reopen"] == "DRAFT", r["reopen"])
    check("reopen reverses recovery", r["advAfterReopen"] == [7500], r["advAfterReopen"])
    check("leave: E002 used 1 day of 15", dict(r["leave"]).get("E002") == 14, r["leave"])
    check("audit log written", r["audit"] > 30, r["audit"])
    # ---- Phase 1 compliance
    e1 = r["ecr1"] or {}
    check("ECR refused: E002-E004 have no UAN", e1.get("err") == 422 and len(e1.get("list", [])) >= 3, e1)
    ecr = (r["ecr2"] or {}).get("text") or ""
    rows = [l.split("#~#") for l in ecr.strip().split("\n")] if ecr else []
    check("ECR: 4 members, 11 fields each", len(rows) == 4 and all(len(x) == 11 for x in rows), r["ecr2"])
    if rows:
        a = next(x for x in rows if x[0] == "101234567890")
        check("ECR E001: EPF wages 21527 (Rs 25,000 ceiling), EPS/EDLI 15000, EE 2583, EPS 1250, ER diff 1333", a[1] == "ARUN KUMAR" and a[3:9] == ["21527", "15000", "15000", "2583", "1250", "1333"], a)
    es = r["esic2"] or {}
    if es.get("b64"):
        open("/tmp/esic.xlsx", "wb").write(base64.b64decode(es["b64"]))
        ws = openpyxl.load_workbook("/tmp/esic.xlsx").worksheets[0]
        data = [[c.value for c in row] for row in ws.iter_rows(min_row=2) if row[0].value]
        check("ESIC: E003, E004 rows", len(data) == 2 and str(data[0][0]).startswith("31"), data)
    else:
        check("ESIC sheet", False, es)
    check("ECR refused for a draft month", (r["ecrDraft"] or {}).get("err") == 409, r["ecrDraft"])
    check("vouchers PDF", (r["vouchers"] or {}).get("size", 0) > 2000, r["vouchers"])
    rg = r["registers"] or {}
    if rg.get("b64"):
        open("/tmp/reg.xlsx", "wb").write(base64.b64decode(rg["b64"]))
        wb = openpyxl.load_workbook("/tmp/reg.xlsx")
        check("registers workbook has wages, muster roll, deductions", len(wb.sheetnames) >= 3, wb.sheetnames)
    else:
        check("registers workbook", False, rg)
    check("ESIC sheet or clear refusal", (r["esic"] or {}).get("b64") or (r["esic"] or {}).get("err") in (404, 422), r["esic"])
    check("checks list and diff", isinstance(r["checks"]["checks"], list) and len(r["checks"]["diff"]) >= 7, r["checks"])
    keys = [x["key"] for x in r["cal"]["items"]]
    check("calendar has TDS, PF for Nov", "TDS_2026-11" in keys and "PF_2026-11" in keys, keys)
    tdsNov = next(x for x in r["cal"]["items"] if x["key"] == "TDS_2026-11")
    check("TDS Nov due 07-12-2026", tdsNov["due"] == "2026-12-07", tdsNov)
    check("filing marked done", r["cal2"]["status"] == "DONE" and r["cal2"]["penalty_estimate"] == 0, r["cal2"])
    check("tax comparison has employees only", len(r["taxCmp"]["rows"]) == 4 and all(x["chosen_tax"] >= 0 for x in r["taxCmp"]["rows"]), r["taxCmp"]["rows"])
    check("tax computation PDF", (r["taxPdf"] or {}).get("size", 0) > 2000, r["taxPdf"])
    check("partner: 10% TDS above Rs 20,000, no PF/ESI/PT", r["partner"] is not None and r["partner"][1] == round(r["partner"][0] * 0.10) and r["partner"][2:] == [0, 0, 0], r["partner"])
    check("partner rate 2% allowed with a warning", r["partnerBadRate"] == "allowed", r["partnerBadRate"])
    ap = r["arrPrev"]
    check("arrears preview: Nov difference", len(ap["months"]) == 1 and ap["total"] > 0 and ap["pay_month"] == "2026-12", ap)
    check("arrears paid in Dec at new CTC", r["arrInDec"][0] == ap["total"] and r["arrInDec"][1] == 66000, r["arrInDec"])
    fp = r["fnfPrev"]
    labels = [i["label"] for i in fp["items"]]
    check("F&F E002: gratuity (3y8m -> 4y? no: < 5y)", "Gratuity" not in labels, labels)
    check("F&F E002: leave encashment and notice recovery", "Leave encashment" in labels and any("notice" in l for l in labels), labels)
    check("F&F saved and listed", r["fnfList"] == 1 and r["fnfSave"]["last_day"] == "2026-12-31", r["fnfSave"])
    check("F&F statement PDF", (r["fnfPdf"] or {}).get("size", 0) > 2000, r["fnfPdf"])
    # ---- Phase 2 admin side
    check("import: duplicate code blocks, bad PAN only warns", r["impBad"]["bad"] == 1 and not r["impBad"]["committed"], r["impBad"])
    check("import: 2 added", r["impOk"]["committed"] and r["impOk"]["ok"] == 2, r["impOk"])
    pl = {x["emp_code"]: x for x in r["bulkPrev"]["plan"]}
    check("bulk revision preview: +10% and fixed CTC", pl["E004"]["revised"] == 30000 and pl["E003"]["revised"] == round(pl["E003"]["current"] * 1.1), pl)
    check("bulk revision saved", ["2027-01-01", pl["E003"]["revised"]] in [list(x) for x in r["e3revs"]], r["e3revs"])
    check("bulk confirm needs people", r["bulkConfirmEmpty"] == 422)
    check("claim reject needs a note", r["claimBadReject"] == 422)
    check("claim approved for Dec payroll", r["claimRow"]["status"] == "APPROVED" and r["claimRow"]["pay_month"] == "2026-12" and r["claimRow"]["approved_amount"] == 1000, r["claimRow"])
    check("reimbursement: +1000 net, gross and TDS unchanged", r["reimb"] == [1000, 1000, 0, 0], r["reimb"])
    check("receipt download", (r["receipt"] or {}).get("size", 0) > 10, r["receipt"])
    check("overtime multiplier below 2 allowed (firm's choice)", r["otBadMult"] == "allowed")
    check("overtime candidate 120 min", ["2026-12-02", 120, "PENDING"] in [list(x) for x in r["otList"]], r["otList"])
    check("overtime paid at 2x wages/26/8, no comp minutes for paid OT", r["ot"][0] == r["ot"][1] and r["ot"][0] > 0 and r["ot"][2] == 0, r["ot"])
    check("night shift refused", r["shiftBad"] == 422)
    check("shift end used for overtime", r["otShift"] == [["20:00", 30]], r["otShift"])
    check("approved leave marks attendance", r["leaveAtt"] == ["LEAVE", "LEAVE"] and r["leaveReq"]["days"] == 2, [r["leaveAtt"], r["leaveReq"]])
    check("team calendar shows leave", r["tcal"] == "LEAVE", r["tcal"])
    check("cancelled leave cleared", r["leaveAfterCancel"] in ([], [None]), r["leaveAfterCancel"])
    check("notice published", r["notices"] == 1)
    check("document stored and downloaded", (r["docDl"] or {}).get("size", 0) > 5 and r["docBadType"] == 422, [r["docDl"], r["docBadType"]])
    check("letter draft flags placeholders; issue refused until filled", r["draftHasPh"] and r["issuePh"] == 422, [r["draftHasPh"], r["issuePh"]])
    check("letter issued with reference and PDF", r["letterRef"].startswith("SVTVP/HR/EXP/") and (r["letterPdf"] or {}).get("size", 0) > 5000, [r["letterRef"], r["letterPdf"]])
    check("letter revoked", r["letterStatus"] == "REVOKED")
    check("salary certificate lists finalised months", r["salCert"])
    check("payslips ZIP for a finalised month", (r["zip"] or {}).get("size", 0) > 5000, r["zip"])
    check("payslips ZIP refused for a draft month", (r["zipDraft"] or {}).get("err") == 409, r["zipDraft"])
    check("tax computations ZIP", (r["taxZip"] or {}).get("size", 0) > 3000, r["taxZip"])
    check("audit CSV has many rows", r["auditCsv"] > 30, r["auditCsv"])
    check("audit PDF", (r["auditPdf"] or {}).get("size", 0) > 3000, r["auditPdf"])
    check("check-in poster", (r["poster"] or {}).get("size", 0) > 3000, r["poster"])
    check("portal logins only on the hosted app", r["portalLocal"]["available"] is bool(SERVER), r["portalLocal"])
    check("loan amount can't go below what's recovered", r["advLow"] == 422, r["advLow"])
    check("loan paused with instalment 0", r["advPaused"] == [0, 0], r["advPaused"])
    check("this month's recovery changed alone, other inputs kept", r["advOverride"][0] == 700, r["advOverride"])
    check("bad PAN saved with a warning", r["panWarn"] == ["BADPAN1", True], r["panWarn"])
    check("custom TDS rate 7.5% saved and applied", r["customRate"] == [7.5, True] and r["customTds"][0] == max(0, round((315000 + r["customTds"][1]) * 0.075) - 31500), [r["customRate"], r["customTds"]])
    check("approved claim edited", r["claimEdit"]["approved_amount"] == 900 and "corrected" in r["claimEdit"]["description"], r["claimEdit"])
    check("approved leave moved to new date", r["leaveMoved"][1] == "LEAVE" and r["leaveMoved"][0] != "LEAVE" and r["leaveMoved"][2] == "APPROVED", r["leaveMoved"])
    check("notice edited", r["noticeEdit"] == "Office closed on 25 and 26 Dec")
    check("letter reissued: old one marked replaced", r["reissue"] == ["REVOKED", True, "ISSUED"], r["reissue"])
    check("custom letter template used", r["tpl"]["custom"] and r["tpl"]["subject"] == "Offer for Associate" and "Dear Arun" in r["tpl"]["body"] and "Rs 30,000" in r["tpl"]["body"] and "03-06-2024" in r["tpl"]["body"], r["tpl"])
    check("no page errors", not errors, errors[:3])
    json.dump(r["ids"], open("/tmp/ids.json", "w")); json.dump({k: v for k, v in r.items() if k not in ("f149",)}, open("/tmp/e2e_r.json", "w"), default=str)
    # HR role cannot do admin actions
    pg.evaluate("localStorage.setItem('mockRole','HR')")
    if SERVER: pg.evaluate(f"localStorage.setItem('svtvp-payroll-session', '{TOK['HR']}')")
    pg.goto(URL)
    pg.wait_for_function("window.__api !== undefined", timeout=10000)
    pg.wait_for_timeout(500)
    hr = pg.evaluate("""async () => { const A = window.__api; const t = async (f) => { try { await f(); return 'allowed'; } catch (e) { return e.status; } };
      return { fin: await t(() => A('/api/payroll/runs/2026-12/finalize', { method: 'POST' })),
               set: await t(() => A('/api/settings/company', { method: 'PUT', body: { name: 'x' } })),
               bank: await t(() => A('/api/payroll/runs/2026-12/bank.xlsx')),
               audit: await t(() => A('/api/audit')),
               input: await t(() => A('/api/payroll/runs/2026-12/compute', { method: 'POST' })) }; }""")
    check("HR cannot finalise", hr["fin"] == 403, hr)
    check("HR cannot change settings", hr["set"] == 403, hr)
    check("HR cannot download bank file", hr["bank"] == 403, hr)
    check("HR cannot read audit log", hr["audit"] == 403, hr)
    check("HR can recalculate", hr["input"] == "allowed", hr)
    pg.evaluate("localStorage.setItem('mockRole','ADMIN')")
    b.close()

print(f"\n{len(fails)} failure(s)")
sys.exit(1 if fails else 0)
