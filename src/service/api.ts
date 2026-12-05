/**
 * In-browser implementation of the payroll API, backed by the app's database.
 * Mirrors the FastAPI backend route for route, so the UI is unchanged.
 * Safeguards: months run in order; finalising recomputes and refuses if anything is red;
 * finalised months are locked; only the latest month can be reopened (with a reason); every change is audited.
 */
import { ApiError } from "../errors";
import * as E from "../engine/engine";
import { delDoc, getDoc, isAdmin, list, me, newId, requireAdmin, requireWrite, saveFile, setDoc, updateDoc } from "../store";
import { DEFAULT_CATEGORIES, DEFAULT_COMPONENTS, DEFAULT_SETTINGS, DEFAULT_STATUTORY } from "./defaults";
import * as V from "./validators";
import * as X from "./exports";

const today = () => { const d = new Date(); return E.iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
const nowIso = () => new Date().toISOString();
const fmtD = (s: string) => s.split("-").reverse().join("-");
const monLabel = (m: string) => new Date(m.slice(0, 7) + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "numeric" });
const err = (status: number, msg: string) => new ApiError(status, msg);
const fieldsErr = (fields: Record<string, string>) => new ApiError(422, "Some fields need attention.", fields);
const mkey = (m: string) => m.slice(0, 7);
const lineId = (m: string, eid: string) => `${mkey(m)}__${eid}`;

async function audit(action: string, entity: string, entity_id: string | null, detail: any = {}) {
  try { await setDoc(`audit/${Date.now().toString(36)}-${newId().slice(0, 6)}`, { ts: nowIso(), user: me().id, action, entity, entity_id, detail }); }
  catch { /* audit failure never blocks the action */ }
}

// ------------------------------------------------------------------ config
async function loadSettings() {
  const s = (await getDoc("cfg/settings")) || {};
  const out: any = structuredClone(DEFAULT_SETTINGS);
  for (const [k, v] of Object.entries(s)) {
    if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) && v && typeof v === "object") out[k] = { ...out[k], ...(v as any) };
    else out[k] = v;
  }
  return out;
}
async function loadStatutory(): Promise<(E.StatConfig & { id: string })[]> {
  const d = await getDoc("cfg/statutory");
  return ((d?.configs as any[]) || DEFAULT_STATUTORY).slice().sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1));
}
async function loadComponents() { return ((await getDoc("cfg/components"))?.list as any[]) || DEFAULT_COMPONENTS; }
async function loadCategories() { return ((await getDoc("cfg/categories"))?.list as any[]) || DEFAULT_CATEGORIES; }
async function loadHolidays(): Promise<Record<string, string>> { return (await getDoc("cfg/holidays"))?.days || {}; }

function statOn(configs: E.StatConfig[], day: string) {
  let c: E.StatConfig | null = null;
  for (const x of configs) if (x.effective_from <= day) c = x;
  if (!c) throw err(400, `No statutory configuration is in force on ${fmtD(day)}. Add one in Settings.`);
  return c;
}
function statSegments(configs: E.StatConfig[], month: string): [string, string, E.StatConfig][] {
  const ms = E.monthStart(month), me_ = E.monthEnd(month);
  let cur = statOn(configs, ms), start = ms;
  const segs: [string, string, E.StatConfig][] = [];
  for (const c of configs.filter((x) => x.effective_from > ms && x.effective_from <= me_)) {
    segs.push([start, E.addDays(c.effective_from, -1), cur]);
    start = c.effective_from; cur = c;
  }
  segs.push([start, me_, cur]);
  return segs;
}
const num = (v: any, d = 0) => (v === "" || v === null || v === undefined || isNaN(Number(v)) ? d : Number(v));
function structureRules(settings: any, comps: any[]): E.StructureRules {
  const s = settings.structure;
  return { basic_pct: num(s.basic_pct), basic_basis: s.basic_basis, da_pct_of_basic: num(s.da_pct_of_basic), hra_pct_of_basic: num(s.hra_pct_of_basic),
    conveyance_fixed: num(s.conveyance_fixed), other_allowance_fixed: num(s.other_allowance_fixed), esi_base: s.esi_base,
    component_flags: Object.fromEntries(comps.filter((c) => c.kind === "FIXED").map((c) => [c.code, { pf: c.pf, esi: c.esi, pt: c.pt }])) };
}
const attendanceRules = (s: any): E.AttendanceRules => ({ ...s.attendance, grace_minutes: num(s.attendance.grace_minutes),
  monthly_late_allowance: num(s.attendance.monthly_late_allowance), minutes_per_day: num(s.attendance.minutes_per_day, 540),
  weekly_offs: (s.attendance.weekly_offs || []).map(Number) });
const leaveRules = (s: any): E.LeaveRules => ({ annual_days: num(s.leave.annual_days), eligibility_months: num(s.leave.eligibility_months),
  rounding: s.leave.rounding, encash_divisor: num(s.leave.encash_divisor, 30), encash_month: num(s.leave.encash_month, 3) });
const variableFlags = (comps: any[]) => Object.fromEntries(comps.filter((c) => c.kind === "VARIABLE").map((c) => [c.code, { pf: c.pf, esi: c.esi, pt: c.pt }]));
const catRules = (cats: any[]) => Object.fromEntries(cats.map((c) => [c.category, c])) as Record<string, any>;

// ------------------------------------------------------------------ employees
type Emp = any;
async function employees(): Promise<Emp[]> { return (await list("emp")).sort((a: any, b: any) => (a.emp_code < b.emp_code ? -1 : 1)); }
async function revisionsMap(): Promise<Record<string, any[]>> {
  const out: Record<string, any[]> = {};
  for (const r of await list("rev")) out[r._id] = (r.list || []).slice().sort((a: any, b: any) => (a.effective_from < b.effective_from ? -1 : 1));
  return out;
}
async function probationMap(): Promise<Record<string, any>> { return Object.fromEntries((await list("prob")).map((p) => [p._id, p])); }
function allRevisions(e: Emp, revs: any[] = []) {
  return [{ id: "join", effective_from: E.monthStart(e.doj), monthly_ctc: e.joining_ctc, reason: "On joining" }, ...revs];
}
function ctcOn(e: Emp, revs: any[] | undefined, day: string): number | null {
  let v: number | null = null;
  for (const r of allRevisions(e, revs)) if (r.effective_from <= day) v = Number(r.monthly_ctc);
  return v;
}
function statusOf(e: Emp, prob: any) {
  const t = today();
  if (e.dol && e.dol < t) return "EXITED";
  if (e.category !== "EMPLOYEE" || !e.probation_end) return "ACTIVE";
  if (prob) return "CONFIRMED";
  return e.probation_end < t ? "REVIEW DUE" : "PROBATION";
}
function missingFields(e: Emp) {
  const m: string[] = [];
  if (!e.pan && e.category !== "ARTICLE") m.push("PAN");
  if (!e.bank_account) m.push("Bank account");
  if (!e.ifsc) m.push("IFSC");
  if (e.category === "EMPLOYEE" && (e.pf_member === null || e.pf_member === undefined)) m.push("PF membership");
  if (e.category === "EMPLOYEE" && !e.aadhaar_last4) m.push("Aadhaar");
  if (e.category === "PROFESSIONAL" && (e.tds_rate === null || e.tds_rate === undefined)) m.push("TDS rate");
  return m;
}
function empOut(e: Emp, revs: any[] | undefined, prob: any, full = false) {
  const t = today();
  const o: any = { id: e._id || e.id, emp_code: e.emp_code, name: e.name, category: e.category, doj: e.doj, dol: e.dol || null,
    department: e.department || "", designation: e.designation || "", status: statusOf(e, prob),
    current_ctc: ctcOn(e, revs, t >= e.doj ? t : e.doj), probation_end: e.probation_end || null,
    probation_due: statusOf(e, prob) === "REVIEW DUE", onboarding_done: (e.onboarding || []).filter((x: any) => x.done).length,
    onboarding_total: (e.onboarding || []).length, missing: missingFields(e) };
  if (full) Object.assign(o, {
    email: e.email || "", phone: e.phone || "", bank_name: e.bank_name || "", ifsc: e.ifsc || "", pan: e.pan || "",
    bank_account_masked: e.bank_account ? "XXXX" + e.bank_account.slice(-4) : "", aadhaar_masked: e.aadhaar_last4 ? "XXXX XXXX " + e.aadhaar_last4 : "",
    pf_member: e.pf_member ?? null, pf_on_full_wages: !!e.pf_on_full_wages, uan: e.uan || "", esi_ip: e.esi_ip || "",
    tds_rate: e.tds_rate ?? null, tds_mode: e.tds_mode ?? (e.tds_rate ? "DEDUCT" : null), article_course: e.article_course || "", article_start: e.article_start || null,
    revisions: allRevisions(e, revs), onboarding: e.onboarding || [], probation_review: prob || null, joining_ctc: e.joining_ctc });
  return o;
}
async function getEmp(id: string) { const e = await getDoc(`emp/${id}`); if (!e) throw err(404, "Employee not found."); e._id = id; return e; }

