import json, sys, base64, requests
B = "http://localhost:8766/srv/"
ok = 0; bad = 0
def check(name, cond, info=""):
    global ok, bad
    if cond: ok += 1; print("PASS", name)
    else: bad += 1; print("FAIL", name, str(info)[:400])
def call(path, token=None, method=None, body=None):
    h = {"content-type": "application/json"}
    if token: h["authorization"] = "Bearer " + token
    m = method or ("POST" if body is not None else "GET")
    r = requests.request(m, B + path, headers=h, data=json.dumps(body) if body is not None else None)
    try: j = r.json()
    except Exception: j = {}
    return r.status_code, j

st, j = call("setup", body={"code": "e2e-setup-code-1", "name": "Admin", "email": "admin@x.in", "password": "adminpass123"})
if st != 200:
    st, j = call("login", body={"email": "admin@x.in", "password": "adminpass123"})
A = j["token"]
emp = lambda code, name: {"emp_code": code, "name": name, "category": "EMPLOYEE", "doj": "2026-01-01", "pan": "ABCPE1234F", "bank_account": "50100123456789", "ifsc": "HDFC0001234", "designation": "Executive"}
line = lambda eid, code: {"employee_id": eid, "emp_code": code, "name": code, "category": "EMPLOYEE", "month": "2026-11", "fy": "2026-04-01", "gross_pay": 20000, "net_pay": 18000,
  "total_deductions": 2000, "paid_days": 30, "calendar_days": 30, "lop_days": 0, "earned": {"BASIC": 10000, "HRA": 5000, "SPECIAL": 5000}, "pf_employee": 1200, "pf_employer": 1200,
  "esi_employee": 150, "esi_employer": 650, "pt": 0, "tds": 0, "advance_deduction": 0, "incentive": 0, "conveyance_actual": 0, "arrears": 0, "differential": 0, "leave_encashment": 0,
  "attendance": {"leave_balance_after": 7.5, "comp_closing": 0}, "employee": {"emp_code": code, "name": code, "doj": "2026-01-01"}}
ops = [
  {"op": "set", "path": "emp/EMPAAA1", "data": emp("P1", "Portal One")},
  {"op": "set", "path": "emp/EMPBBB2", "data": emp("P2", "Portal Two")},
  {"op": "set", "path": "cfg/settings", "data": {"company": {"name": "Test LLP", "address": "Chennai"}, "checkin": {"enabled": True, "code": "CODEabcdefgh2345"}}},
  {"op": "set", "path": "flines/2026-11__EMPAAA1", "data": line("EMPAAA1", "P1")},
  {"op": "set", "path": "flines/2026-11__EMPBBB2", "data": line("EMPBBB2", "P2")},
  {"op": "set", "path": "final/2026-11", "data": {"month": "2026-11"}},
  {"op": "set", "path": "letter/LtrOneAAAAAAAAAAA", "data": {"employee_id": "EMPAAA1", "name": "Portal One", "title": "Experience Certificate", "ref_no": "SVTVP/HR/EXP/2026/001", "body": "SECRET BODY TEXT", "letter_date": "2026-12-01", "status": "ISSUED"}},
  {"op": "set", "path": "letter/LtrTwoBBBBBBBBBBB", "data": {"employee_id": "EMPBBB2", "name": "Portal Two", "title": "Salary Certificate", "ref_no": "SVTVP/HR/SAL/2026/001", "body": "x", "letter_date": "2026-12-01", "status": "ISSUED"}},
  {"op": "set", "path": "edoc/DocTwo22", "data": {"employee_id": "EMPBBB2", "title": "Two's doc", "name": "t.pdf", "type": "application/pdf", "size": 5}},
  {"op": "set", "path": "edocdata/DocTwo22", "data": {"b64": base64.b64encode(b"%PDF-two").decode()}},
  {"op": "set", "path": "edoc/DocOne11", "data": {"employee_id": "EMPAAA1", "title": "One's doc", "name": "o.pdf", "type": "application/pdf", "size": 5, "visible_to_employee": True}},
  {"op": "set", "path": "edocdata/DocOne11", "data": {"b64": base64.b64encode(b"%PDF-one").decode()}},
  {"op": "set", "path": "edoc/DocHidden", "data": {"employee_id": "EMPAAA1", "title": "Hidden", "name": "h.pdf", "type": "application/pdf", "size": 5, "visible_to_employee": False}},
  {"op": "set", "path": "notice/N1", "data": {"title": "Holiday", "body": "Closed", "published_at": "2026-12-01T00:00:00Z"}},
  {"op": "set", "path": "notice/N2", "data": {"title": "Old", "body": "Expired", "published_at": "2026-11-01T00:00:00Z", "expires_on": "2026-11-30"}},
  {"op": "set", "path": "lreq/LeaveTwo", "data": {"employee_id": "EMPBBB2", "from": "2026-12-20", "to": "2026-12-20", "status": "PENDING", "reason": "x"}},
  {"op": "set", "path": "sec/EMPAAA1", "data": {"aadhaar": "123412341234"}},
]
st, j = call("db", A, body={"ops": ops}); check("admin seeds data", st == 200, j)

