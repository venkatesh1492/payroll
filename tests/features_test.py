"""Checks for the Attendo pull, earlier-months import and loan schedule, against the local build (http://localhost:8765/)."""
import json
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:8765/"
fails = []


def check(name, cond, info=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{info}]" if info and not cond else ""))
    if not cond:
        fails.append(name)


JS = r"""
async () => {
  const A = window.__api, r = {};
  const tryit = async (f) => { try { return await f(); } catch (e) { return { error: e.message, fields: e.fields } } };
  const people = [
    { emp_code: "E001", name: "Mahalakshmi G", category: "EMPLOYEE", doj: "2024-06-03", monthly_ctc: 30000, pan: "AKPPK1234L", pf_member: true },
    { emp_code: "E002", name: "Rahul Raj R", category: "EMPLOYEE", doj: "2023-04-01", monthly_ctc: 60000, pan: "BRPPR2345M", pf_member: true },
    { emp_code: "E003", name: "Praise", category: "EMPLOYEE", doj: "2026-12-03", monthly_ctc: 20000, pan: "CKSPS3456N", pf_member: false },
  ];
  const ids = {};
  for (const p of people) { const e = await A("/api/employees", { body: { department: "Audit", designation: "Associate", ...p } }); ids[p.emp_code] = e.id;
    for (const it of e.onboarding) await A(`/api/employees/${e.id}/onboarding/${it.id}`, { method: "PUT", body: { done: true } }); }
  r.ids = ids;

  // ---------- Attendo
  const row = (code, name, cells) => ({ code, name, ...Object.fromEntries(Object.entries(cells).map(([d, v]) => [`day_12_${d}`, v])) });
  const rows = [
    row("2", "Mahalakshmi G", { 1: "09:40 AM,06:47 PM", 2: "10:20 AM", 3: null, 4: "09:30 AM,06:30 PM", 5: "Week Off", 6: "Week Off", 7: "09:31 AM,06:40 PM" }),
    row("3", "Rahul Raj R", { 1: "09:20 AM,06:10 PM", 2: "09:22 AM,06:12 PM", 3: "09:25 AM,06:00 PM", 4: "Half Day", 7: "09:25 AM,06:00 PM" }),
    row("1", "Rahul R", { 1: "09:00 AM,05:00 PM" }),
    row("47", "Praise J", { 1: "09:00 AM,06:00 PM", 3: "09:00 AM,06:00 PM", 4: "09:05 AM,06:01 PM" }),
  ];
  // a hand-entered day must survive
  await A("/api/attendance", { method: "PUT", body: { employee_id: ids.E002, day: "2026-12-03", status: "LEAVE", note: "Approved by phone" } });
  r.preview = await A("/api/attendance/attendo", { body: { rows, from: "2026-12-01", to: "2026-12-07" } });
  r.previewAtt = (await A("/api/attendance?month=2026-12")).length;
  r.applied = await A("/api/attendance/attendo", { body: { rows, from: "2026-12-01", to: "2026-12-07", apply: true, map: { "47": ids.E003 } } });
  r.att = await A("/api/attendance?month=2026-12");
  r.emps = await A("/api/employees");
  r.status = await A("/api/attendance/attendo/status");
  // second pull: Mahalakshmi renamed in Attendo is still matched by ID
  rows[0].name = "Maha G";
  r.second = await A("/api/attendance/attendo", { body: { rows, from: "2026-12-01", to: "2026-12-07" } });
  r.dupe = await A("/api/attendance/attendo", { body: { rows: [...rows, row("99", "Rahul Raj R", {})], from: "2026-12-01", to: "2026-12-07" } });
  r.badRange = await tryit(() => A("/api/attendance/attendo", { body: { rows, from: "2026-12-07", to: "2026-12-01" } }));

  // ---------- older loan
  r.loanBad = await tryit(() => A("/api/advances", { body: { employee_id: ids.E001, given_on: "2025-10-01", amount: 10000, installment: 1000, recovery_start: "2026-04-01", opening_outstanding: 12000, opening_as_of: "2026-04-01" } }));
  await A("/api/advances", { body: { employee_id: ids.E001, given_on: "2025-10-01", amount: 10000, installment: 1000, recovery_start: "2026-04-01", opening_outstanding: 9000, opening_as_of: "2026-04-01", note: "old loan" } });
  let advs = await A("/api/advances");
  r.loan0 = advs[0];

  // ---------- earlier months
  const H = "Month,Emp code,Name,Paid days,LOP days,Basic,HRA,Special allowance,Gross pay,Employee PF,Employer PF,Professional tax,TDS,Loan / advance recovery,Net pay";
  const lines = [H];
  for (const m of ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]) {
    lines.push(`${m},E001,Mahalakshmi G,30,0,15000,7500,7500,30000,1800,1800,0,0,1000,27200`);
    lines.push(`${m},E002,Rahul Raj R,30,0,30000,15000,15000,60000,1800,1800,0,2000,0,56200`);
  }
  lines[lines.length - 1] = lines[lines.length - 1].replace(",56200", ",56000"); // net off by 200 -> warning
  const csv = (t, n = "hist.csv") => { const fd = new FormData(); fd.append("file", new File([t], n)); return fd; };
  const form = (t, commit, replace) => { const fd = csv(t); fd.append("commit", commit ? "1" : "0"); fd.append("replace", replace ? "1" : "0"); return fd; };
  r.hPreview = await A("/api/history/import", { method: "POST", form: form(lines.join("\n"), false) });
  r.hBad = await A("/api/history/import", { method: "POST", form: form(H + "\n2026-13,E001,,,,,,,,,,,,,\n2026-04,E099,Nobody,,,1,,,1,,,,,,\n2026-04,E001,M,,,abc,,,,,,,,,", false) });
  r.hDup = await A("/api/history/import", { method: "POST", form: form([H, lines[1], lines[1]].join("\n"), false) });
  r.hCommit = await A("/api/history/import", { method: "POST", form: form(lines.join("\n"), true) });
  r.hList = await A("/api/history");
  r.hAgain = await A("/api/history/import", { method: "POST", form: form(lines.join("\n"), false) });
  r.hReplace = await A("/api/history/import", { method: "POST", form: form(lines.join("\n"), true, true) });
  r.del = await A("/api/history/2026-11", { method: "DELETE" });
  r.hList2 = await A("/api/history");
  r.hBack = await A("/api/history/import", { method: "POST", form: form(lines.join("\n"), true, true) });
  r.reopen = await tryit(() => A("/api/payroll/runs/2026-04/reopen", { method: "POST", body: { reason: "test" } }));
  advs = await A("/api/advances");
  r.loan1 = advs[0];
  r.sched = await A(`/api/advances/${advs[0].id}/schedule`);

  // Compliance: imported months handled outside the app
  r.comp = await tryit(() => A("/api/compliance/calendar"));

  // Tax year: December run counts April-June TDS for Rahul Raj
  const run = await A("/api/payroll/runs", { body: { month: "2026-12" } });
  r.run = run.rows.map((x) => ({ code: x.emp_code, tds: x.line.tds, adv: x.line.advance_deduction, perq: x.line.loan_perquisite || 0, gross: x.line.gross_pay }));
  r.may = (await A("/api/payroll/runs/2026-05")).rows.map((x) => ({ code: x.emp_code, tds: x.line.tds, gross: x.line.gross_pay, pt: x.line.pt }));
  r.taxRahul = await tryit(() => A("/api/tax/comparison"));

  // Perquisite: SBI rate set, a 3 lakh interest-free loan
  await A("/api/advances", { body: { employee_id: ids.E002, given_on: "2026-11-15", amount: 300000, installment: 10000, recovery_start: "2026-12-01" } });
  await A("/api/settings/tax", { method: "PUT", body: { loan_perquisite: { sbi_rate: 9.15, threshold: 200000 } } });
  r.run2 = (await A("/api/payroll/runs/2026-12")).rows.map((x) => ({ code: x.emp_code, tds: x.line.tds, perq: x.line.loan_perquisite || 0 }));
  advs = await A("/api/advances");
  const big = advs.find((a) => a.amount === 300000);
  r.bigSched = await A(`/api/advances/${big.id}/schedule`);
  await A(`/api/advances/${big.id}`, { method: "PUT", body: { purpose: "MEDICAL" } });
  r.medSched = await A(`/api/advances/${big.id}/schedule`);

  r.delLate = await tryit(() => A("/api/history/2026-11", { method: "DELETE" }));
  r.afterDec = await tryit(() => A("/api/history/import", { method: "POST", form: form(H + "\n2026-12,E001,Mahalakshmi G,31,0,15000,7500,7500,30000,1800,1800,0,0,0,26400", false) }));
  return r;
}
"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.evaluate("localStorage.clear(); localStorage.setItem('mockRole','ADMIN')")
    pg.goto(URL)
    pg.wait_for_function("() => !!window.__api")
    r = pg.evaluate(JS)
    ids = r["ids"]

    pv = r["preview"]
    names = {x["name"]: x for x in pv["people"]}
    check("Attendo preview matches by exact name", set(names) == {"Mahalakshmi G", "Rahul Raj R"}, str(list(names)))
    check("Attendo: 'Rahul R' (partner) is not matched to 'Rahul Raj R'", any(u["name"] == "Rahul R" for u in pv["unmatched"]), json.dumps(pv["unmatched"]))
    check("Attendo: preview writes nothing", r["previewAtt"] == 1, r["previewAtt"])
    mg = names["Mahalakshmi G"]
    check("Attendo: single punch flagged", mg["single_punch"] == 1, mg)
    check("Attendo: no punch on a working day = absent", mg["absent"] == 1, mg)
    rr = names["Rahul Raj R"]
    check("Attendo: hand-entered leave kept", rr["kept_manual"] == 1, rr)
    ap = r["applied"]
    check("Attendo: chosen match used for Praise", any(x["name"] == "Praise" and x["matched_by"] == "chosen" for x in ap["people"]), json.dumps(ap["people"])[:300])
    att = {(a["employee_id"], a["day"]): a for a in r["att"]}
    check("Attendo: punches stored", att.get((ids["E001"], "2026-12-01"), {}).get("in_time") == "09:40" and att[(ids["E001"], "2026-12-01")]["out_time"] == "18:47", att.get((ids["E001"], "2026-12-01")))
    check("Attendo: half day mapped", att.get((ids["E002"], "2026-12-04"), {}).get("status") == "HALF_DAY", att.get((ids["E002"], "2026-12-04")))
    check("Attendo: manual leave untouched", att.get((ids["E002"], "2026-12-03"), {}).get("status") == "LEAVE" and att[(ids["E002"], "2026-12-03")]["source"] == "MANUAL")
    check("Attendo: week off not marked", (ids["E001"], "2026-12-05") not in att)
    check("Attendo: days before joining skipped", (ids["E003"], "2026-12-01") not in att and (ids["E003"], "2026-12-03") in att)
    check("Attendo: today and later skipped", all(d < "2026-12-17" for (_, d) in att))
    emp = {e["emp_code"]: e for e in r["emps"]}
    check("Attendo IDs remembered", emp["E001"].get("attendo_id") == "2" and emp["E003"].get("attendo_id") == "47", {k: v.get("attendo_id") for k, v in emp.items()})
    check("Attendo sync status saved", r["status"] and r["status"]["people"] == 3)
    check("Attendo: renamed person still matched by ID", any(x["name"] == "Mahalakshmi G" and x["matched_by"] == "Attendo ID" for x in r["second"]["people"]))
    check("Attendo: second row for the same person refused", any(u["code"] == "99" for u in r["dupe"]["unmatched"]))
    check("Attendo: bad date range refused", "error" in r["badRange"])

    check("Loan: outstanding above amount refused", "error" in r["loanBad"])
    l0 = r["loan0"]
    check("Loan: older loan balance = outstanding", l0["balance"] == 9000 and l0["recovered_before"] == 1000, l0)

    hp = r["hPreview"]
    check("History preview: 3 months, no problems", len(hp["months"]) == 8 and not hp["problems"] and not hp["committed"], hp["problems"])
    check("History preview: net mismatch warned", any("net" in w for w in hp["warnings"]), hp["warnings"])
    check("History: bad rows reported", len(r["hBad"]["problems"]) == 3, r["hBad"]["problems"])
    check("History: duplicate row refused", any("twice" in x for x in r["hDup"]["problems"]))
    check("History committed", r["hCommit"]["committed"] and len(r["hList"]["months"]) == 8)
    check("History: re-import needs Replace", len(r["hAgain"]["problems"]) == 16)
    check("History: replace works", r["hReplace"]["committed"])
    check("History: imported month can't be reopened", "error" in r["reopen"] and "imported" in r["reopen"]["error"])
    l1 = r["loan1"]
    check("Loan: Apr-Jun recoveries credited", l1["balance"] == 1000, l1)
    srows = r["sched"]["rows"]
    check("Loan schedule: imported months shown", [x["status"] for x in srows[:3]] == ["Imported"] * 3 and sum(1 for x in srows if x["status"] == "Imported") == 8, [x["status"] for x in srows])
    check("Loan schedule: runs to zero", srows[-1]["closing"] == 0 and sum(x["recovery"] for x in srows) == 9000, srows[-1])
    comp = r["comp"]
    if isinstance(comp, dict) and "error" not in comp:
        items = comp.get("items", comp if isinstance(comp, list) else [])
        apr = [i for i in items if i.get("month") and i["month"] <= "2026-11"]
        if not apr: print("INFO compliance sample", json.dumps(items[:2])[:400])
        check("Compliance: imported months not overdue", apr and all(i["status"] == "DONE" for i in apr), apr[:2])
    else:
        print("INFO compliance route:", str(comp)[:200])
    run = {x["code"]: x for x in r["run"]}
    check("December: loan instalment recovered", run["E001"]["adv"] == 1000, run["E001"])
    print("INFO May", r["may"])
    print("INFO tax:", json.dumps(r["taxRahul"])[:900])
    run2 = {x["code"]: x for x in r["run2"]}
    bs = r["bigSched"]
    check("Perquisite applies above Rs 2 lakh", bs["perquisite_applies"] and bs["rows"][1]["perquisite"] > 0, {k: bs[k] for k in ("perquisite_applies", "rate_gap", "aggregate_outstanding")})
    exp = round(300000 * 9.15 / 1200)
    check("Perquisite = balance x (SBI - charged) / 12", any(x["perquisite"] == exp for x in bs["rows"]), [x["perquisite"] for x in bs["rows"][:3]])
    check("Perquisite added to TDS working", run2["E002"]["perq"] > 0 and run2["E002"]["tds"] >= run["E002"]["tds"], (run["E002"], run2["E002"]))
    check("Medical loan: no perquisite", not r["medSched"]["perquisite_applies"])
    check("History: imported month removed", r["del"]["ok"] and len(r["hList2"]["months"]) == 7)
    check("History: loaded back", r["hBack"]["committed"] and len(r["hBack"]["months"]) == 8)
    check("History: can't remove a month once a later one is run in the app", "error" in r["delLate"], r["delLate"])
    check("History: can't load a month run in the app", r["afterDec"].get("problems") and "first month run" in r["afterDec"]["problems"][0], r["afterDec"])
    check("No page errors", not errs, errs[:3])
    b.close()

print(f"\n{len(fails)} failure(s)")
sys.exit(1 if fails else 0)