function cleanEmp(b: any, isAdminUser: boolean) {
  b.emp_code = String(b.emp_code || "").trim().toUpperCase();
  b.name = String(b.name || "").split(/\s+/).filter(Boolean).join(" ");
  b.pan = String(b.pan || "").trim().toUpperCase();
  b.ifsc = String(b.ifsc || "").trim().toUpperCase();
  if (b.bank_account !== null && b.bank_account !== undefined) b.bank_account = String(b.bank_account).replace(/\s/g, "");
  if (b.aadhaar !== null && b.aadhaar !== undefined) b.aadhaar = String(b.aadhaar).replace(/\s/g, "");
  const f: Record<string, string> = {};
  if (!b.emp_code) f.emp_code = "Enter a code.";
  if (!b.name) f.name = "Enter the name.";
  if (!b.doj) f.doj = "Enter the joining date.";
  if (!["EMPLOYEE", "PROFESSIONAL", "ARTICLE"].includes(b.category)) f.category = "Choose a category.";
  for (const [k, fn] of [["pan", V.checkPan], ["ifsc", V.checkIfsc], ["uan", V.checkUan], ["esi_ip", V.checkEsi]] as const) {
    const m = fn(String(b[k] || "")); if (m) f[k] = m;
  }
  if (b.bank_account) { const m = V.checkAccount(b.bank_account); if (m) f.bank_account = m; }
  if (b.aadhaar) {
    const m = V.checkAadhaar(b.aadhaar); if (m) f.aadhaar = m;
    if (!isAdminUser) f.aadhaar = "Only an Admin can record Aadhaar numbers.";
  }
  if (b.dol && b.dol < b.doj) f.dol = "Leaving date cannot be before joining date.";
  if (b.tds_rate !== null && b.tds_rate !== undefined && b.tds_rate !== "" && ![0, 2, 10, 20].includes(Number(b.tds_rate))) f.tds_rate = "TDS rate must be 0 (not liable), 2, 10 or 20.";
  if (b.tds_mode && !["DEDUCT", "FORM149"].includes(b.tds_mode)) f.tds_mode = "Choose whether TDS is deducted.";
  if (b.category === "PROFESSIONAL" && b.tds_mode === "FORM149") {
    if (Number(b.tds_rate) === 20) f.tds_mode = "Form 149 needs the payee's PAN and return; not available at the no-PAN rate.";
    else if (!b.pan) f.tds_mode = "Enter the payee's PAN: Form 149 cannot be filed without it.";
  }
  if (b.category === "ARTICLE" && b.article_course && !["CA", "CMA"].includes(b.article_course)) f.article_course = "Course must be CA or CMA.";
  if (Object.keys(f).length) throw fieldsErr(f);
}
const EMP_FIELDS = ["emp_code", "name", "category", "doj", "dol", "department", "designation", "email", "phone", "bank_name", "ifsc", "pan",
  "pf_member", "pf_on_full_wages", "uan", "esi_ip", "tds_rate", "tds_mode", "article_course", "article_start"];
function applyEmp(e: any, b: any) {
  for (const f of EMP_FIELDS) e[f] = b[f] === undefined ? null : b[f];
  if (e.dol === "") e.dol = null;
  if (e.article_start === "") e.article_start = null;
  if (e.category !== "EMPLOYEE") { e.pf_member = null; e.pf_on_full_wages = false; }
  if (e.category !== "PROFESSIONAL") e.tds_rate = null;
  if (e.tds_rate === "") e.tds_rate = null;
  if (e.tds_rate !== null) e.tds_rate = Number(e.tds_rate);
  e.tds_mode = e.tds_rate ? (e.tds_mode === "FORM149" ? "FORM149" : "DEDUCT") : null;
  if (b.bank_account !== null && b.bank_account !== undefined) e.bank_account = b.bank_account;
}

// ------------------------------------------------------------------ months / locking
async function finals(): Promise<Record<string, any>> { return Object.fromEntries((await list("final")).map((f) => [f._id, f])); }
async function runsAll(): Promise<Record<string, any>> { return Object.fromEntries((await list("runs")).map((r) => [r._id, r])); }
async function isLocked(day: string) { return !!(await getDoc(`final/${mkey(day)}`)); }
async function assertUnlocked(day: string, what = "This change") {
  if (await isLocked(day)) throw err(409, `${what} affects ${monLabel(day)}, which is finalised. An Admin must reopen that month first.`);
}
async function assertNoFinalizedFrom(day: string, what: string) {
  const f = Object.keys(await finals()).filter((m) => m >= mkey(day)).sort();
  if (f.length) throw err(409, `${what}: payroll for ${monLabel(f[0] + "-01")} is already finalised. Reopen it first.`);
}
async function latestFinalizedEnd(): Promise<string | null> {
  const f = Object.keys(await finals()).sort();
  return f.length ? E.monthEnd(f[f.length - 1] + "-01") : null;
}

// ------------------------------------------------------------------ payroll context
async function monthContext(month: string) {
  const [settings, statutory, comps, cats, holidays, emps, revs, probs, advs, fin, adjs] = await Promise.all([
    loadSettings(), loadStatutory(), loadComponents(), loadCategories(), loadHolidays(), employees(), revisionsMap(), probationMap(),
    list("adv"), finals(), list("adj")]);
  const ms = E.monthStart(month), me_ = E.monthEnd(month), fy = E.fyStart(month), prev = E.addMonths(ms, -1);
  const [att, flFy, flPrev] = await Promise.all([
    list("att", [["month", "==", mkey(ms)]]), list("flines", [["fy", "==", fy]]), list("flines", [["month", "==", mkey(prev)]])]);
  return { settings, statutory, comps, cats: catRules(cats), catList: cats, holidays, emps, revs, probs, advs, fin, adjs, att, flFy, flPrev,
    structure: structureRules(settings, comps), attendance: attendanceRules(settings), leave: leaveRules(settings),
    vflags: variableFlags(comps), segments: statSegments(statutory, ms), ms, me: me_ };
}
type Ctx = Awaited<ReturnType<typeof monthContext>>;

function inService(e: Emp, ms: string, me_: string) { return e.doj <= me_ && (!e.dol || e.dol >= ms); }

function advanceBalances(ctx: { advs: any[]; fin: Record<string, any> }, excludeMonth?: string) {
  const rec: Record<string, number> = {};
  for (const [m, f] of Object.entries(ctx.fin)) {
    if (m === excludeMonth) continue;
    for (const [aid, amt] of Object.entries(f.recoveries || {})) rec[aid] = (rec[aid] || 0) + Number(amt);
  }
  return rec;
}