st, j = call("users", A, body={"email": "ghost@x.in", "name": "Ghost", "role": "EMPLOYEE", "employee_id": "NOPE1234", "password": "ghostpass123"})
check("login refused for unknown employee", st == 400, j)
st, j = call("users", A, body={"email": "one@x.in", "name": "Portal One", "role": "EMPLOYEE", "employee_id": "EMPAAA1", "password": "onepass12345"})
check("employee login created", st == 200, j); uid = j.get("id")
st, j = call("users", A, body={"email": "one2@x.in", "name": "Portal One", "role": "EMPLOYEE", "employee_id": "EMPAAA1", "password": "onepass12345"})
check("second login for same employee refused", st == 409, j)
st, j = call(f"users/{uid}", A, method="PATCH", body={"role": "ADMIN"})
st, j = call("users", A); u1 = [u for u in j["users"] if u["id"] == uid][0]
check("employee login cannot be promoted", u1["role"] == "EMPLOYEE" and u1["employee_id"] == "EMPAAA1", u1)

st, j = call("login", body={"email": "one@x.in", "password": "onepass12345"}); E = j.get("token")
check("employee signs in", st == 200 and j["user"]["role"] == "EMPLOYEE", j)
for path, m, b in [("db", "POST", {"ops": [{"op": "get", "path": "emp/EMPBBB2"}]}), ("db", "POST", {"ops": [{"op": "list", "coll": "flines"}]}),
                   ("db", "POST", {"ops": [{"op": "set", "path": "att/x__EMPAAA1", "data": {}}]}), ("users", "GET", None), ("profiles?ids=x", "GET", None),
                   ("export", "GET", None), ("restore", "POST", {"app": "SVTVP Payroll", "data": {}})]:
    st, j = call(path, E, method=m, body=b)
    check(f"employee blocked from {path} {m}", st == 403, (st, j))

st, h = call("me/home", E); check("home loads", st == 200, h)
check("home: own payslip only", [p["month"] for p in h["payslips"]] == ["2026-11"], h.get("payslips"))
check("home: only own letters, without body", [l["ref_no"] for l in h["letters"]] == ["SVTVP/HR/EXP/2026/001"] and "body" not in h["letters"][0], h.get("letters"))
check("home: only own visible documents", [d["title"] for d in h["documents"]] == ["One's doc"], h.get("documents"))
check("home: expired notices hidden", [n["title"] for n in h["notices"]] == ["Holiday"], h.get("notices"))
check("home: no other people's leave", h["leave_requests"] == [], h.get("leave_requests"))
check("home: leave balance from last payslip", h["leave_balance"] == {"as_of": "2026-11", "balance": 7.5}, h.get("leave_balance"))
check("home: no Aadhaar or full bank number", "aadhaar" not in json.dumps(h) and "50100123456789" not in json.dumps(h), "")
st, j = call("me/payslip?month=2026-11", E); check("own payslip", st == 200 and j["line"]["employee_id"] == "EMPAAA1", j)
st, j = call("me/payslip?month=2026-10", E); check("unfinalised month refused", st == 404, j)
st, j = call("me/document?id=DocTwo22", E); check("someone else's document refused", st == 404, j)
st, j = call("me/document?id=DocHidden", E); check("hidden document refused", st == 404, j)
st, j = call("me/document?id=DocOne11", E); check("own document", st == 200 and base64.b64decode(j["b64"]) == b"%PDF-one", j)
st, j = call("me/letter?id=LtrTwoBBBBBBBBBBB", E); check("someone else's letter refused", st == 404, j)
st, j = call("me/letter?id=LtrOneAAAAAAAAAAA", E); check("own letter", st == 200 and j["letter"]["body"] == "SECRET BODY TEXT", j)
st, j = call("me/leave", E, body={"from": "2026-12-22", "to": "2026-12-21", "reason": "x"}); check("bad leave refused with fields", st == 422 and "to" in j.get("fields", {}), j)
st, j = call("me/leave", E, body={"from": "2026-12-22", "to": "2026-12-23", "reason": "Family visit"}); check("leave applied", st == 200, j); lid = j.get("id")
st, j = call("me/leave/LeaveTwo/cancel", E, body={}); check("cannot withdraw someone else's leave", st == 404, j)
st, j = call(f"me/leave/{lid}/cancel", E, body={}); check("withdraw own pending leave", st == 200, j)
st, j = call("me/claim", E, body={"date": "2026-12-01", "amount": 500, "category": "Travel", "description": "Auto fare", "receipt": {"name": "a.exe", "type": "application/x-msdownload", "b64": "TVo="}})
check("claim with bad receipt type refused", st == 422 and "file" in j.get("fields", {}), j)
st, j = call("me/claim", E, body={"date": "2030-01-01", "amount": 500, "category": "Travel", "description": "Auto"}); check("future-dated claim refused", st == 422, j)
st, j = call("me/claim", E, body={"date": "2026-12-01", "amount": 500, "category": "Travel", "description": "Auto fare", "receipt": {"name": "r.pdf", "type": "application/pdf", "b64": base64.b64encode(b"%PDF-r").decode()}})
check("claim submitted", st == 200, j); cid = j.get("id")
st, j = call("db", A, body={"ops": [{"op": "get", "path": f"exp/{cid}"}, {"op": "get", "path": f"rcpt/{cid}"}]})
check("admin sees claim and receipt", j["results"][0]["data"]["status"] == "PENDING" and j["results"][1]["exists"], j)
st, j = call("me/tax", E, body={"regime": "OLD", "decl": {"c80": 150000, "d80": "abc"}}); check("bad declaration refused", st == 422, j)
st, j = call("me/tax", E, body={"regime": "OLD", "decl": {"c80": 150000, "rent_paid_annual": 120000}}); check("declaration submitted", st == 200, j)
st, j = call("db", A, body={"ops": [{"op": "get", "path": "taxsub/EMPAAA1"}]}); check("admin sees declaration", j["results"][0]["data"]["regime"] == "OLD", j)
st, j = call("me/punch", E, body={"code": "WRONGcode"}); check("wrong check-in code refused", st == 403, j)
st, j = call("me/punch", E, body={"code": "CODEabcdefgh2345"}); check("check-in recorded", st == 200 and j["kind"] == "IN", j); day = j.get("day", "")
st, j = call("me/punch", E, body={"code": "CODEabcdefgh2345"}); check("double scan within 2 minutes refused", st == 409, j)
st, j = call("db", A, body={"ops": [{"op": "get", "path": f"att/{day[:7]}__EMPAAA1"}]})
check("check-in written to attendance", j["results"][0]["data"]["days"][day[8:]]["src"] == "CHECKIN", j)
st, j = call("db", A, body={"ops": [{"op": "list", "coll": "audit"}]}); check("portal actions audited", sum(1 for d in j["results"][0]["docs"] if d["data"]["detail"].get("via") == "employee portal") >= 6, len(j["results"][0]["docs"]))
st, j = call("verify?id=LtrOneAAAAAAAAAAA"); check("public letter check", st == 200 and j["status"] == "ISSUED" and j["company"] == "Test LLP" and "body" not in j, j)
st, j = call("verify?id=Nope12345678"); check("unknown letter", st == 404, j)
st, j = call("verify?id=../../x"); check("bad letter id", st == 404, j)
st, j = call("me/home", A); check("admin cannot use portal routes", st == 403, j)
st, j = call("password", E, body={"current": "onepass12345", "password": "newonepass123"}); check("employee changes password", st == 200, j)
st, j = call(f"users/{uid}", A, method="PATCH", body={"active": False})
st, j = call("me/home", E); check("switched-off login is signed out", st == 401, j)
print(f"{ok} / {ok + bad}"); sys.exit(1 if bad else 0)