function buildInput(ctx: Ctx, e: Emp, inputs: any): E.MonthInput {
  const id = e._id, cat = ctx.cats[e.category];
  const revs = ctx.revs[id];
  const ctc = ctcOn(e, revs, e.dol && e.dol < ctx.me ? e.dol : ctx.me);
  const prob = ctx.probs[id];
  let esiRef: number | null = null;
  if (cat.statutory && ctc !== null) {
    let ref = E.halfYearStart(ctx.ms) > e.doj ? E.halfYearStart(ctx.ms) : e.doj;
    if (e.probation_end) { const c = E.addDays(e.probation_end, 1); if (c > ref) ref = c; }
    if (ref > ctx.me) ref = ctx.me;
    const refCtc = ctcOn(e, revs, ref) ?? ctc;
    esiRef = E.computeStructure(refCtc, ctx.structure, statOn(ctx.statutory, ref), { category: e.category, pf_applicable: !!e.pf_member, pf_full: !!e.pf_on_full_wages, esi_possible: true }).esi_wages;
  }
  const snap: E.EmployeeSnapshot = {
    id, code: e.emp_code, name: e.name, category: e.category, doj: e.doj, dol: e.dol || null, monthly_ctc: ctc,
    probation_end: e.category === "EMPLOYEE" ? e.probation_end || null : null, probation_decided: !!prob,
    pf_member: e.pf_member ?? null, pf_on_full_wages: !!e.pf_on_full_wages, tds_rate: e.tds_rate ?? null, tds_mode: e.tds_mode ?? null,
    has_pan: !!e.pan || e.category === "ARTICLE" || (e.category === "PROFESSIONAL" && Number(e.tds_rate) === 20),
    has_bank: !!(e.bank_account && e.ifsc), esi_wage_reference: esiRef,
  };
  const a = ctx.att.find((x: any) => x.emp_id === id);
  const days: E.DayRecord[] = a ? Object.entries(a.days || {}).map(([dd, r]: any) => ({ day: `${mkey(ctx.ms)}-${dd}`, in_time: r.i || null, out_time: r.o || null, status: r.s || null })) : [];
  const v = inputs?.[id] || {};
  const variables: E.VariableInput = { incentive: v.incentive ?? null, conveyance_actual: v.conveyance_actual ?? null, arrears: v.arrears ?? null,
    arrears_pf: v.arrears_pf ?? null, arrears_esi: v.arrears_esi ?? null, arrears_pt: v.arrears_pt ?? null, advance_override: v.advance_override ?? null };
  const rec = advanceBalances(ctx, mkey(ctx.ms));
  const advances = ctx.advs.filter((x: any) => x.employee_id === id && x.recovery_start <= ctx.ms)
    .sort((p: any, q: any) => (p.given_on + p._id < q.given_on + q._id ? -1 : 1))
    .map((x: any) => ({ advance_id: x._id, balance: Number(x.amount) - (rec[x._id] || 0), installment: Number(x.installment) }))
    .filter((x) => x.balance > 0);
  // leave
  let leave: E.LeaveContext = { balance_before_credit: 0, credit_days: 0, credit_date: null };
  if (cat.leave) {
    const [cd, days_] = E.entitlement(e.doj, ctx.ms, ctx.leave);
    const fy = E.fyStart(ctx.ms);
    const adj = ctx.adjs.filter((x: any) => x.employee_id === id && x.kind === "LEAVE" && x.fy_start === fy).reduce((s: number, x: any) => s + Number(x.quantity), 0);
    const availed = ctx.flFy.filter((l: any) => l.employee_id === id && l.month < mkey(ctx.ms)).reduce((s: number, l: any) => s + Number(l.attendance.leave_availed), 0);
    const credit = cd && cd >= ctx.ms && cd <= ctx.me ? days_ : 0;
    leave = { balance_before_credit: adj - availed + (cd && cd < ctx.ms ? days_ : 0), credit_days: credit, credit_date: credit ? cd : null };
  }
  // comp opening
  const prevLine = ctx.flPrev.find((l: any) => l.employee_id === id);
  const comp = prevLine ? Number(prevLine.attendance.comp_closing)
    : ctx.adjs.filter((x: any) => x.employee_id === id && x.kind === "COMP" && x.fy_start === E.fyStart(ctx.ms)).reduce((s: number, x: any) => s + Number(x.quantity), 0);
  // PT history
  const hs = mkey(E.halfYearStart(ctx.ms));
  const prior = ctx.flFy.filter((l: any) => l.employee_id === id && l.month >= hs && l.month < mkey(ctx.ms));
  // opening PT for the half-year (months paid before the app was used), recorded as adjustments keyed to the half-year start
  const hsFull = E.halfYearStart(ctx.ms);
  const ptAdj = (kind: string) => ctx.adjs.filter((x: any) => x.employee_id === id && x.kind === kind && x.fy_start === hsFull).reduce((s: number, x: any) => s + Number(x.quantity), 0);
  const pt: E.PTContext = { mode: ctx.settings.payroll.pt_mode,
    prior_pt_gross: prior.reduce((s: number, l: any) => s + Number(l.pt_gross), 0) + ptAdj("PT_GROSS"),
    prior_pt_deducted: prior.reduce((s: number, l: any) => s + Number(l.pt), 0) + ptAdj("PT_PAID") };
  let differential: E.Differential | null = null;
  if (prob && prob.decision === "DIFFERENTIAL" && prob.differential_month === ctx.ms && prob.differential_amount)
    differential = { amount: Number(prob.differential_amount), pf: prob.diff_pf ?? null, esi: prob.diff_esi ?? null, pt: prob.diff_pt ?? null };
  return { month: ctx.ms, employee: snap, category_rule: cat, stat_segments: ctx.segments, structure_rules: ctx.structure,
    attendance_rules: ctx.attendance, leave_rules: ctx.leave, holidays: new Set(Object.keys(ctx.holidays)), days, variables, advances,
    leave, comp_opening_minutes: comp, pt, differential, variable_flags: ctx.vflags };
}

function computeAll(ctx: Ctx, run: any) {
  const blockOnb = !!ctx.settings.payroll.block_on_incomplete_onboarding;
  return ctx.emps.filter((e) => inService(e, ctx.ms, ctx.me)).map((e) => {
    const line = E.computeMonth(buildInput(ctx, e, run.inputs || {}));
    const pending = (e.onboarding || []).filter((o: any) => !o.done).map((o: any) => o.label);
    if (pending.length) {
      const msg = `Onboarding incomplete: ${pending.join(", ")}`;
      if (blockOnb) (line.errors.onboarding ||= []).push(msg); else line.warnings.push(msg);
    }
    return { e, line };
  });
}

function rowsOut(pairs: { e: Emp; line: any }[], inputs: any) {
  return pairs.map(({ e, line }) => {
    const i = inputs?.[e._id] || {};
    return { employee_id: e._id, emp_code: e.emp_code, name: e.name, category: e.category,
      inputs: { incentive: i.incentive ?? null, conveyance_actual: i.conveyance_actual ?? null, arrears: i.arrears ?? null,
        arrears_pf: i.arrears_pf ?? null, arrears_esi: i.arrears_esi ?? null, arrears_pt: i.arrears_pt ?? null,
        advance_override: i.advance_override ?? null, remarks: i.remarks || "" },
      line, errors: line.errors, warnings: line.warnings, has_errors: Object.keys(line.errors).length > 0 };
  }).sort((a, b) => (a.emp_code < b.emp_code ? -1 : 1));
}

async function runDetail(month: string) {
  const m = mkey(month);
  const run = await getDoc(`runs/${m}`);
  if (!run) throw err(404, "Payroll run not found.");
  const fin = await getDoc(`final/${m}`);
  let rows: any[];
  if (fin) {
    const [fl, emps] = await Promise.all([list("flines", [["month", "==", m]]), employees()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    rows = rowsOut(fl.map((l: any) => ({ e: byId[l.employee_id] || { _id: l.employee_id, emp_code: l.emp_code, name: l.name, category: l.category }, line: l })), run.inputs);
  } else {
    const ctx = await monthContext(m + "-01");
    rows = rowsOut(computeAll(ctx, run), run.inputs);
  }
  const sum = (k: string) => rows.reduce((s, r) => s + Number(r.line[k] || 0), 0);
  return { run: { id: m, month: m + "-01", status: fin ? "FINALIZED" : "DRAFT", computed_at: nowIso(), finalized_at: fin?.finalized_at || null,
    reopen_count: run.reopen_count || 0, employees: rows.length, with_errors: rows.filter((r) => r.has_errors).length,
    net_total: sum("net_pay"), gross_total: sum("gross_pay") }, rows };
}

async function startRun(month: string) {
  requireWrite();
  const ms = E.monthStart(month), m = mkey(ms);
  if (await getDoc(`runs/${m}`)) return runDetail(m);
  const runs = await runsAll(), fin = await finals();
  const earlier = Object.keys(runs).filter((x) => x < m).sort();
  if (earlier.length) {
    const last = earlier[earlier.length - 1];
    if (!fin[last]) throw err(409, `Finalise ${monLabel(last + "-01")} before starting ${monLabel(ms)}.`);
    if (mkey(E.addMonths(last + "-01", 1)) !== m) throw err(409, `Months must run in sequence: next month to run is ${monLabel(E.addMonths(last + "-01", 1))}.`);
  }
  if (Object.keys(runs).some((x) => x > m)) throw err(409, "A later month already exists; earlier months cannot be started now.");
  statOn(await loadStatutory(), ms);
  await setDoc(`runs/${m}`, { month: m, created_at: nowIso(), created_by: me().id, reopen_count: 0, inputs: {} });
  await audit("create", "payroll_run", m, {});
  return runDetail(m);
}

async function finalizeRun(m: string) {
  requireAdmin();
  if (await getDoc(`final/${m}`)) throw err(409, "This month is already finalised.");
  const run = await getDoc(`runs/${m}`);
  if (!run) throw err(404, "Payroll run not found.");
  const ctx = await monthContext(m + "-01");
  const pairs = computeAll(ctx, run);
  const bad = pairs.filter((p) => Object.keys(p.line.errors).length);
  if (bad.length) throw err(422, `${bad.length} employee(s) still have errors (red cells). Fix them before finalising.`);
  if (!pairs.length) throw err(422, "There are no employees in service this month.");
  const recoveries: Record<string, number> = {};
  for (const { e, line } of pairs) {
    for (const a of line.advance_allocation) recoveries[a.advance_id] = (recoveries[a.advance_id] || 0) + a.amount;
    await setDoc(`flines/${lineId(m, e._id)}`, { ...line, month: m, fy: E.fyStart(m + "-01"), emp_code: e.emp_code, name: e.name,
      employee: { emp_code: e.emp_code, name: e.name, designation: e.designation || "", department: e.department || "", doj: e.doj, pan: e.pan || "",
        uan: e.uan || "", esi_ip: e.esi_ip || "", ifsc: e.ifsc || "", bank_name: e.bank_name || "", bank_last4: (e.bank_account || "").slice(-4),
        article_course: e.article_course || "", article_start: e.article_start || null, tds_rate: e.tds_rate ?? null, tds_mode: e.tds_mode ?? null } });
  }
  const net = pairs.reduce((s, p) => s + p.line.net_pay, 0), gross = pairs.reduce((s, p) => s + p.line.gross_pay, 0);
  await setDoc(`final/${m}`, { month: m, finalized_at: nowIso(), finalized_by: me().id, net_total: net, gross_total: gross, employees: pairs.length, recoveries });
  await audit("finalize", "payroll_run", m, { net_total: net, employees: pairs.length });
  return runDetail(m);
}

async function reopenRun(m: string, reason: string) {
  requireAdmin();
  if (!(await getDoc(`final/${m}`))) throw err(409, "Only a finalised month can be reopened.");
  if (!reason || reason.trim().length < 5) throw err(422, "Give a reason for reopening (at least 5 characters).");
  const later = Object.keys(await runsAll()).filter((x) => x > m).sort();
  if (later.length) throw err(409, `${monLabel(later[0] + "-01")} exists after this month. Only the latest month can be reopened.`);
  await delDoc(`final/${m}`);
  for (const l of await list("flines", [["month", "==", m]])) await delDoc(`flines/${l._id}`);
  const run = await getDoc(`runs/${m}`);
  await updateDoc(`runs/${m}`, { reopen_count: (run?.reopen_count || 0) + 1 });
  await audit("reopen", "payroll_run", m, { reason: reason.trim() });
  return runDetail(m);
}

// ------------------------------------------------------------------ attendance CSV
const STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HALF_LEAVE"];
function pDate(s: string) {
  s = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return E.iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return E.iso(+m[3], +m[2], +m[1]);
  throw new Error(`bad date '${s}'`);
}
function pTime(s: string): string | null {
  s = (s || "").trim().toUpperCase();
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/.exec(s);
  if (!m) throw new Error(`bad time '${s}'`);
  let h = +m[1];
  if (m[3]) { if (h < 1 || h > 12) throw new Error(`bad time '${s}'`); if (m[3] === "PM" && h !== 12) h += 12; if (m[3] === "AM" && h === 12) h = 0; }
  if (h > 23 || +m[2] > 59) throw new Error(`bad time '${s}'`);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
async function importCsv(file: File) {
  requireWrite();
  const text = (await file.text()).replace(/^﻿/, "");
  const rows = csvRows(text);
  if (!rows.length) throw err(422, "The file is empty or has no header row.");
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (r: string[], n: string) => (head.indexOf(n) >= 0 ? (r[head.indexOf(n)] || "").trim() : "");
  const punch = head.includes("timestamp") || (head.includes("time") && !head.includes("in_time"));
  if (!head.includes("emp_code") || (!punch && !head.includes("date"))) throw err(422, "Header must include emp_code and date (or emp_code and timestamp).");
  const emps = await employees();
  const byCode = Object.fromEntries(emps.map((e) => [e.emp_code, e]));
  const errors: string[] = [];
  const parsed = new Map<string, [string | null, string | null, string | null]>();
  const punches = new Map<string, string[]>();
  rows.slice(1).forEach((r, idx) => {
    const n = idx + 2;
    const code = col(r, "emp_code").toUpperCase();
    if (!code) return;
    const e = byCode[code];
    if (!e) { errors.push(`Row ${n}: unknown employee code '${code}'.`); return; }
    try {
      if (punch) {
        let d: string, t: string | null;
        if (head.includes("timestamp")) {
          const ts = col(r, "timestamp").replace("T", " ");
          const sp = ts.search(/\s/);
          if (sp < 0) throw new Error(`bad timestamp '${ts}'`);
          d = pDate(ts.slice(0, sp)); t = pTime(ts.slice(sp + 1));
        } else { d = pDate(col(r, "date")); t = pTime(col(r, "time")); }
        if (!t) throw new Error("missing time");
        const k = `${e._id}|${d}`;
        punches.set(k, [...(punches.get(k) || []), t]);
      } else {
        const d = pDate(col(r, "date"));
        const i = pTime(col(r, "in_time")), o = pTime(col(r, "out_time"));
        const st = col(r, "status").toUpperCase().replace(/\s+/g, "_") || null;
        if (st && !STATUSES.includes(st)) throw new Error(`status must be one of ${STATUSES.join(", ")}`);
        const k = `${e._id}|${d}`;
        if (parsed.has(k)) throw new Error("duplicate row for the same employee and date");
        parsed.set(k, [i, o, st]);
      }
    } catch (ex: any) { errors.push(`Row ${n}: ${ex.message}.`); }
  });
  for (const [k, ts] of punches) { ts.sort(); parsed.set(k, [ts[0], ts.length > 1 ? ts[ts.length - 1] : null, null]); }
  const fin = await finals();
  for (const k of parsed.keys()) {
    const d = k.split("|")[1];
    if (fin[mkey(d)]) { errors.push(`${fmtD(d)}: ${monLabel(d)} is finalised - remove these rows or reopen the month.`); break; }
  }
  if (errors.length) throw new ApiError(422, `${errors.length} problem(s) found - nothing was imported.`, undefined, errors.slice(0, 200));
  // group per employee-month document
  const groups = new Map<string, { emp: string; month: string; days: Record<string, any> }>();
  for (const [k, [i, o, s]] of parsed) {
    const [eid, d] = k.split("|");
    const gid = `${mkey(d)}__${eid}`;
    if (!groups.has(gid)) groups.set(gid, { emp: eid, month: mkey(d), days: {} });
    groups.get(gid)!.days[d.slice(8)] = { i, o, s, src: "IMPORT" };
  }
  let created = 0, updated = 0;
  for (const [gid, g] of groups) {
    const cur = (await getDoc(`att/${gid}`)) || { month: g.month, emp_id: g.emp, days: {} };
    for (const [dd, v] of Object.entries(g.days)) { if (cur.days[dd]) updated++; else created++; cur.days[dd] = v; }
    await setDoc(`att/${gid}`, cur);
  }
  await audit("import", "attendance", null, { file: file.name, created, updated });
  return { created, updated, mode: punch ? "punch-log" : "daily" };
}

// ------------------------------------------------------------------ router
type Opts = { method?: string; body?: any; form?: FormData };
export async function handle(path: string, opts: Opts = {}): Promise<any> {
  const method = (opts.method || (opts.body !== undefined || opts.form ? "POST" : "GET")).toUpperCase();
  const [p, qs] = path.split("?");
  const q = new URLSearchParams(qs || "");
  const b = opts.body ?? {};
  const seg = p.replace(/^\/api\//, "").split("/");
  const R = (re: RegExp) => re.exec(p.replace(/^\/api/, ""));
  let m: RegExpExecArray | null;

  // ---- identity
  if (p === "/api/auth/me") { const u = me(); return { id: u.id, username: u.id, full_name: u.name, role: u.role === "VIEW" ? "HR" : u.role, active: true, view_only: u.role === "VIEW" }; }

  // ---- dashboard
  if (p === "/api/dashboard") {
    const [emps, probs, settings, statutory, runs, fin] = await Promise.all([employees(), probationMap(), loadSettings(), loadStatutory(), runsAll(), finals()]);
    const t = today();
    const active = emps.filter((e) => !(e.dol && e.dol < t));
    const setup: string[] = [];
    if (!settings.company?.name) setup.push("Company name and address are not set (Settings > Company). They print on every payslip.");
    try { statOn(statutory, t); } catch { setup.push("No statutory configuration is in force today (Settings > Statutory rates)."); }
    const ms = Object.keys(runs).sort();
    const last = ms[ms.length - 1];
    const next = last ? (fin[last] ? mkey(E.addMonths(last + "-01", 1)) : last) : mkey(t);
    const byCat: Record<string, number> = {};
    active.forEach((e) => { byCat[e.category] = (byCat[e.category] || 0) + 1; });
    return {
      headcount: active.length, by_category: byCat,
      on_probation: active.filter((e) => statusOf(e, probs[e._id]) === "PROBATION").length,
      probation_due: active.filter((e) => statusOf(e, probs[e._id]) === "REVIEW DUE").map((e) => ({ id: e._id, emp_code: e.emp_code, name: e.name, probation_end: e.probation_end })),
      onboarding_pending: active.filter((e) => (e.onboarding || []).some((o: any) => !o.done)).map((e) => ({ id: e._id, emp_code: e.emp_code, name: e.name, pending: e.onboarding.filter((o: any) => !o.done).map((o: any) => o.label) })),
      missing_data: active.filter((e) => missingFields(e).length).map((e) => ({ id: e._id, emp_code: e.emp_code, name: e.name, missing: missingFields(e) })),
      setup, last_run: last ? { id: last, month: last + "-01", status: fin[last] ? "FINALIZED" : "DRAFT" } : null, next_month: next + "-01",
    };
  }

  // ---- employees
  if (p === "/api/employees" && method === "GET") {
    const [emps, revs, probs] = await Promise.all([employees(), revisionsMap(), probationMap()]);
    return emps.map((e) => empOut(e, revs[e._id], probs[e._id]));
  }
  if (p === "/api/employees" && method === "POST") {
    requireWrite();
    cleanEmp(b, isAdmin());
    if (!(Number(b.monthly_ctc) > 0)) throw fieldsErr({ monthly_ctc: "Enter the monthly CTC / fee / stipend." });
    const emps = await employees();
    if (emps.some((e) => e.emp_code === b.emp_code)) throw fieldsErr({ emp_code: "This employee code is already used." });
    await assertNoFinalizedFrom(b.doj, "Cannot add an employee with this joining date");
    const settings = await loadSettings();
    const id = newId();
    const e: any = { created_at: nowIso(), created_by: me().id, joining_ctc: Number(b.monthly_ctc) };
    applyEmp(e, b);
    if (e.category === "EMPLOYEE") {
      const months = num(settings.payroll.probation_months);
      e.probation_end = months > 0 ? E.addDays(E.addMonths(e.doj, months), -1) : null;
    } else e.probation_end = null;
    e.onboarding = (settings.onboarding_template || []).map((label: string, i: number) => ({ id: String(i), label, done: false, done_at: null, done_by: null }));
    if (b.aadhaar) { e.aadhaar_last4 = b.aadhaar.slice(-4); }
    await setDoc(`emp/${id}`, e);
    if (b.aadhaar) await setDoc(`sec/${id}`, { aadhaar: b.aadhaar });
    if (b.already_confirmed && e.category === "EMPLOYEE" && e.probation_end) {
      requireAdmin();
      await setDoc(`prob/${id}`, { decision: "UNCHANGED", remarks: "Existing employee, confirmed before go-live", decided_by: me().id, decided_at: nowIso() });
    }
    await audit("create", "employee", id, { code: e.emp_code, ctc: e.joining_ctc, already_confirmed: !!b.already_confirmed });
    e._id = id;
    return empOut(e, [], await getDoc(`prob/${id}`), true);
  }
  if ((m = R(/^\/employees\/([^/]+)$/))) {
    const id = m[1];
    if (method === "GET") { const [e, rv, pr] = await Promise.all([getEmp(id), getDoc(`rev/${id}`), getDoc(`prob/${id}`)]); return empOut(e, rv?.list, pr, true); }
    if (method === "PUT") {
      requireWrite();
      const e = await getEmp(id);
      cleanEmp(b, isAdmin());
      if (b.emp_code !== e.emp_code && (await employees()).some((x) => x.emp_code === b.emp_code)) throw fieldsErr({ emp_code: "This employee code is already used." });
      if (b.doj !== e.doj) await assertNoFinalizedFrom(b.doj < e.doj ? b.doj : e.doj, "Changing the joining date");
      if ((b.dol || null) !== (e.dol || null)) { const ds = [b.dol, e.dol].filter(Boolean).sort(); await assertNoFinalizedFrom(ds[0], "Changing the leaving date"); }
      if (b.category !== e.category) await assertNoFinalizedFrom(e.doj, "Changing the category of an employee already paid");
      const changes: any = {};
      for (const f of ["name", "category", "doj", "dol", "pf_member", "pf_on_full_wages", "tds_rate", "tds_mode", "pan", "ifsc"]) if ((e[f] ?? null) !== (b[f] ?? null)) changes[f] = [e[f] ?? null, b[f] ?? null];
      if (b.bank_account) changes.bank_account = "changed";
      applyEmp(e, b);
      if (b.aadhaar) { e.aadhaar_last4 = b.aadhaar.slice(-4); await setDoc(`sec/${id}`, { aadhaar: b.aadhaar }); changes.aadhaar = "changed"; }
      if (b.probation_end && b.probation_end !== e.probation_end) {
        requireAdmin();
        if (await getDoc(`prob/${id}`)) throw err(409, "Probation has already been decided.");
        changes.probation_end = [e.probation_end, b.probation_end];
        e.probation_end = b.probation_end;
      }
      const { _id, ...doc } = e;
      await setDoc(`emp/${id}`, doc);
      await audit("update", "employee", id, { changes });
      return handle(`/api/employees/${id}`);
    }
    if (method === "DELETE") {
      requireAdmin();
      if ((await list("flines")).some((l: any) => l.employee_id === id)) throw err(409, "This person has payroll history. Set a leaving date instead of deleting.");
      const e = await getEmp(id);
      await delDoc(`emp/${id}`); await delDoc(`rev/${id}`); await delDoc(`prob/${id}`); if (isAdmin()) await delDoc(`sec/${id}`);
      await audit("delete", "employee", id, { code: e.emp_code });
      return { ok: true };
    }
  }
  if ((m = R(/^\/employees\/([^/]+)\/sensitive$/))) {
    requireAdmin();
    const e = await getEmp(m[1]);
    const s = await getDoc(`sec/${m[1]}`);
    await audit("reveal_sensitive", "employee", m[1]);
    return { bank_account: e.bank_account || "", aadhaar: s?.aadhaar || "" };
  }
  if ((m = R(/^\/employees\/([^/]+)\/revisions$/)) && method === "POST") {
    requireAdmin();
    const id = m[1], e = await getEmp(id);
    const eff = b.effective_from, ctc = Number(b.monthly_ctc);
    if (!eff || E.parse(eff).d !== 1) throw err(422, "A salary revision must take effect from the 1st of a month. Use arrears for any part-month difference.");
    if (!(ctc > 0)) throw err(422, "Enter a monthly amount greater than zero.");
    if (!b.reason || String(b.reason).trim().length < 3) throw err(422, "Give a reason (at least 3 characters).");
    if (eff < E.monthStart(e.doj)) throw err(422, "Revision cannot be before the joining month.");
    if (eff === E.monthStart(e.doj)) throw err(422, "That is the joining month. Edit the joining CTC instead, or choose a later month.");
    await assertNoFinalizedFrom(eff, "Adding this revision");
    const rv = (await getDoc(`rev/${id}`)) || { list: [] };
    const ex = rv.list.find((r: any) => r.effective_from === eff);
    const old = ex ? ex.monthly_ctc : null;
    if (ex) Object.assign(ex, { monthly_ctc: ctc, reason: b.reason, created_by: me().id });
    else rv.list.push({ id: newId(), effective_from: eff, monthly_ctc: ctc, reason: b.reason, created_by: me().id, created_at: nowIso() });
    await setDoc(`rev/${id}`, rv);
    await audit("revise_ctc", "employee", id, { effective: eff, old, new: ctc, reason: b.reason });
    return handle(`/api/employees/${id}`);
  }
  if ((m = R(/^\/employees\/([^/]+)\/revisions\/([^/]+)$/)) && method === "DELETE") {
    requireAdmin();
    const [, id, rid] = m;
    if (rid === "join") throw err(409, "The joining CTC cannot be deleted; add a revision instead.");
    const rv = (await getDoc(`rev/${id}`)) || { list: [] };
    const r = rv.list.find((x: any) => x.id === rid);
    if (!r) throw err(404, "Revision not found.");
    await assertNoFinalizedFrom(r.effective_from, "Deleting this revision");
    rv.list = rv.list.filter((x: any) => x.id !== rid);
    await setDoc(`rev/${id}`, rv);
    await audit("delete_revision", "employee", id, { effective: r.effective_from, ctc: r.monthly_ctc });
    return { ok: true };
  }
  if ((m = R(/^\/employees\/([^/]+)\/joining-ctc$/)) && method === "PUT") {
    requireAdmin();
    const e = await getEmp(m[1]);
    const ctc = Number(b.monthly_ctc);
    if (!(ctc > 0)) throw err(422, "Enter a monthly amount greater than zero.");
    await assertNoFinalizedFrom(e.doj, "Changing the joining CTC");
    const old = e.joining_ctc;
    e.joining_ctc = ctc;
    const { _id, ...doc } = e;
    await setDoc(`emp/${m[1]}`, doc);
    await audit("revise_ctc", "employee", m[1], { effective: "joining", old, new: ctc });
    return handle(`/api/employees/${m[1]}`);
  }
  if ((m = R(/^\/employees\/([^/]+)\/onboarding\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const e = await getEmp(m[1]);
    const o = (e.onboarding || []).find((x: any) => x.id === m![2]);
    if (!o) throw err(404, "Checklist item not found.");
    Object.assign(o, { done: !!b.done, done_by: b.done ? me().id : null, done_at: b.done ? nowIso() : null });
    await updateDoc(`emp/${m[1]}`, { onboarding: e.onboarding });
    await audit("onboarding", "employee", m[1], { item: o.label, done: !!b.done });
    return { ok: true };
  }
  if (p === "/api/probation/pending") {
    const [emps, probs, revs] = await Promise.all([employees(), probationMap(), revisionsMap()]);
    const t = Date.parse(today());
    return emps.filter((e) => e.category === "EMPLOYEE" && e.probation_end && !probs[e._id] && !(e.dol && e.dol <= e.probation_end))
      .map((e) => ({ id: e._id, emp_code: e.emp_code, name: e.name, doj: e.doj, probation_end: e.probation_end,
        days_left: Math.round((Date.parse(e.probation_end) - t) / 86400000), current_ctc: ctcOn(e, revs[e._id], e.probation_end) }))
      .filter((x) => x.days_left <= 15).sort((a, b2) => (a.probation_end < b2.probation_end ? -1 : 1));
  }
  if ((m = R(/^\/employees\/([^/]+)\/probation$/))) {
    requireAdmin();
    const id = m[1], e = await getEmp(id);
    if (method === "POST") {
      if (e.category !== "EMPLOYEE" || !e.probation_end) throw err(404, "No probation to decide for this person.");
      if (await getDoc(`prob/${id}`)) throw err(409, "Probation has already been decided. Undo the decision first to change it.");
      await assertUnlocked(e.probation_end, "Confirming this probation");
      const rv: any = { decision: b.decision, remarks: b.remarks || "", decided_by: me().id, decided_at: nowIso() };
      if (b.decision === "REVISION") {
        const ctc = Number(b.new_ctc), eff = b.revision_effective;
        if (!(ctc > 0) || !eff || E.parse(eff).d !== 1) throw err(422, "Enter the revised CTC and an effective month (1st of the month).");
        await assertNoFinalizedFrom(eff, "Applying this revision");
        if (eff <= E.monthStart(e.doj)) throw err(422, "The revision must start after the joining month.");
        const revs = (await getDoc(`rev/${id}`)) || { list: [] };
        if (revs.list.some((r: any) => r.effective_from === eff)) throw err(409, "A revision already exists for that month.");
        revs.list.push({ id: newId(), effective_from: eff, monthly_ctc: ctc, reason: "Post-probation revision", created_by: me().id, created_at: nowIso() });
        Object.assign(rv, { new_ctc: ctc, revision_effective: eff });
        await setDoc(`rev/${id}`, revs);
      } else if (b.decision === "DIFFERENTIAL") {
        const amt = Number(b.differential_amount), mon = b.differential_month;
        if (!(amt > 0) || !mon || E.parse(mon).d !== 1) throw err(422, "Enter the differential amount and the payroll month it is paid in.");
        if ([b.diff_pf, b.diff_esi, b.diff_pt].some((x) => x === null || x === undefined)) throw err(422, "Choose whether the differential attracts PF, ESI and PT.");
        await assertUnlocked(mon, "Paying this differential");
        Object.assign(rv, { differential_amount: amt, differential_month: mon, diff_pf: b.diff_pf, diff_esi: b.diff_esi, diff_pt: b.diff_pt });
      } else if (b.decision !== "UNCHANGED") throw err(422, "Decision must be UNCHANGED, REVISION or DIFFERENTIAL.");
      await setDoc(`prob/${id}`, rv);
      await audit("probation_decision", "employee", id, b);
      return handle(`/api/employees/${id}`);
    }
    if (method === "DELETE") {
      const rv = await getDoc(`prob/${id}`);
      if (!rv) throw err(404, "No decision to undo.");
      await assertNoFinalizedFrom(e.probation_end, "Undoing this decision");
      if (rv.decision === "REVISION") {
        const revs = (await getDoc(`rev/${id}`)) || { list: [] };
        revs.list = revs.list.filter((r: any) => !(r.effective_from === rv.revision_effective && r.reason === "Post-probation revision"));
        await setDoc(`rev/${id}`, revs);
      }
      await delDoc(`prob/${id}`);
      await audit("probation_undo", "employee", id, { decision: rv.decision });
      return { ok: true };
    }
  }
  if (p === "/api/structure/preview") {
    const [settings, comps, statutory, cats] = await Promise.all([loadSettings(), loadComponents(), loadStatutory(), loadCategories()]);
    const cat = catRules(cats)[b.category || "EMPLOYEE"];
    const st = statOn(statutory, b.on_date || today());
    const s = E.computeStructure(Number(b.monthly_ctc) || 0, structureRules(settings, comps), st, { category: b.category || "EMPLOYEE",
      pf_applicable: b.pf_member !== false && !!cat?.statutory, pf_full: !!b.pf_on_full_wages, esi_possible: !!cat?.statutory });
    return { ...s, employee_pf: s.pf_applicable ? E.r0((s.pf_wages * st.pf_employee_rate) / 100) : 0 };
  }

  // ---- attendance
  if (p === "/api/attendance/template.csv") {
    await saveFile("attendance_template.csv", "emp_code,date,in_time,out_time,status\nE001,2026-11-02,09:28,18:35,\nE001,2026-11-03,,,LEAVE\n");
    return "";
  }
  if (p === "/api/attendance/import") return importCsv(opts.form!.get("file") as File);
  if (p === "/api/attendance" && method === "GET") {
    const mon = mkey(q.get("month") || "");
    const eid = q.get("employee_id");
    const docs = await list("att", [["month", "==", mon]]);
    const out: any[] = [];
    for (const d of docs) {
      if (eid && d.emp_id !== eid) continue;
      for (const [dd, r] of Object.entries<any>(d.days || {}))
        out.push({ employee_id: d.emp_id, day: `${mon}-${dd}`, in_time: r.i || null, out_time: r.o || null, status: r.s || null, source: r.src || "", note: r.n || "" });
    }
    return out.sort((a, c) => (a.day < c.day ? -1 : 1));
  }
  if (p === "/api/attendance" && method === "PUT") {
    requireWrite();
    await assertUnlocked(b.day, "Editing attendance");
    await getEmp(b.employee_id);
    let i: string | null, o: string | null;
    try { i = pTime(b.in_time || ""); o = pTime(b.out_time || ""); } catch (ex: any) { throw err(422, ex.message); }
    const st = (b.status || "").toUpperCase() || null;
    if (st && !STATUSES.includes(st)) throw err(422, "Invalid status.");
    const gid = `${mkey(b.day)}__${b.employee_id}`;
    const cur = (await getDoc(`att/${gid}`)) || { month: mkey(b.day), emp_id: b.employee_id, days: {} };
    const dd = b.day.slice(8);
    const old = cur.days[dd] || null;
    if (!(i || o || st)) delete cur.days[dd];
    else cur.days[dd] = { i, o, s: st, n: b.note || "", src: "MANUAL" };
    await setDoc(`att/${gid}`, cur);
    await audit("edit", "attendance", b.employee_id, { day: b.day, old, new: cur.days[dd] || null });
    return { ok: true };
  }

  // ---- leave & adjustments
  if (p === "/api/leave/balances") {
    const mon = (q.get("month") || "").slice(0, 7) + "-01";
    const [settings, cats, emps, adjs, fl] = await Promise.all([loadSettings(), loadCategories(), employees(), list("adj"), list("flines", [["fy", "==", E.fyStart(mon)]])]);
    const lr = leaveRules(settings), cr = catRules(cats), fs = E.fyStart(mon), me_ = E.monthEnd(mon);
    return emps.filter((e) => inService(e, mon, me_) && cr[e.category]?.leave).map((e) => {
      const [cd, days] = E.entitlement(e.doj, mon, lr);
      const adj = adjs.filter((a: any) => a.employee_id === e._id && a.kind === "LEAVE" && a.fy_start === fs).reduce((s: number, a: any) => s + Number(a.quantity), 0);
      const mine = fl.filter((l: any) => l.employee_id === e._id);
      const availed = mine.reduce((s: number, l: any) => s + Number(l.attendance.leave_availed), 0);
      const encashed = mine.reduce((s: number, l: any) => s + Number(l.leave_encashment || 0), 0);
      const credited = cd && cd <= me_ ? days : 0;
      return { employee_id: e._id, emp_code: e.emp_code, name: e.name, fy: E.fyLabel(mon), eligible_from: cd, entitlement: days, credited,
        adjustments: adj, availed, encashed_amount: encashed, balance: encashed > 0 ? 0 : credited + adj - availed };
    });
  }
  if (p === "/api/adjustments" && method === "GET") {
    return (await list("adj")).filter((a: any) => a.employee_id === q.get("employee_id")).map((a: any) => ({ id: a._id, ...a }));
  }
  if (p === "/api/adjustments" && method === "POST") {
    requireAdmin();
    if (!["LEAVE", "COMP"].includes(b.kind)) throw err(422, "Kind must be LEAVE (days) or COMP (minutes).");
    if (!/^\d{4}-04-01$/.test(b.fy_start || "")) throw err(422, "Financial year start must be 1 April.");
    if (isNaN(Number(b.quantity)) || b.quantity === "") throw err(422, "Enter a quantity.");
    if (!b.note || b.note.trim().length < 3) throw err(422, "Add a note (at least 3 characters).");
    await getEmp(b.employee_id);
    const id = newId();
    await setDoc(`adj/${id}`, { employee_id: b.employee_id, kind: b.kind, fy_start: b.fy_start, quantity: Number(b.quantity), note: b.note, created_by: me().id, created_at: nowIso() });
    await audit("create", "balance_adjustment", id, b);
    return { ok: true };
  }

  // ---- advances
  if (p === "/api/advances" && method === "GET") {
    const [advs, emps, fin] = await Promise.all([list("adv"), employees(), finals()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    return advs.sort((a: any, c: any) => (a.given_on < c.given_on ? 1 : -1)).map((a: any) => {
      const recs = Object.entries(fin).filter(([, f]) => f.recoveries?.[a._id]).map(([mo, f]) => ({ month: mo + "-01", amount: Number(f.recoveries[a._id]) }))
        .sort((x, y) => (x.month < y.month ? -1 : 1));
      const rec = recs.reduce((s, r) => s + r.amount, 0);
      return { id: a._id, employee_id: a.employee_id, emp_code: byId[a.employee_id]?.emp_code || "?", name: byId[a.employee_id]?.name || "(deleted)",
        given_on: a.given_on, amount: Number(a.amount), installment: Number(a.installment), recovery_start: a.recovery_start, note: a.note || "",
        balance: Number(a.amount) - rec, recoveries: recs };
    });
  }
  if (p === "/api/advances" && method === "POST") {
    requireWrite();
    await getEmp(b.employee_id);
    const amount = Number(b.amount), inst = Number(b.installment);
    let rs = b.recovery_start ? E.monthStart(b.recovery_start) : "";
    if (!(amount > 0) || !(inst > 0)) throw err(422, "Amount and instalment must be greater than zero.");
    if (inst > amount) throw err(422, "Instalment cannot exceed the advance amount.");
    if (!b.given_on || !rs) throw err(422, "Enter the date given and the first recovery month.");
    if (rs < E.monthStart(b.given_on)) throw err(422, "Recovery cannot start before the advance is given.");
    await assertNoFinalizedFrom(rs, "Recovery would start in a finalised month");
    const id = newId();
    await setDoc(`adv/${id}`, { employee_id: b.employee_id, given_on: b.given_on, amount, installment: inst, recovery_start: rs, note: b.note || "", created_by: me().id, created_at: nowIso() });
    await audit("create", "advance", id, { employee_id: b.employee_id, amount, installment: inst, recovery_start: rs });
    return { ok: true };
  }
  if ((m = R(/^\/advances\/([^/]+)$/)) && method === "DELETE") {
    requireAdmin();
    const fin = await finals();
    if (Object.values(fin).some((f: any) => f.recoveries?.[m![1]])) throw err(409, "Recoveries have already been made against this advance; it cannot be deleted.");
    await delDoc(`adv/${m[1]}`);
    await audit("delete", "advance", m[1]);
    return { ok: true };
  }

  // ---- payroll
  if (p === "/api/payroll/runs" && method === "GET") {
    const [runs, fin] = await Promise.all([runsAll(), finals()]);
    return Object.keys(runs).sort().reverse().map((k) => ({ id: k, month: k + "-01", status: fin[k] ? "FINALIZED" : "DRAFT",
      net_total: fin[k]?.net_total ?? null, finalized_at: fin[k]?.finalized_at || null }));
  }
  if (p === "/api/payroll/runs" && method === "POST") return startRun(String(b.month).slice(0, 7) + "-01");
  if ((m = R(/^\/payroll\/runs\/([^/]+)$/))) return runDetail(m[1]);
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/inputs\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const [, mon, eid] = m;
    if (await getDoc(`final/${mon}`)) throw err(409, "This month is finalised. An Admin must reopen it to change inputs.");
    const run = await getDoc(`runs/${mon}`);
    if (!run) throw err(404, "Payroll run not found.");
    const v: any = {};
    for (const k of ["incentive", "conveyance_actual", "arrears", "advance_override"]) {
      const x = b[k];
      if (x !== null && x !== undefined && x !== "") { if (isNaN(Number(x)) || Number(x) < 0) throw err(422, `${k.replace(/_/g, " ")} cannot be negative.`); v[k] = Number(x); }
      else v[k] = null;
    }
    for (const k of ["arrears_pf", "arrears_esi", "arrears_pt"]) v[k] = b[k] === undefined ? null : b[k];
    v.remarks = b.remarks || "";
    const old = run.inputs?.[eid] || null;
    await updateDoc(`runs/${mon}`, { inputs: { [eid]: v } });
    await audit("edit_input", "payroll_run", mon, { employee_id: eid, old, new: v });
    return runDetail(mon);
  }
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/fill-zero$/))) {
    requireWrite();
    const mon = m[1];
    if (await getDoc(`final/${mon}`)) throw err(409, "This month is finalised.");
    const run = await getDoc(`runs/${mon}`);
    const ctx = await monthContext(mon + "-01");
    const patch: any = {};
    let n = 0;
    for (const e of ctx.emps.filter((x) => inService(x, ctx.ms, ctx.me))) {
      const cur = { ...(run.inputs?.[e._id] || {}) };
      let ch = false;
      for (const k of ["incentive", "conveyance_actual", "arrears"]) if (cur[k] === null || cur[k] === undefined) { cur[k] = 0; n++; ch = true; }
      if (ch) patch[e._id] = cur;
    }
    if (n) await updateDoc(`runs/${mon}`, { inputs: patch });
    await audit("fill_zero", "payroll_run", mon, { cells: n });
    return runDetail(mon);
  }
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/compute$/))) return runDetail(m[1]);
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/finalize$/))) return finalizeRun(m[1]);
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/reopen$/))) return reopenRun(m[1], b.reason);
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/(register\.xlsx|register\.pdf|payslips\.pdf|bank\.xlsx)$/))) {
    const [, mon, kind] = m;
    const det = await runDetail(mon);
    const settings = await loadSettings();
    const cats = catRules(await loadCategories());
    const eid = q.get("employee_id");
    let rows = det.rows;
    if (eid) rows = rows.filter((r: any) => r.employee_id === eid);
    const emps = Object.fromEntries((await employees()).map((e) => [e._id, e]));
    const draft = det.run.status !== "FINALIZED";
    const tag = draft ? "_DRAFT" : "";
    if (kind === "bank.xlsx") {
      requireAdmin();
      if (draft) throw err(409, "The bank transfer file is available only after the month is finalised.");
      await saveFile(`Bank_Transfer_${mon}.xlsx`, await X.excelBank(mon, rows, emps));
    } else if (kind === "register.xlsx") await saveFile(`Payroll_Register_${mon}${tag}.xlsx`, await X.excelRegister(mon, rows, settings.company, draft));
    else if (kind === "register.pdf") await saveFile(`Payroll_Register_${mon}${tag}.pdf`, await X.pdfRegister(mon, rows, settings.company, draft));
    else {
      const suffix = eid && rows[0] ? `_${rows[0].emp_code}` : "";
      await saveFile(`Payslips_${mon}${suffix}${tag}.pdf`, await X.pdfPayslips(mon, rows, settings.company, draft, cats, emps));
    }
    await audit("export", "payroll_run", mon, { kind, employee_id: eid });
    return "";
  }

  if (p === "/api/reports/form149.xlsx") {
    requireAdmin();
    const fy = q.get("fy") || E.fyStart(today());
    const fl = (await list("flines", [["fy", "==", fy]])).filter((l: any) => Number(l.tds_not_deducted) > 0);
    if (!fl.length) throw err(404, `No finalised payment in FY ${E.fyLabel(fy)} was left without TDS.`);
    const settings = await loadSettings();
    await saveFile(`Form149_Working_FY${E.fyLabel(fy)}.xlsx`, await X.excelForm149(E.fyLabel(fy), fl, settings.company));
    await audit("export", "report", fy, { kind: "form149.xlsx" });
    return "";
  }

  // ---- settings
  if (p === "/api/settings" && method === "GET") {
    const [settings, statutory, comps, cats, hol, lf] = await Promise.all([loadSettings(), loadStatutory(), loadComponents(), loadCategories(), loadHolidays(), latestFinalizedEnd()]);
    return { settings, statutory, components: comps, categories: cats,
      holidays: Object.entries(hol).sort().map(([day, name]) => ({ day, name })), locked_until: lf || "1900-01-01" };
  }
  if ((m = R(/^\/settings\/statutory(?:\/([^/]+))?$/))) {
    requireAdmin();
    const configs = await loadStatutory();
    const body = { ...b, effective_from: b.effective_from };
    for (const k of ["pf_employee_rate", "pf_employer_rate", "pf_wage_ceiling", "esi_employee_rate", "esi_employer_rate", "esi_wage_ceiling", "basic_da_cap", "code_wages_min_pct"]) {
      if (body[k] === "" || isNaN(Number(body[k]))) throw err(422, `Enter a number for ${k.replace(/_/g, " ")}.`);
      body[k] = Number(body[k]);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.effective_from || "")) throw err(422, "Enter the effective date.");
    const slabs = body.pt_slabs || [];
    if (!slabs.length || slabs[slabs.length - 1].upto !== null) throw err(422, "PT slabs must end with an open-ended slab (upto = blank).");
    let prev = -1;
    for (const s of slabs.slice(0, -1)) { if (s.upto === null || Number(s.upto) <= prev || isNaN(Number(s.amount))) throw err(422, "PT slab limits must increase."); prev = Number(s.upto); }
    if (!String(body.source_note || "").trim()) throw err(422, "Record the source (notification / circular) for these rates.");
    const lf = await latestFinalizedEnd();
    const clean = { id: m[1] || newId(), effective_from: body.effective_from, pf_employee_rate: body.pf_employee_rate, pf_employer_rate: body.pf_employer_rate,
      pf_wage_ceiling: body.pf_wage_ceiling, esi_employee_rate: body.esi_employee_rate, esi_employer_rate: body.esi_employer_rate,
      esi_wage_ceiling: body.esi_wage_ceiling, basic_da_cap: body.basic_da_cap, code_wages_min_pct: body.code_wages_min_pct,
      pt_slabs: slabs.map((s: any) => ({ upto: s.upto === null ? null : Number(s.upto), amount: Number(s.amount) })), source_note: body.source_note };
    let next: any[];
    if (m[1]) {
      const old = configs.find((c) => c.id === m![1]);
      if (!old) throw err(404, "Not found.");
      if (lf && (old.effective_from <= lf || clean.effective_from <= lf)) throw err(409, `This configuration was used in payroll finalised up to ${fmtD(lf)}. Add a new dated configuration instead of editing it.`);
      if (configs.some((c) => c.id !== m![1] && c.effective_from === clean.effective_from)) throw err(409, "A configuration with that effective date already exists.");
      next = configs.map((c) => (c.id === m![1] ? clean : c));
    } else {
      if (lf && clean.effective_from <= lf) throw err(409, `Payroll is finalised up to ${fmtD(lf)}; new rates must take effect after that.`);
      if (configs.some((c) => c.effective_from === clean.effective_from)) throw err(409, "A configuration with that effective date already exists.");
      next = [...configs, clean];
    }
    await setDoc("cfg/statutory", { configs: next });
    await audit(m[1] ? "update" : "create", "statutory_config", clean.id, clean);
    return clean;
  }
  if ((m = R(/^\/settings\/components\/([^/]+)$/))) {
    requireAdmin();
    const comps = await loadComponents();
    const c = comps.find((x: any) => x.code === m![1]);
    if (!c) throw err(404, "Not found.");
    const old = { pf: c.pf, esi: c.esi, pt: c.pt };
    Object.assign(c, { pf: !!b.pf, esi: !!b.esi, pt: !!b.pt });
    await setDoc("cfg/components", { list: comps });
    await audit("update", "component_rule", m[1], { old, new: { pf: c.pf, esi: c.esi, pt: c.pt } });
    return { ok: true };
  }
  if ((m = R(/^\/settings\/categories\/([^/]+)$/))) {
    requireAdmin();
    const cats = await loadCategories();
    const c = cats.find((x: any) => x.category === m![1]);
    if (!c) throw err(404, "Not found.");
    for (const k of ["statutory", "tds", "leave", "attendance"]) c[k] = !!b[k];
    c.payslip_title = String(b.payslip_title || c.payslip_title);
    c.tds_section_label = String(b.tds_section_label ?? c.tds_section_label);
    await setDoc("cfg/categories", { list: cats });
    await audit("update", "category_rule", m[1], b);
    return { ok: true };
  }
  if (p === "/api/settings/holidays" && method === "POST") {
    requireAdmin();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.day || "") || !String(b.name || "").trim()) throw err(422, "Enter a date and a name.");
    await assertUnlocked(b.day, "Adding this holiday");
    const h = await loadHolidays();
    if (h[b.day]) throw err(409, "A holiday already exists on that date.");
    h[b.day] = String(b.name).trim();
    await setDoc("cfg/holidays", { days: h });
    await audit("create", "holiday", b.day, { name: b.name });
    return { ok: true };
  }
  if ((m = R(/^\/settings\/holidays\/([^/]+)$/)) && method === "DELETE") {
    requireAdmin();
    await assertUnlocked(m[1], "Removing this holiday");
    const h = await loadHolidays();
    delete h[m[1]];
    await setDoc("cfg/holidays", { days: h });
    await audit("delete", "holiday", m[1]);
    return { ok: true };
  }
  if ((m = R(/^\/settings\/([a-z_]+)$/)) && method === "PUT") {
    requireAdmin();
    const key = m[1];
    if (!(key in DEFAULT_SETTINGS)) throw err(404, "Unknown setting.");
    validateSetting(key, b);
    const cur = (await getDoc("cfg/settings")) || {};
    const old = cur[key] ?? null;
    cur[key] = Array.isArray(b) ? b : { ...(cur[key] || {}), ...b };
    await setDoc("cfg/settings", cur);
    await audit("update", "setting", key, { old, new: b });
    return loadSettings();
  }

  // ---- audit
  if (p === "/api/audit") {
    requireAdmin();
    const rows = (await list("audit")).sort((a: any, c: any) => (a.ts < c.ts ? 1 : -1)).slice(0, 500);
    return rows.map((a: any) => ({ ts: a.ts, user: a.user, action: a.action, entity: a.entity, entity_id: a.entity_id, detail: a.detail }));
  }
  throw err(404, `Unknown request ${method} ${p}`);
}

function validateSetting(key: string, v: any) {
  const bad = (m: string) => { throw err(422, `Invalid value: ${m}`); };
  if (key === "structure") {
    for (const f of ["basic_pct", "da_pct_of_basic", "hra_pct_of_basic", "conveyance_fixed", "other_allowance_fixed"])
      if (f in v && (isNaN(Number(v[f])) || Number(v[f]) < 0)) bad(`${f.replace(/_/g, " ")} must be a number, not negative`);
    if ("basic_pct" in v && !(Number(v.basic_pct) > 0 && Number(v.basic_pct) <= 100)) bad("Basic % must be between 0 and 100");
    for (const f of ["basic_pct", "da_pct_of_basic", "hra_pct_of_basic", "conveyance_fixed", "other_allowance_fixed"]) if (f in v) v[f] = Number(v[f]);
  }
  if (key === "attendance") {
    for (const f of ["work_start", "work_end", "comp_after"]) if (f in v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v[f])) bad(`${f.replace(/_/g, " ")} must be HH:MM`);
    for (const f of ["grace_minutes", "monthly_late_allowance", "minutes_per_day"]) if (f in v) { if (isNaN(Number(v[f])) || Number(v[f]) < 0) bad(f); v[f] = Number(v[f]); }
    if (Number(v.minutes_per_day) === 0) bad("minutes per day cannot be 0");
  }
  if (key === "leave") for (const f of ["annual_days", "eligibility_months", "encash_divisor", "encash_month"]) if (f in v) { if (isNaN(Number(v[f])) || Number(v[f]) < 0) bad(f); v[f] = Number(v[f]); }
  if (key === "payroll" && "probation_months" in v) { if (isNaN(Number(v.probation_months)) || Number(v.probation_months) < 0) bad("probation months"); v.probation_months = Number(v.probation_months); }
}
