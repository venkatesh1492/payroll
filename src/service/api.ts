/**
 * In-browser implementation of the payroll API, backed by the app's database.
 * Mirrors the FastAPI backend route for route, so the UI is unchanged.
 * Safeguards: months run in order; finalising recomputes and refuses if anything is red;
 * finalised months are locked; only the latest month can be reopened (with a reason); every change is audited.
 */
import { ApiError } from "../errors";
import * as E from "../engine/engine";
import { delDoc, getDoc, isAdmin, isServer, list, me, newId, profiles, requireAdmin, requireWrite, saveFile, setDoc, updateDoc } from "../store";
import { DEFAULT_CATEGORIES, DEFAULT_COMPONENTS, DEFAULT_SETTINGS, DEFAULT_STATUTORY } from "./defaults";
import * as V from "./validators";
import * as X from "./exports";
import * as T from "../engine/tax";
import * as C from "./compliance";
import * as L from "./letters";
import * as S from "../shared/rules";
import { srv } from "../serverdb";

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
/** Stored lists win, but categories/components added in later versions are filled in from the defaults. */
const withDefaults = (stored: any[] | undefined, defs: any[], key: string) =>
  !stored ? defs : [...stored, ...defs.filter((d) => !stored.some((x) => x[key] === d[key]))];
async function loadComponents() { return withDefaults((await getDoc("cfg/components"))?.list, DEFAULT_COMPONENTS, "code"); }
async function loadCategories() { return withDefaults((await getDoc("cfg/categories"))?.list, DEFAULT_CATEGORIES, "category"); }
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
  if ((e.category === "PROFESSIONAL" || e.category === "PARTNER") && (e.tds_rate === null || e.tds_rate === undefined)) m.push("TDS rate");
  return m;
}
function empOut(e: Emp, revs: any[] | undefined, prob: any, full = false) {
  const t = today();
  const o: any = { id: e._id || e.id, emp_code: e.emp_code, name: e.name, category: e.category, doj: e.doj, dol: e.dol || null,
    department: e.department || "", designation: e.designation || "", status: statusOf(e, prob),
    current_ctc: ctcOn(e, revs, t >= e.doj ? t : e.doj), probation_end: e.probation_end || null,
    probation_due: statusOf(e, prob) === "REVIEW DUE", onboarding_done: (e.onboarding || []).filter((x: any) => x.done).length,
    onboarding_total: (e.onboarding || []).length, missing: missingFields(e), attendo_id: e.attendo_id || "" };
  if (full) Object.assign(o, {
    email: e.email || "", phone: e.phone || "", bank_name: e.bank_name || "", ifsc: e.ifsc || "", pan: e.pan || "",
    bank_account_masked: e.bank_account ? "XXXX" + e.bank_account.slice(-4) : "", aadhaar_masked: e.aadhaar_last4 ? "XXXX XXXX " + e.aadhaar_last4 : "",
    pf_member: e.pf_member ?? null, pf_on_full_wages: !!e.pf_on_full_wages, uan: e.uan || "", esi_ip: e.esi_ip || "",
    tds_rate: e.tds_rate ?? null, tds_mode: e.tds_mode ?? (e.tds_rate ? "DEDUCT" : null), tax_regime: e.tax_regime || "NEW",
    tax_decl: e.tax_decl || {}, ytd_opening: e.ytd_opening || null, eps_member: e.eps_member !== false, shift_id: e.shift_id || null, address: e.address || "", attendo_id: e.attendo_id || "", article_course: e.article_course || "", article_start: e.article_start || null,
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
  if (!["EMPLOYEE", "PROFESSIONAL", "PARTNER", "ARTICLE"].includes(b.category)) f.category = "Choose a category.";
  // Format checks only warn: the record is saved as typed and the warning is shown.
  const w: string[] = [];
  if (b.category === "PARTNER" && b.tds_rate !== null && b.tds_rate !== undefined && b.tds_rate !== "" && ![10, 20].includes(Number(b.tds_rate)))
    w.push(`Partner TDS at ${b.tds_rate}%: the usual rate is 10% (20% without PAN). Fine if a lower-deduction certificate applies.`);
  for (const [k, fn] of [["pan", V.checkPan], ["ifsc", V.checkIfsc], ["uan", V.checkUan], ["esi_ip", V.checkEsi]] as const) {
    const m = fn(String(b[k] || "")); if (m) w.push(m);
  }
  if (b.bank_account) { const m = V.checkAccount(b.bank_account); if (m) w.push(m); }
  if (b.aadhaar) {
    const m = V.checkAadhaar(b.aadhaar); if (m) w.push(m);
    if (!isAdminUser) f.aadhaar = "Only an Admin can record Aadhaar numbers.";
  }
  if (b.dol && b.dol < b.doj) f.dol = "Leaving date cannot be before joining date.";
  if (b.tds_rate !== null && b.tds_rate !== undefined && b.tds_rate !== "") {
    const r = Number(b.tds_rate);
    if (isNaN(r) || r < 0 || r > 100) f.tds_rate = "Enter a TDS rate between 0 and 100.";
    else if (![0, 2, 10, 20].includes(r)) w.push(`TDS at ${r}%: check this matches a lower-deduction certificate or the applicable section.`);
  }
  if (b.tds_mode && !["DEDUCT", "FORM149"].includes(b.tds_mode)) f.tds_mode = "Choose whether TDS is deducted.";
  if ((b.category === "PROFESSIONAL" || b.category === "PARTNER") && b.tds_mode === "FORM149") {
    if (Number(b.tds_rate) === 20) w.push("Form 149 needs the payee's PAN and return; it isn't normally available at the no-PAN rate.");
    else if (!b.pan) w.push("Form 149 cannot be filed without the payee's PAN.");
  }
  if (Object.keys(f).length) throw fieldsErr(f);
  b.__warnings = w;
}
const EMP_FIELDS = ["emp_code", "name", "category", "doj", "dol", "department", "designation", "email", "phone", "bank_name", "ifsc", "pan",
  "pf_member", "pf_on_full_wages", "uan", "esi_ip", "tds_rate", "tds_mode", "article_course", "article_start", "tax_regime", "eps_member", "shift_id", "address", "attendo_id"];
function applyEmp(e: any, b: any) {
  for (const f of EMP_FIELDS) e[f] = b[f] === undefined ? null : b[f];
  if (e.dol === "") e.dol = null;
  if (e.article_start === "") e.article_start = null;
  if (e.category !== "EMPLOYEE") { e.pf_member = null; e.pf_on_full_wages = false; }
  if (e.category !== "PROFESSIONAL" && e.category !== "PARTNER") e.tds_rate = null;
  e.tax_regime = e.tax_regime === "OLD" ? "OLD" : "NEW";
  e.eps_member = e.eps_member !== false;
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
  const [att, flFy, flPrev, claims, ots] = await Promise.all([
    list("att", [["month", "==", mkey(ms)]]), list("flines", [["fy", "==", fy]]), list("flines", [["month", "==", mkey(prev)]]),
    list("exp", [["pay_month", "==", mkey(ms)]]), list("ot", [["month", "==", mkey(ms)]])]);
  return { claims: claims.filter((c: any) => c.status === "APPROVED"), ots: ots.filter((o: any) => o.status === "APPROVED"), settings, statutory, comps, cats: catRules(cats), catList: cats, holidays, emps, revs, probs, advs, fin, adjs, att, flFy, flPrev,
    structure: structureRules(settings, comps), attendance: attendanceRules(settings), leave: leaveRules(settings),
    vflags: variableFlags(comps), segments: statSegments(statutory, ms), ms, me: me_ };
}
type Ctx = Awaited<ReturnType<typeof monthContext>>;

function inService(e: Emp, ms: string, me_: string) { return e.doj <= me_ && (!e.dol || e.dol >= ms); }

/** Recoveries from finalised months, per loan. For a loan entered with an opening outstanding as on a date, only later months count. */
function advanceBalances(ctx: { advs: any[]; fin: Record<string, any> }, excludeMonth?: string) {
  const rec: Record<string, number> = {};
  const startOf: Record<string, string> = Object.fromEntries(ctx.advs.filter((a: any) => a.opening_as_of).map((a: any) => [a._id, mkey(a.opening_as_of)]));
  for (const [m, f] of Object.entries(ctx.fin)) {
    if (m === excludeMonth) continue;
    for (const [aid, amt] of Object.entries(f.recoveries || {})) {
      if (startOf[aid] && m < startOf[aid]) continue;
      rec[aid] = (rec[aid] || 0) + Number(amt);
    }
  }
  return rec;
}
/** The amount recovery works down from: the outstanding entered for an older loan, else the amount given. */
function loanBase(a: any) { return a.opening_outstanding !== null && a.opening_outstanding !== undefined && a.opening_outstanding !== "" ? Number(a.opening_outstanding) : Number(a.amount); }

/**
 * Month-by-month schedule of a loan: actual recoveries for finalised months, the instalment (or this month's override) after that.
 * Perquisite (Income-tax Rules 2026, rule 15(5) Table IV): interest at the SBI rate for the purpose, as on 1 April of the tax year,
 * less interest charged, on the maximum outstanding of each month; nothing if the employee's loans in aggregate do not exceed Rs 2,00,000
 * or the loan is for treatment of a specified disease.
 */
function loanSchedule(a: any, fin: Record<string, any>, opts: { override?: number | null; overrideMonth?: string; perq?: { rate: number | null; threshold: number }; aggregate?: number } = {}) {
  const base = loanBase(a);
  const startM = mkey(a.opening_as_of || a.given_on);
  const recM = mkey(a.recovery_start);
  const rows: any[] = [];
  let bal = base, m = startM, guard = 0;
  const lastFin = Object.keys(fin).sort().pop() || "";
  const applies = opts.perq && opts.perq.rate !== null && a.purpose !== "MEDICAL" && (opts.aggregate ?? base) > opts.perq.threshold;
  const diff = applies ? Math.max(0, Number(opts.perq!.rate) - Number(a.interest_rate || 0)) : 0;
  while (bal > 0.5 && guard++ < 360) {
    const opening = bal;
    let rec = 0, status = "";
    if (fin[m]) { rec = Number(fin[m].recoveries?.[a._id] || 0); status = fin[m].imported ? "Imported" : "Recovered"; }
    else if (m < recM) { status = "Before recovery starts"; }
    else if (opts.overrideMonth === m && opts.override !== null && opts.override !== undefined) { rec = Math.min(bal, Number(opts.override)); status = "This month (changed)"; }
    else { rec = Math.min(bal, Number(a.installment)); status = Number(a.installment) > 0 ? "Scheduled" : "Paused"; }
    bal = Math.max(0, opening - rec);
    const perq = applies ? r0((opening * diff) / 1200) : 0;
    rows.push({ month: m, opening, recovery: r0(rec), closing: r0(bal), status, perquisite: perq });
    if (!fin[m] && Number(a.installment) <= 0 && m > (lastFin || m) && rows.length > 24) break;
    m = mkey(E.addMonths(m + "-01", 1));
    if (m <= lastFin) continue;
  }
  return { base, rows, perquisite_applies: !!applies, rate_gap: diff };
}

/** Attendance rules for the employee's shift (Settings > Shifts); the default hours otherwise. */
function shiftRules(ctx: Ctx, e: Emp): E.AttendanceRules {
  const sh = (ctx.settings.shifts || []).find((x: any) => x.id === e.shift_id);
  if (!sh) return ctx.attendance;
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const gap = m(ctx.attendance.comp_after) - m(ctx.attendance.work_end);
  const ca = Math.min(m(sh.end) + gap, 23 * 60 + 59);
  return { ...ctx.attendance, work_start: sh.start, work_end: sh.end, comp_after: `${String(Math.floor(ca / 60)).padStart(2, "0")}:${String(ca % 60).padStart(2, "0")}`,
    minutes_per_day: Math.max(60, m(sh.end) - m(sh.start)) };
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
    has_pan: !!e.pan || e.category === "ARTICLE" || ((e.category === "PROFESSIONAL" || e.category === "PARTNER") && Number(e.tds_rate) === 20),
    has_bank: !!(e.bank_account && e.ifsc), esi_wage_reference: esiRef,
  };
  const a = ctx.att.find((x: any) => x.emp_id === id);
  const myOt = ctx.ots.filter((o: any) => o.employee_id === id);
  const otByDay: Record<string, number> = {};
  for (const o of myOt) otByDay[o.day] = (otByDay[o.day] || 0) + Number(o.minutes);
  const days: E.DayRecord[] = a ? Object.entries(a.days || {}).map(([dd, r]: any) => ({ day: `${mkey(ctx.ms)}-${dd}`, in_time: r.i || null, out_time: r.o || null, status: r.s || null,
    ot_minutes: otByDay[`${mkey(ctx.ms)}-${dd}`] || 0 })) : [];
  const v = inputs?.[id] || {};
  let overtime = 0;
  const otMin = myOt.reduce((t: number, o: any) => t + Number(o.minutes), 0);
  if (otMin > 0 && ctc) {
    const OT = ctx.settings.overtime;
    const wages = E.computeStructure(ctc, ctx.structure, statOn(ctx.statutory, ctx.me), { category: e.category, pf_applicable: !!e.pf_member, pf_full: !!e.pf_on_full_wages, esi_possible: !!cat.statutory }).code_wages;
    overtime = r0((wages / num(OT.days_divisor, 26) / num(OT.hours_per_day, 8)) * num(OT.multiplier, 2) * (otMin / 60));
  }
  const reimbursement = ctx.claims.filter((c: any) => c.employee_id === id).reduce((t: number, c: any) => t + Number(c.approved_amount ?? c.amount), 0);
  const variables: E.VariableInput = { incentive: v.incentive ?? null, conveyance_actual: v.conveyance_actual ?? null, arrears: v.arrears ?? null,
    arrears_pf: v.arrears_pf ?? null, arrears_esi: v.arrears_esi ?? null, arrears_pt: v.arrears_pt ?? null, advance_override: v.advance_override ?? null,
    arrears_pf_base: v.arrears_pf_base ?? null, overtime, reimbursement };
  const rec = advanceBalances(ctx, mkey(ctx.ms));
  const advances = ctx.advs.filter((x: any) => x.employee_id === id && x.recovery_start <= ctx.ms)
    .sort((p: any, q: any) => (p.given_on + p._id < q.given_on + q._id ? -1 : 1))
    .map((x: any) => ({ advance_id: x._id, balance: loanBase(x) - (rec[x._id] || 0), installment: Number(x.installment) }))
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
    attendance_rules: shiftRules(ctx, e), leave_rules: ctx.leave, holidays: new Set(Object.keys(ctx.holidays)), days, variables, advances,
    leave, comp_opening_minutes: comp, pt, differential, variable_flags: ctx.vflags };
}

// ------------------------------------------------------------------ tax (salary TDS and threshold TDS)
const TAXABLE_EXCLUDE = ["CONVEYANCE_ACTUAL"]; // reimbursement at actuals, not salary
function ytdOpening(e: Emp, fy: string) { const o = e.ytd_opening; return o && o.fy === fy ? o : { gross: 0, tds: 0, pt: 0, basic_da: 0, hra: 0 }; }
function fyMonthsLeft(e: Emp, ms: string) {
  const end = e.dol && e.dol < E.fyEnd(ms) ? e.dol : E.fyEnd(ms);
  return Math.max(1, E.monthsInclusive(ms, end));
}
/** Salary for the tax year: finalised months + this month + the rest of the year at the current structure. */
function salaryYear(ctx: Ctx, e: Emp, line: any) {
  const fy = E.fyStart(ctx.ms), op = ytdOpening(e, fy);
  const before = ctx.flFy.filter((l: any) => l.employee_id === e._id && l.month < mkey(ctx.ms));
  const sumB = (f: (l: any) => number) => before.reduce((a: number, l: any) => a + f(l), 0);
  const taxableGross = (l: any) => Number(l.gross_pay) - Number(l.conveyance_actual || 0);
  const bda = (x: any) => Number(x?.BASIC || 0) + Number(x?.DA || 0);
  const left = fyMonthsLeft(e, ctx.ms) - 1; // months after this one
  const cfg = ctx.segments[ctx.segments.length - 1][2];
  const ptMonthly = cfg ? E.ptForHalfYear(line.full_gross * 6, cfg.pt_slabs) / 6 : 0;
  return {
    y: {
      gross: Number(op.gross || 0) + sumB(taxableGross) + taxableGross(line) + left * line.full_gross,
      basic_da: Number(op.basic_da || 0) + sumB((l) => bda(l.earned)) + bda(line.earned) + left * bda(line.structure),
      hra: Number(op.hra || 0) + sumB((l) => Number(l.earned?.HRA || 0)) + Number(line.earned.HRA || 0) + left * Number(line.structure.HRA || 0),
      pt: Number(op.pt || 0) + sumB((l) => Number(l.pt)) + line.pt + r0(left * ptMonthly),
      months_in_year: 12,
    } as T.SalaryYear,
    tdsBefore: Number(op.tds || 0) + sumB((l) => Number(l.tds)),
    monthsLeft: left + 1,
    hasOpening: !!e.ytd_opening && e.ytd_opening.fy === fy,
  };
}
const r0 = E.r0;
function setTds(line: any, tds: number) {
  const diff = tds - line.tds;
  line.tds = tds; line.total_deductions += diff; line.net_pay -= diff;
  if (line.net_pay < 0) (line.errors.net_pay ||= []).push("Net pay is negative after TDS - check inputs or reduce the advance recovery.");
}
function applyTaxes(ctx: Ctx, e: Emp, line: any) {
  const tax = ctx.settings.tax, fy = E.fyStart(ctx.ms);
  const goLive = ctx.flFy.some((l: any) => l.employee_id === e._id && l.month < mkey(ctx.ms)) || ctx.ms === fy || e.doj >= fy && e.doj >= ctx.ms;
  if (e.category === "EMPLOYEE" && tax.salary_tds) {
    const sy = salaryYear(ctx, e, line);
    const lp = tax.loan_perquisite || {};
    if (lp.sbi_rate !== null && lp.sbi_rate !== undefined && lp.sbi_rate !== "") {
      const mine = ctx.advs.filter((x: any) => x.employee_id === e._id);
      if (mine.length) {
        const rec = advanceBalances(ctx);
        const agg = mine.reduce((t: number, x: any) => t + Math.max(0, loanBase(x) - (rec[x._id] || 0)), 0);
        const fyS = mkey(fy), fyE = mkey(E.fyEnd(fy));
        let perq = 0;
        for (const x of mine) perq += loanSchedule(x, ctx.fin, { perq: { rate: Number(lp.sbi_rate), threshold: Number(lp.threshold ?? 200000) }, aggregate: Math.max(agg, loanBase(x)) })
          .rows.filter((r: any) => r.month >= fyS && r.month <= fyE).reduce((t: number, r: any) => t + r.perquisite, 0);
        if (perq > 0) { (sy.y as any).perquisites = perq; line.loan_perquisite = perq; }
      }
    }
    const decl = { ...(e.tax_decl || {}), metro: e.tax_decl?.metro !== false };
    const regime = e.tax_regime === "OLD" ? "OLD" : "NEW";
    const res = T.computeTax(regime, sy.y, decl, tax);
    const other = T.computeTax(regime === "NEW" ? "OLD" : "NEW", sy.y, decl, tax);
    const due = T.monthlyTds(res.total_tax, sy.tdsBefore + Number(decl.prev_employer_tds || 0), sy.monthsLeft);
    setTds(line, due);
    line.salary_tax = { regime, projected_gross: sy.y.gross, taxable: res.taxable, annual_tax: res.total_tax, tds_before: sy.tdsBefore,
      months_left: sy.monthsLeft, other_regime_tax: other.total_tax };
    if (!goLive && !sy.hasOpening && sy.y.gross > tax.new.rebate_limit) line.warnings.push("Salary paid earlier this tax year (before the app) is not recorded: TDS may be understated. Add opening figures on the Salary TDS page.");
    if (other.total_tax < res.total_tax) line.warnings.push(`The ${regime === "NEW" ? "old" : "new"} regime would cost Rs ${(res.total_tax - other.total_tax).toLocaleString("en-IN")} less tax this year on current declarations.`);
  }
  if ((e.category === "PROFESSIONAL" || e.category === "PARTNER") && e.tds_rate) {
    const threshold = Number(tax.thresholds?.[e.category] ?? 0);
    const op = ytdOpening(e, fy);
    const before = ctx.flFy.filter((l: any) => l.employee_id === e._id && l.month < mkey(ctx.ms));
    const paidBefore = Number(op.gross || 0) + before.reduce((a: number, l: any) => a + Number(l.gross_pay), 0);
    const tdsBefore = Number(op.tds || 0) + before.reduce((a: number, l: any) => a + Number(l.tds) + Number(l.tds_not_deducted || 0), 0);
    const amt = T.thresholdTds(Number(e.tds_rate), threshold, paidBefore, tdsBefore, line.gross_pay);
    if (e.tds_mode === "FORM149") { line.tds_not_deducted = amt; setTds(line, 0); }
    else { line.tds_not_deducted = 0; setTds(line, amt); }
    line.tds_info = { section: e.category === "PARTNER" ? "393(3)" : "393(1)", rate: Number(e.tds_rate), threshold, paid_before: paidBefore };
    if (!goLive && !(e.ytd_opening && e.ytd_opening.fy === fy)) line.warnings.push("Amounts paid earlier this tax year (before the app) are not recorded: the TDS threshold check may be wrong. Add opening figures on the person's page.");
  }
}

function computeAll(ctx: Ctx, run: any) {
  const blockOnb = !!ctx.settings.payroll.block_on_incomplete_onboarding;
  return ctx.emps.filter((e) => inService(e, ctx.ms, ctx.me)).map((e) => {
    const line = E.computeMonth(buildInput(ctx, e, run.inputs || {}));
    applyTaxes(ctx, e, line);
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
  const fz = await getDoc(`final/${m}`);
  if (!fz) throw err(409, "Only a finalised month can be reopened.");
  if (fz.imported) throw err(409, "This month was imported from earlier records. Correct it by importing the file again (Payroll → Import history), or remove the import.");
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

// ------------------------------------------------------------------ helpers for exits and arrears
/** The month being worked on: the open (draft) run, else the month after the last finalised one, else this month. */
async function currentWorkMonth() {
  const [runs, fin] = await Promise.all([runsAll(), finals()]);
  const open = Object.keys(runs).filter((x) => !fin[x]).sort();
  if (open.length) return open[0];
  const f = Object.keys(fin).sort();
  return f.length ? mkey(E.addMonths(f[f.length - 1] + "-01", 1)) : mkey(today());
}
function serviceLength(from: string, to: string) {
  const A = E.parse(from), B = E.parse(E.addDays(to, 1));
  let y = B.y - A.y, mo = B.m - A.m, d = B.d - A.d;
  if (d < 0) { mo -= 1; d += E.daysInMonth(E.iso(B.y, B.m === 1 ? 12 : B.m - 1, 1)); }
  if (mo < 0) { y -= 1; mo += 12; }
  return { years: y, months: mo, days: d, total_days: Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 };
}
const REASONS: Record<string, string> = { RESIGNATION: "Resignation", TERMINATION: "Termination / removal", RETIREMENT: "Superannuation / retirement",
  DEATH: "Death", DISABLEMENT: "Disablement due to accident or disease", FIXED_TERM_END: "End of fixed-term contract", RETRENCHMENT: "Retrenchment" };

async function fnfCompute(b: any) {
  const e = await getEmp(b.employee_id);
  const last = String(b.last_day || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(last)) throw fieldsErr({ last_day: "Enter the last working day." });
  if (last < e.doj) throw fieldsErr({ last_day: "Last working day is before the joining date." });
  if (!REASONS[b.reason]) throw fieldsErr({ reason: "Choose the reason for leaving." });
  const [settings, statutory, comps, revs, advs, fin] = await Promise.all([loadSettings(), loadStatutory(), loadComponents(), revisionsMap(), list("adv"), finals()]);
  const X_ = settings.exit;
  const ctc = ctcOn(e, revs[e._id], last) ?? Number(e.joining_ctc);
  const st = E.computeStructure(ctc, structureRules(settings, comps), statOn(statutory, last),
    { category: e.category, pf_applicable: !!e.pf_member, pf_full: !!e.pf_on_full_wages, esi_possible: true });
  const gross = st.gross, wages = st.code_wages; // wages as the Codes define them (s.2(88) CoSS / s.2(y) CoW)
  const svc = serviceLength(e.doj, last);
  const items: { label: string; basis: string; amount: number }[] = [];
  const notes: string[] = [];
  // gratuity
  const statCase = ["DEATH", "DISABLEMENT"].includes(b.reason);
  const ft = b.reason === "FIXED_TERM_END";
  let eligible = statCase || svc.years >= num(X_.gratuity_min_years, 5) || (ft && svc.years >= 1);
  let via240 = false;
  if (!eligible && X_.four_years_240_days && svc.years === num(X_.gratuity_min_years, 5) - 1) {
    const fifthStart = E.addMonths(e.doj, 12 * svc.years);
    const daysInFifth = Math.round((Date.parse(last) - Date.parse(fifthStart)) / 86400000) + 1;
    if (daysInFifth >= 240) { eligible = true; via240 = true; }
  }
  if (e.category !== "EMPLOYEE") eligible = false;
  let grat = 0;
  if (eligible) {
    const yrs = ft && svc.years < num(X_.gratuity_min_years, 5) ? svc.years + svc.months / 12 + svc.days / 365 : svc.years + (svc.months * 30 + svc.days > 182 ? 1 : 0);
    grat = Math.min(r0((wages * num(X_.gratuity_days, 15) * yrs) / num(X_.gratuity_month_days, 26)), num(X_.gratuity_ceiling, 2000000));
    items.push({ label: "Gratuity", basis: `Last drawn wages Rs ${X.inr(wages)} x ${X_.gratuity_days}/${X_.gratuity_month_days} x ${ft ? yrs.toFixed(2) + " years (pro rata, fixed term)" : yrs + " years"}${via240 ? " (4 years + 240 days counted as continuous service)" : ""}`, amount: grat });
    notes.push("Gratuity: pay within 30 days of it becoming payable (Code on Social Security, 2020). Exempt from tax up to Rs 20 lakh.");
  } else if (e.category === "EMPLOYEE") notes.push(`No gratuity: ${svc.years} year(s) ${svc.months} month(s) of service is below the ${X_.gratuity_min_years}-year requirement.`);
  // leave encashment
  const leaveDays = Math.max(0, num(b.leave_days));
  if (leaveDays) items.push({ label: "Leave encashment", basis: `${leaveDays} day(s) x monthly gross Rs ${X.inr(gross)} / ${settings.leave.encash_divisor}`, amount: r0((gross * leaveDays) / num(settings.leave.encash_divisor, 30)) });
  // statutory bonus (pro rata for the accounting year)
  if (b.bonus_mode === "STATUTORY" && e.category === "EMPLOYEE") {
    const fy = E.fyStart(last), start = e.doj > fy ? e.doj : fy;
    const monthsWorked = E.monthsInclusive(start, last);
    if (wages <= num(X_.bonus_eligibility_wages, 21000)) {
      const base = Math.max(num(X_.bonus_calc_ceiling, 7000), num(b.min_wage)) ;
      const calcOn = Math.min(wages, base);
      items.push({ label: "Statutory bonus (pro rata)", basis: `${X_.bonus_pct}% x Rs ${X.inr(calcOn)} x ${monthsWorked} month(s) this accounting year`, amount: r0((calcOn * num(X_.bonus_pct, 8.33) * monthsWorked) / 100) });
    } else notes.push(`No statutory bonus: wages Rs ${X.inr(wages)} exceed the Rs ${X.inr(X_.bonus_eligibility_wages)} eligibility ceiling (Code on Wages, 2019).`);
  } else if (num(b.bonus_amount)) items.push({ label: "Bonus / incentive due", basis: "As entered", amount: r0(num(b.bonus_amount)) });
  if (num(b.other_payable)) items.push({ label: b.other_payable_label || "Other amounts payable", basis: "As entered", amount: r0(num(b.other_payable)) });
  // recoveries
  const short = Math.max(0, num(b.notice_shortfall_days));
  if (short && !b.waive_notice) items.push({ label: "Less: notice pay recovery", basis: `${short} day(s) not served x monthly gross Rs ${X.inr(gross)} / ${X_.notice_divisor}`, amount: -r0((gross * short) / num(X_.notice_divisor, 30)) });
  const rec = advanceBalances({ advs, fin });
  const outstanding = advs.filter((x: any) => x.employee_id === e._id).reduce((a: number, x: any) => a + Math.max(0, loanBase(x) - (rec[x._id] || 0)), 0);
  if (outstanding > 0) items.push({ label: "Less: advance / loan outstanding", basis: "Balance after finalised recoveries", amount: -r0(outstanding) });
  if (num(b.other_recovery)) items.push({ label: "Less: " + (b.other_recovery_label || "other recovery"), basis: "As entered", amount: -r0(num(b.other_recovery)) });
  notes.push("Salary for the final month is paid through that month's payroll run (the leaving date is set on the employee record).");
  notes.push("Final wages: pay within two working days of the employee leaving (Code on Wages, 2019, s.17(2)).");
  if (leaveDays) notes.push("Leave encashment on leaving is exempt from tax up to the notified limit (Rs 25 lakh for non-government employees); TDS on any taxable part goes through salary TDS.");
  return { employee_id: e._id, emp_code: e.emp_code, name: e.name, doj: e.doj, last_day: last, reason: b.reason, reason_label: REASONS[b.reason],
    service: svc, monthly_gross: gross, wages, items, net: items.reduce((a, i) => a + i.amount, 0), notes, inputs: b };
}

async function arrearsCompute(b: any) {
  const e = await getEmp(b.employee_id);
  const eff = String(b.effective_from || "");
  if (!/^\d{4}-\d{2}-01$/.test(eff)) throw fieldsErr({ effective_from: "Arrears are worked out by month: the revision must start on the 1st." });
  const newCtc = num(b.monthly_ctc);
  if (!(newCtc > 0)) throw fieldsErr({ monthly_ctc: "Enter the revised monthly CTC." });
  const fin = Object.keys(await finals()).sort();
  const months = fin.filter((x) => x >= mkey(eff));
  if (!months.length) throw err(422, "No finalised month falls after this date. Use a normal salary revision instead.");
  const pay_month = await currentWorkMonth();
  const [settings, statutory, comps] = await Promise.all([loadSettings(), loadStatutory(), loadComponents()]);
  const rules = structureRules(settings, comps);
  const out: any[] = [];
  let total = 0, pfBase = 0;
  for (const mo of months) {
    const l = await getDoc(`flines/${lineId(mo, e._id)}`);
    if (!l) continue;
    const day = E.monthEnd(mo + "-01");
    const cfg = statOn(statutory, day);
    const opts = { category: e.category, pf_applicable: !!e.pf_member, pf_full: !!e.pf_on_full_wages, esi_possible: true };
    const ns = E.computeStructure(newCtc, rules, cfg, opts), os = E.computeStructure(Number(l.monthly_ctc), rules, cfg, opts);
    const f = Number(l.paid_days) / Number(l.calendar_days);
    const dGross = r0((ns.gross - os.gross) * f);
    const ceil = Number(cfg.pf_wage_ceiling);
    const nPf = e.pf_member ? (e.pf_on_full_wages ? ns.code_wages * f : Math.min(ns.code_wages * f, ceil)) : 0;
    const dPf = Math.max(0, r0(nPf - Number(l.pf_wages)));
    out.push({ month: mo, old_ctc: Number(l.monthly_ctc), paid_days: Number(l.paid_days), calendar_days: Number(l.calendar_days), gross_diff: dGross, pf_wages_diff: dPf });
    total += dGross; pfBase += dPf;
  }
  const lastLine = await getDoc(`flines/${lineId(months[months.length - 1], e._id)}`);
  return { employee_id: e._id, emp_code: e.emp_code, name: e.name, effective_from: eff, new_ctc: newCtc, months: out, total: r0(total), pf_base: r0(pfBase),
    esi_applies: Number(lastLine?.esi_wages || 0) > 0, pay_month,
    note: "Arrears are paid with the next payroll. PF applies to the wage part of the arrears (within each month's ceiling); ESI applies if the employee is covered in the month of payment; the arrears count towards professional tax and salary TDS in the month paid. Relief for arrears (Form 39, earlier Form 10E) is claimed by the employee." };
}

async function taxComputationFile(ctx: Ctx, run: any, e: Emp, month: string) {
  if (e.category !== "EMPLOYEE") throw err(422, "Tax computation is for employees on salary.");
  const id = e._id;
  const pair = computeAll(ctx, run).find((x) => x.e._id === id);
  if (!pair) throw err(422, "This employee is not in service in " + monLabel(month + "-01") + ".");
  const sy = salaryYear(ctx, e, pair.line);
  const decl = { ...(e.tax_decl || {}), metro: e.tax_decl?.metro !== false };
  const chosen = T.computeTax(e.tax_regime === "OLD" ? "OLD" : "NEW", sy.y, decl, ctx.settings.tax);
  const other = T.computeTax(e.tax_regime === "OLD" ? "NEW" : "OLD", sy.y, decl, ctx.settings.tax);
  const fy = E.fyStart(month + "-01");
  const months = ctx.flFy.filter((l: any) => l.employee_id === id && l.month < month).sort((a: any, c: any) => (a.month < c.month ? -1 : 1))
    .map((l: any) => ({ month: l.month, gross: Number(l.gross_pay) - Number(l.conveyance_actual || 0), tds: Number(l.tds), pt: Number(l.pt) }));
  months.push({ month, gross: pair.line.gross_pay - pair.line.conveyance_actual, tds: pair.line.tds, pt: pair.line.pt });
  const op = ytdOpening(e, fy);
  const note = `Figures to ${monLabel(month + "-01")} are actual${Number(op.gross) ? ` (with Rs ${X.inr(op.gross)} paid before the app)` : ""}; the remaining ${sy.monthsLeft - 1} month(s) are projected at the current salary.`;
  return { name: `Tax_Computation_${e.emp_code}_${E.fyLabel(fy)}.pdf`, blob: await C.taxComputationPdf(ctx.settings.company, e, E.fyLabel(fy), months, note, chosen, other) as Blob };
}

// ------------------------------------------------------------------ phase 2 helpers
const IMPORT_COLS = ["emp_code", "name", "category", "doj", "designation", "department", "email", "phone", "pan", "uan", "esi_ip", "bank_name", "bank_account", "ifsc",
  "monthly_ctc", "pf_member", "tds_rate", "tds_mode"];
function randomToken(n: number) {
  const a = new Uint8Array(n); crypto.getRandomValues(a);
  return Array.from(a, (x) => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 56]).join("");
}
function b64Blob(b64: string, type: string) {
  const bin = atob(b64); const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type });
}
function fileDoc(f: any, maxKb: number, types?: string[]) { const c = S.checkFile(f, maxKb, types); if (!c.value) throw fieldsErr(c.errors); return c.value; }
function validClaim(b: any, cfg: any) { const c = S.checkClaim(b, cfg?.categories || [], true); if (!c.value) throw fieldsErr(c.errors); return c.value; }
function validLeave(b: any) { const c = S.checkLeave(b, true); if (!c.value) throw fieldsErr(c.errors); return c.value; }
async function letterContext(id: string, b: any) {
  const e = await getEmp(id);
  const [settings, revs, statutory, comps, prob] = await Promise.all([loadSettings(), revisionsMap(), loadStatutory(), loadComponents(), getDoc(`prob/${id}`)]);
  const day = today() < e.doj ? e.doj : today();
  const ctc = ctcOn(e, revs[id], e.dol && e.dol < day ? e.dol : day) ?? Number(e.joining_ctc);
  let structure: any = null;
  try { structure = E.computeStructure(ctc, structureRules(settings, comps), statOn(statutory, day), { category: e.category, pf_applicable: !!e.pf_member, pf_full: !!e.pf_on_full_wages, esi_possible: true }); } catch { /* */ }
  const lines = (await list("flines")).filter((l: any) => l.employee_id === id).sort((a: any, c: any) => (a.month < c.month ? 1 : -1)).slice(0, 3);
  return { e, company: settings.company, ctc, structure, prob, lines, settings, extra: { ...b, fnf_done: !!(await getDoc(`fnf/${id}`)) } };
}

async function dashboardMore(month: string, active: Emp[], runs: Record<string, any>, fin: Record<string, any>) {
  const ms = month + "-01", me_ = E.monthEnd(ms);
  const [cats, att, claims, lreq, subs, cal] = await Promise.all([loadCategories(), list("att", [["month", "==", month]]), list("exp"), list("lreq"), list("taxsub"),
    handle("/api/compliance/calendar").catch(() => ({ items: [] }))]);
  const cr = catRules(cats);
  const inMonth = active.filter((e) => inService(e, ms, me_));
  const needAtt = inMonth.filter((e) => cr[e.category]?.attendance);
  const withAtt = needAtt.filter((e) => att.some((a: any) => a.emp_id === e._id && Object.keys(a.days || {}).length)).length;
  let run: any = null;
  if (runs[month]) { try { run = (await runDetail(month)).run; } catch { /* */ } }
  const items = (cal.items || []) as any[];
  const mine = items.filter((x) => x.month === month && ["tds", "pf", "esi"].includes(x.rate) && x.amount > 0);
  const paid = mine.filter((x) => x.status === "DONE").length;
  const steps = [
    { key: "attendance", label: "Attendance", done: needAtt.length > 0 && withAtt === needAtt.length, detail: needAtt.length ? `${withAtt} of ${needAtt.length} recorded` : "Nobody needs attendance" },
    { key: "review", label: "Review", done: !!run && run.with_errors === 0, detail: !run ? "Payroll not started" : run.with_errors ? `${run.with_errors} ${run.with_errors === 1 ? "person needs" : "people need"} fixing` : "No blocking issues" },
    { key: "finalise", label: "Finalise", done: !!fin[month], detail: fin[month] ? `Locked ${fmtD(String(fin[month].finalized_at).slice(0, 10))}` : "Admin locks the month" },
    { key: "statutory", label: "Pay TDS, PF, ESI", done: !!fin[month] && paid === mine.length, detail: !fin[month] ? "After finalising" : mine.length ? `${paid} of ${mine.length} paid` : "Nothing due" },
  ];
  const history = Object.keys(fin).sort().slice(-6).map((m) => ({ month: m, net: Number(fin[m].net_total) || 0, gross: Number(fin[m].gross_total) || 0, people: fin[m].employees }));
  const gaps: Record<string, { id: string; name: string; emp_code: string }[]> = {};
  for (const e of active) for (const f of missingFields(e)) (gaps[f] ||= []).push({ id: e._id, name: e.name, emp_code: e.emp_code });
  return {
    cycle: { month, steps, run: run ? { status: run.status, net_total: run.net_total, gross_total: run.gross_total, employees: run.employees, with_errors: run.with_errors } : null },
    queue: { claims: claims.filter((c: any) => c.status === "PENDING").length, claims_amount: claims.filter((c: any) => c.status === "PENDING").reduce((t: number, c: any) => t + Number(c.amount), 0),
      leave: lreq.filter((r: any) => r.status === "PENDING").length, tax: subs.filter((x: any) => x.status === "PENDING").length },
    deadlines: items.filter((x) => x.status !== "DONE").sort((a, c) => (a.due < c.due ? -1 : 1)).slice(0, 6),
    history, gaps: Object.entries(gaps).map(([field, people]) => ({ field, people })).sort((a, c) => c.people.length - a.people.length),
  };
}

function loanExtras(b: any, amount: number) {
  const has = b.opening_outstanding !== null && b.opening_outstanding !== undefined && b.opening_outstanding !== "";
  const f: Record<string, string> = {};
  const oo = has ? num(b.opening_outstanding) : null;
  if (has && !(oo! >= 0)) f.opening_outstanding = "Enter the outstanding amount (0 or more).";
  if (has && oo! > amount) f.opening_outstanding = "Outstanding can't be more than the amount given.";
  if (has && !/^\d{4}-\d{2}-\d{2}$/.test(b.opening_as_of || "")) f.opening_as_of = "Enter the date the outstanding is as on.";
  const ir = b.interest_rate === undefined || b.interest_rate === "" || b.interest_rate === null ? 0 : num(b.interest_rate);
  if (!(ir >= 0 && ir <= 50)) f.interest_rate = "Interest rate must be between 0 and 50% a year.";
  if (Object.keys(f).length) throw fieldsErr(f);
  return { opening_outstanding: oo, opening_as_of: has ? b.opening_as_of : null, interest_rate: ir, purpose: b.purpose === "MEDICAL" ? "MEDICAL" : "GENERAL" };
}

const HIST_COLS: [string, string, ...string[]][] = [
  ["month", "Month"], ["emp_code", "Emp code", "employee code", "code"], ["name", "Name", "employee name"], ["paid_days", "Paid days"], ["lop_days", "LOP days"], ["leave_days", "Leave taken (days)"],
  ["basic", "Basic"], ["da", "DA"], ["hra", "HRA"], ["conveyance", "Conveyance"], ["special", "Special allowance"], ["staff_welfare", "Staff welfare allowance", "sw"], ["other", "Other allowances"],
  ["fee", "Professional fee"], ["stipend", "Stipend"], ["remuneration", "Partner remuneration"],
  ["incentive", "Incentive / bonus"], ["arrears", "Arrears"], ["gross", "Gross pay", "gross"], ["pf_employee", "Employee PF"], ["pf_employer", "Employer PF"],
  ["esi_employee", "Employee ESI"], ["esi_employer", "Employer ESI"], ["pt", "Professional tax"], ["tds", "TDS"], ["loan", "Loan / advance recovery"],
  ["other_deductions", "Other deductions"], ["net", "Net pay", "net"], ["pf_wages", "PF wages"], ["esi_wages", "ESI wages"], ["remarks", "Remarks"],
];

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
      ...(q.get("full") ? await dashboardMore(next, active, runs, fin) : {}),
    };
  }
  if (p === "/api/nav/counts") {
    const [claims, lreq, subs] = await Promise.all([list("exp"), list("lreq"), list("taxsub")]);
    let overdue = 0;
    try { overdue = (await handle("/api/compliance/calendar")).items.filter((x: any) => x.status === "OVERDUE").length; } catch { /* */ }
    return { claims: claims.filter((c: any) => c.status === "PENDING").length, leave: lreq.filter((r: any) => r.status === "PENDING").length,
      tax: subs.filter((x: any) => x.status === "PENDING").length, overdue };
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
    return { ...empOut(e, [], await getDoc(`prob/${id}`), true), warnings: b.__warnings || [] };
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
      return { ...(await handle(`/api/employees/${id}`)), warnings: b.__warnings || [] };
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

  // ================================================================== payroll history for months paid before the app
  if (p === "/api/history" && method === "GET") {
    requireAdmin();
    const [fin, runs] = await Promise.all([finals(), runsAll()]);
    const firstApp = Object.keys(runs).filter((x) => !fin[x]?.imported).sort()[0] || null;
    const months = Object.entries(fin).filter(([, f]) => f.imported).map(([mm, f]) => ({ month: mm, people: f.employees, gross: f.gross_total, net: f.net_total, file: f.source_file || "", at: f.finalized_at }))
      .sort((x, y) => (x.month < y.month ? -1 : 1));
    return { months, first_app_month: firstApp, fy: E.fyStart(today()) };
  }
  if (p === "/api/history/template.xlsx") {
    requireAdmin();
    const [emps, fin, settings] = await Promise.all([employees(), finals(), loadSettings()]);
    const fy = q.get("fy") || E.fyStart(today());
    const firstApp = Object.keys(await runsAll()).filter((x) => !fin[x]?.imported).sort()[0] || mkey(today());
    const months: string[] = [];
    for (let mm = mkey(fy); mm < firstApp && months.length < 12; mm = mkey(E.addMonths(mm + "-01", 1))) months.push(mm);
    const ExcelJS = await X.excel();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Payroll history");
    ws.addRow(HIST_COLS.map((c) => c[1]));
    X.hdr(ws, 1, HIST_COLS.map((c) => c[1]));
    for (const mm of months) for (const e of emps.filter((x) => inService(x, mm + "-01", E.monthEnd(mm + "-01"))).sort((a, c) => (a.emp_code < c.emp_code ? -1 : 1)))
      ws.addRow([mm, e.emp_code, e.name]);
    ws.columns.forEach((c: any, i: number) => (c.width = i === 2 ? 22 : i === HIST_COLS.length - 1 ? 30 : 13));
    ws.views = [{ state: "frozen", ySplit: 1, xSplit: 3 }];
    const help = wb.addWorksheet("Read me");
    [["How to fill this file"], [""], ["One row per person per month, exactly as paid and as recorded in the books of account."],
      ["Month: YYYY-MM, for example 2026-04. Emp code must match the code in the app; the name is only a check."],
      ["Leave Gross pay or Net pay blank and the app works it out; if you fill them, the app checks them against the parts."],
      ["Loan recovery is credited to the person's loan in the app (oldest loan first)."],
      ["PF wages / ESI wages: fill if known; otherwise PF wages are taken as employee PF / 12% and ESI wages as gross pay when ESI was deducted."],
      ["Importing a month locks it as finalised, with its deadlines marked as handled outside the app."],
      ["Opening figures entered on the Salary TDS page for the same year are replaced by these months."]].forEach((r) => help.addRow(r));
    help.getColumn(1).width = 120;
    await saveFile(`Payroll_History_Template_${E.fyLabel(fy)}.xlsx`, new Blob([await wb.xlsx.writeBuffer()]));
    return "";
  }
  if (p === "/api/history/import") {
    requireAdmin();
    const file = opts.form!.get("file") as File;
    const commit = opts.form!.get("commit") === "1", replace = opts.form!.get("replace") === "1";
    let rows: any[][];
    if (/\.csv$/i.test(file.name)) rows = csvRows((await file.text()).replace(/^\uFEFF/, ""));
    else {
      const ExcelJS = await X.excel();
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await file.arrayBuffer());
      const ws = wb.worksheets.find((w: any) => /history/i.test(w.name)) || wb.worksheets[0];
      rows = [];
      ws.eachRow({ includeEmpty: false }, (r: any) => rows.push((r.values as any[]).slice(1).map((v: any) => (v && typeof v === "object" && "result" in v ? v.result : v && v.text ? v.text : v))));
    }
    const head = (rows[0] || []).map((h: any) => String(h ?? "").trim().toLowerCase());
    const col: Record<string, number> = {};
    for (const [k, label, ...alts] of HIST_COLS) {
      const i = head.findIndex((h: string) => h === label.toLowerCase() || alts.includes(h) || h === k);
      if (i >= 0) col[k] = i;
    }
    if (col.month === undefined || (col.emp_code === undefined && col.name === undefined)) throw err(422, "The first row must be the headings from the template (Month, Emp code, …). Download the template.");
    const [emps, fin, runs, advs] = await Promise.all([employees(), finals(), runsAll(), list("adv")]);
    const firstApp = Object.keys(runs).filter((x) => !fin[x]?.imported && !runs[x]?.imported).sort()[0] || "";
    const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
    const parsed: any[] = [], problems: string[] = [], warnings: string[] = [];
    const seen = new Set<string>();
    const n = (r: any[], k: string) => { const v = col[k] === undefined ? null : r[col[k]]; if (v === null || v === undefined || v === "") return null; const x = Number(String(v).replace(/[,\s₹]|Rs\.?/g, "")); return isNaN(x) ? NaN : x; };
    rows.slice(1).forEach((r, idx) => {
      const rn = idx + 2;
      if (!r.some((v) => v !== null && v !== undefined && String(v).trim() !== "")) return;
      let mon = r[col.month];
      if (mon instanceof Date) mon = mon.toISOString().slice(0, 7);
      mon = String(mon ?? "").trim();
      const mm = /^(\d{4})-(\d{1,2})/.exec(mon);
      if (!mm) { problems.push(`Row ${rn}: month "${mon}" should look like 2026-04.`); return; }
      if (Number(mm[2]) < 1 || Number(mm[2]) > 12) { problems.push(`Row ${rn}: month "${mon}" should look like 2026-04.`); return; }
      const month = `${mm[1]}-${mm[2].padStart(2, "0")}`;
      const code = col.emp_code !== undefined ? String(r[col.emp_code] ?? "").trim().toUpperCase() : "";
      const nm = col.name !== undefined ? String(r[col.name] ?? "").trim() : "";
      const e = emps.find((x) => code && x.emp_code.toUpperCase() === code) || emps.find((x) => nm && norm(x.name) === norm(nm));
      if (!e) { problems.push(`Row ${rn}: no person with code "${code}"${nm ? ` or name "${nm}"` : ""}.`); return; }
      if (nm && norm(nm) !== norm(e.name) && code) warnings.push(`Row ${rn}: name "${nm}" differs from ${e.name} (${e.emp_code}); imported against ${e.emp_code}.`);
      const key = month + "|" + e._id;
      if (seen.has(key)) { problems.push(`Row ${rn}: ${e.name} appears twice for ${month}.`); return; }
      seen.add(key);
      if (firstApp && month >= firstApp) { problems.push(`Row ${rn}: ${monLabel(month + "-01")} is on or after ${monLabel(firstApp + "-01")}, the first month run in this app. Only earlier months can be loaded.`); return; }
      if (runs[month] && !fin[month]?.imported) { problems.push(`Row ${rn}: ${monLabel(month + "-01")} is already run in the app; history can only be imported for months before that.`); return; }
      if (fin[month]?.imported && !replace) { problems.push(`Row ${rn}: ${monLabel(month + "-01")} was imported before. Tick "Replace months already imported" to load it again.`); return; }
      const v: any = {};
      for (const [k] of HIST_COLS) if (!["month", "emp_code", "name", "remarks"].includes(k)) {
        const x = n(r, k);
        if (Number.isNaN(x)) { problems.push(`Row ${rn}: "${r[col[k]]}" in ${HIST_COLS.find((c) => c[0] === k)![1]} is not a number.`); return; }
        v[k] = x;
      }
      const earn: Record<string, number> = Object.fromEntries(Object.entries({ BASIC: v.basic, DA: v.da, HRA: v.hra, CONVEYANCE: v.conveyance, SPECIAL: v.special, STAFF_WELFARE: v.staff_welfare,
        OTHER: v.other, FEE: v.fee, STIPEND: v.stipend, REMUNERATION: v.remuneration }).filter(([, x]) => x).map(([k, x]) => [k, Number(x)]));
      const parts = Object.values(earn).reduce((a: number, x: any) => a + x, 0) + (v.incentive || 0) + (v.arrears || 0);
      let gross = v.gross;
      if (gross === null) gross = parts;
      else if (parts && Math.abs(gross - parts) > 1) warnings.push(`Row ${rn}: ${e.name} ${month}: gross Rs ${X.inr(gross)} but the parts add to Rs ${X.inr(parts)}.`);
      const ded = (v.pf_employee || 0) + (v.esi_employee || 0) + (v.pt || 0) + (v.tds || 0) + (v.loan || 0) + (v.other_deductions || 0);
      let net = v.net;
      if (net === null) net = gross - ded;
      else if (Math.abs(net - (gross - ded)) > 1) warnings.push(`Row ${rn}: ${e.name} ${month}: net Rs ${X.inr(net)} but gross less deductions is Rs ${X.inr(gross - ded)}.`);
      if (e.doj > E.monthEnd(month + "-01")) warnings.push(`Row ${rn}: ${e.name} joined on ${fmtD(e.doj)}, after ${monLabel(month + "-01")}.`);
      if (v.pf_employee && !e.pf_member) warnings.push(`Row ${rn}: ${e.name} has PF in ${month} but is not marked as a PF member in the app.`);
      parsed.push({ month, e, v, earn, gross, net, ded, remarks: col.remarks !== undefined ? String(r[col.remarks] ?? "") : "" });
    });
    const months = Array.from(new Set(parsed.map((x) => x.month))).sort();
    const summary = months.map((mm) => { const ls = parsed.filter((x) => x.month === mm); return { month: mm, people: ls.length, gross: ls.reduce((a, x) => a + x.gross, 0), net: ls.reduce((a, x) => a + x.net, 0),
      tds: ls.reduce((a, x) => a + (x.v.tds || 0), 0), pf: ls.reduce((a, x) => a + (x.v.pf_employee || 0) + (x.v.pf_employer || 0), 0), esi: ls.reduce((a, x) => a + (x.v.esi_employee || 0) + (x.v.esi_employer || 0), 0),
      pt: ls.reduce((a, x) => a + (x.v.pt || 0), 0) }; });
    const fys = Array.from(new Set(months.map((mm) => E.fyStart(mm + "-01"))));
    const openingsReplaced = emps.filter((e) => e.ytd_opening && fys.includes(e.ytd_opening.fy) && parsed.some((x) => x.e._id === e._id && E.fyStart(x.month + "-01") === e.ytd_opening.fy)).map((e) => e.name);
    if (!commit || problems.length) return { committed: false, rows: parsed.length, months: summary, problems, warnings, openings_replaced: openingsReplaced };
    // write
    const balance: Record<string, number> = {};
    const rec0 = advanceBalances({ advs, fin: Object.fromEntries(Object.entries(fin).filter(([k]) => !months.includes(k))) });
    for (const a of advs) balance[a._id] = loanBase(a) - (rec0[a._id] || 0);
    for (const mm of months) {
      if (fin[mm]?.imported) for (const l of await list("flines", [["month", "==", mm]])) await delDoc(`flines/${l._id}`);
      const recoveries: Record<string, number> = {};
      const ls = parsed.filter((x) => x.month === mm);
      for (const x of ls) {
        const e = x.e, v = x.v, cal = E.daysInMonth(mm + "-01");
        const alloc: any[] = [];
        let left = v.loan || 0;
        const loans = advs.filter((a: any) => a.employee_id === e._id && mkey(a.given_on) <= mm && (!a.opening_as_of || mkey(a.opening_as_of) <= mm))
          .sort((p: any, q: any) => (p.given_on < q.given_on ? -1 : 1));
        for (const a of loans) { if (left <= 0) break; const take = Math.min(left, Math.max(0, balance[a._id])); if (take > 0) { alloc.push({ advance_id: a._id, amount: take, balance_after: balance[a._id] - take }); balance[a._id] -= take; recoveries[a._id] = (recoveries[a._id] || 0) + take; left -= take; } }
        if (left > 0.5) warnings.push(`${e.name} ${mm}: Rs ${X.inr(left)} recovered but no loan in the app to credit it to.`);
        const paid = v.paid_days ?? cal - (v.lop_days || 0);
        const line = { employee_id: e._id, category: e.category, monthly_ctc: 0, full_gross: x.gross, structure: x.earn, earned: x.earn, code_wages_full: 0, code_wages_addback: 0,
          calendar_days: cal, service_days: cal, paid_days: paid, lop_days: v.lop_days ?? Math.max(0, cal - paid), lop_amount: 0, prorata_reduction: 0, statutory_share: 0,
          incentive: v.incentive || 0, conveyance_actual: 0, arrears: v.arrears || 0, differential: 0, leave_encashment: 0, overtime: 0, reimbursement: 0, gross_pay: x.gross,
          pf_wages: v.pf_wages ?? (v.pf_employee ? r0(v.pf_employee / 0.12) : 0), pf_employee: v.pf_employee || 0, pf_employer: v.pf_employer || 0,
          esi_wages: v.esi_wages ?? (v.esi_employee ? x.gross : 0), esi_employee: v.esi_employee || 0, esi_employer: v.esi_employer || 0,
          pt_gross: x.gross, pt: v.pt || 0, tds: v.tds || 0, tds_not_deducted: 0, advance_deduction: v.loan || 0, advance_allocation: alloc, advance_balance_after: 0,
          other_deductions: v.other_deductions || 0, total_deductions: x.ded, net_pay: x.net, employer_cost: x.gross + (v.pf_employer || 0) + (v.esi_employer || 0),
          attendance: { leave_availed: v.leave_days || 0, leave_balance_after: null, comp_closing: 0, lop_days: v.lop_days || 0, paid_days: paid, present_days: null },
          errors: {}, warnings: [], source: "IMPORTED", remarks: x.remarks,
          month: mm, fy: E.fyStart(mm + "-01"), emp_code: e.emp_code, name: e.name,
          employee: { emp_code: e.emp_code, name: e.name, designation: e.designation || "", department: e.department || "", doj: e.doj, pan: e.pan || "", uan: e.uan || "", esi_ip: e.esi_ip || "",
            ifsc: e.ifsc || "", bank_name: e.bank_name || "", bank_last4: (e.bank_account || "").slice(-4), article_course: e.article_course || "", article_start: e.article_start || null,
            tds_rate: e.tds_rate ?? null, tds_mode: e.tds_mode ?? null } };
        await setDoc(`flines/${lineId(mm, e._id)}`, line);
      }
      const net = ls.reduce((a, x) => a + x.net, 0), gross = ls.reduce((a, x) => a + x.gross, 0);
      await setDoc(`final/${mm}`, { month: mm, finalized_at: nowIso(), finalized_by: me().id, net_total: net, gross_total: gross, employees: ls.length, recoveries, imported: true, source_file: file.name });
      if (!runs[mm]) await setDoc(`runs/${mm}`, { month: mm, created_at: nowIso(), created_by: me().id, reopen_count: 0, inputs: {}, imported: true });
    }
    for (const e of emps) if (e.ytd_opening && fys.includes(e.ytd_opening.fy) && parsed.some((x) => x.e._id === e._id && E.fyStart(x.month + "-01") === e.ytd_opening.fy)) {
      await updateDoc(`emp/${e._id}`, { ytd_opening: null });
      await audit("update", "employee_tax", e._id, { ytd_opening_replaced_by_history: e.ytd_opening });
    }
    await audit("import", "payroll_history", null, { file: file.name, months, rows: parsed.length });
    return { committed: true, rows: parsed.length, months: summary, problems, warnings, openings_replaced: openingsReplaced };
  }
  if ((m = R(/^\/history\/([^/]+)$/)) && method === "DELETE") {
    requireAdmin();
    const mm = m[1];
    const f = await getDoc(`final/${mm}`);
    if (!f?.imported) throw err(409, "Only an imported month can be removed here.");
    const runs = await runsAll(), fz = await finals();
    const later = Object.keys(runs).filter((x) => x > mm && !fz[x]?.imported && !runs[x]?.imported).sort()[0];
    if (later) throw err(409, `${monLabel(later + "-01")} has already been run in the app, so ${monLabel(mm + "-01")} can't be removed. To correct it, load the file again with "Replace months already imported" ticked.`);
    for (const l of await list("flines", [["month", "==", mm]])) await delDoc(`flines/${l._id}`);
    await delDoc(`final/${mm}`); await delDoc(`runs/${mm}`);
    await audit("delete", "payroll_history", mm, {});
    return { ok: true };
  }

  // ================================================================== Attendo (Petpooja) attendance sync
  // Accepts the rows of Attendo's Daily Punch Report (payroll.petpooja.com, POST /api/reports/daily_punch): one row per person with
  // `code`, `name` and `day_<m>_<d>` cells holding "09:40 AM,06:47 PM" (punches), a word such as "Week Off", or null.
  if (p === "/api/attendance/attendo" && method === "POST") {
    requireWrite();
    const rows: any[] = Array.isArray(b.rows) ? b.rows : [];
    const from = String(b.from || ""), to = String(b.to || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) throw err(422, "Give the date range the Attendo report covers (from and to).");
    if (!rows.length) throw err(422, "The Attendo report has no rows.");
    const [emps, fin, holidays, settings] = await Promise.all([employees(), finals(), loadHolidays(), loadSettings()]);
    const offs: number[] = attendanceRules(settings).weekly_offs;
    const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
    const today_ = today();
    const out: any[] = [], unmatched: any[] = [], writes: Record<string, any> = {};
    let daysSet = 0, absents = 0, kept = 0, locked = 0;
    for (const r of rows) {
      const code = String(r.code ?? r.employee_code ?? "").trim();
      let e = emps.find((x) => x.attendo_id && String(x.attendo_id) === code);
      let how = "Attendo ID";
      if (!e) { e = emps.find((x) => norm(x.name) === norm(r.name)); how = "name"; }
      if (!e && b.map?.[code]) { e = emps.find((x) => x._id === b.map[code]); how = "chosen"; }
      if (!e) { unmatched.push({ code, name: r.name }); continue; }
      if (out.some((x) => x.employee_id === e!._id)) { unmatched.push({ code, name: r.name, note: `also matches ${e.name}, who is already linked to another Attendo row` }); continue; }
      const res = { employee_id: e._id, emp_code: e.emp_code, name: e.name, attendo_code: code, attendo_name: r.name, matched_by: how, present: 0, absent: 0, leave: 0, single_punch: 0, skipped_locked: 0, kept_manual: 0, notes: [] as string[] };
      for (let d = from; d <= to; d = E.addDays(d, 1)) {
        if (d < e.doj || (e.dol && d > e.dol) || d >= today_) continue;
        const [, mo, dy] = d.split("-").map(Number);
        const raw = r[`day_${mo}_${dy}`];
        const mon = mkey(d), dd = d.slice(8);
        if (fin[mon]) { if (raw) { res.skipped_locked++; locked++; } continue; }
        const gid = `${mon}__${e._id}`;
        writes[gid] ||= (await getDoc(`att/${gid}`)) || { month: mon, emp_id: e._id, days: {} };
        const cur = writes[gid].days[dd];
        if (cur && cur.src && !["ATTENDO", "CHECKIN", "IMPORT"].includes(cur.src)) { res.kept_manual++; kept++; continue; }
        let rec: any = null;
        const txt = raw == null ? "" : String(raw).trim();
        const times = txt.match(/\d{1,2}:\d{2}\s*(?:AM|PM)?/gi) || [];
        if (times.length) {
          const conv = times.map((t) => { try { return pTime(t); } catch { return null; } }).filter(Boolean) as string[];
          conv.sort();
          rec = { i: conv[0], o: conv.length > 1 ? conv[conv.length - 1] : null, s: null };
          if (conv.length === 1) res.single_punch++; else res.present++;
        } else if (/week\s*off|holiday/i.test(txt)) {
          continue;
        } else if (/half/i.test(txt) && /leave/i.test(txt)) { rec = { s: "HALF_LEAVE" }; res.leave += 0.5; }
        else if (/half/i.test(txt)) { rec = { s: "HALF_DAY" }; }
        else if (/leave/i.test(txt)) { rec = { s: "LEAVE" }; res.leave++; }
        else if (/present/i.test(txt)) { rec = { s: "PRESENT" }; res.present++; }
        else if (!txt || /absent/i.test(txt)) {
          if (offs.includes(E.weekday(d)) || holidays[d]) continue;
          rec = { s: "ABSENT" }; res.absent++; absents++;
        } else { res.notes.push(`${fmtD(d)}: "${txt.slice(0, 30)}" not understood, left as it was`); continue; }
        writes[gid].days[dd] = { ...(cur || {}), i: rec.i ?? null, o: rec.o ?? null, s: rec.s ?? null, n: "From Attendo", src: "ATTENDO" };
        daysSet++;
      }
      out.push(res);
    }
    if (b.apply) {
      for (const [gid, doc] of Object.entries(writes)) await setDoc(`att/${gid}`, doc);
      if (b.remember_ids !== false) for (const r of out) if (r.matched_by !== "Attendo ID" && r.attendo_code) await updateDoc(`emp/${r.employee_id}`, { attendo_id: r.attendo_code });
      const log = { at: nowIso(), by: me().id, by_name: me().name, from, to, people: out.length, days: daysSet, unmatched: unmatched.length, via: b.via || "app" };
      try { await setDoc("cfg/attendo_sync", log); } catch { /* HR logins can't write settings; the audit entry still records the pull */ }
      await audit("import", "attendance", null, { source: "Attendo", from, to, people: out.length, days: daysSet, unmatched });
    }
    return { applied: !!b.apply, from, to, people: out, unmatched, days: daysSet, absents, kept_manual: kept, skipped_locked: locked };
  }
  if (p === "/api/attendance/attendo/status") return (await getDoc("cfg/attendo_sync")) || null;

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
    const [advs, emps, fin, cur] = await Promise.all([list("adv"), employees(), finals(), currentWorkMonth()]);
    const run = await getDoc(`runs/${cur}`);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    return advs.sort((a: any, c: any) => (a.given_on < c.given_on ? 1 : -1)).map((a: any) => {
      const from = a.opening_as_of ? mkey(a.opening_as_of) : "";
      const recs = Object.entries(fin).filter(([mo, f]) => f.recoveries?.[a._id] && mo >= from).map(([mo, f]) => ({ month: mo + "-01", amount: Number(f.recoveries[a._id]) }))
        .sort((x, y) => (x.month < y.month ? -1 : 1));
      const rec = recs.reduce((s, r) => s + r.amount, 0);
      const base = loanBase(a);
      return { id: a._id, employee_id: a.employee_id, emp_code: byId[a.employee_id]?.emp_code || "?", name: byId[a.employee_id]?.name || "(deleted)",
        given_on: a.given_on, amount: Number(a.amount), installment: Number(a.installment), recovery_start: a.recovery_start, note: a.note || "",
        opening_outstanding: a.opening_outstanding ?? null, opening_as_of: a.opening_as_of || null, recovered_before: a.opening_outstanding != null ? Number(a.amount) - Number(a.opening_outstanding) : 0,
        interest_rate: Number(a.interest_rate || 0), purpose: a.purpose || "GENERAL",
        balance: base - rec, recoveries: recs, work_month: cur, run_open: !!run && !fin[cur],
        month_override: run?.inputs?.[a.employee_id]?.advance_override ?? null };
    });
  }
  if (p === "/api/advances" && method === "POST") {
    requireWrite();
    await getEmp(b.employee_id);
    const amount = Number(b.amount), inst = Number(b.installment);
    let rs = b.recovery_start ? E.monthStart(b.recovery_start) : "";
    if (!(amount > 0)) throw fieldsErr({ amount: "Enter the amount." });
    if (!(inst >= 0)) throw fieldsErr({ installment: "Enter the monthly instalment (0 to pause recovery)." });
    if (!b.given_on || !rs) throw err(422, "Enter the date given and the first recovery month.");

    const extra = loanExtras(b, amount);
    const id = newId();
    await setDoc(`adv/${id}`, { employee_id: b.employee_id, given_on: b.given_on, amount, installment: inst, recovery_start: rs, note: b.note || "", ...extra, created_by: me().id, created_at: nowIso() });
    await audit("create", "advance", id, { employee_id: b.employee_id, amount, installment: inst, recovery_start: rs });
    return { ok: true };
  }
  if ((m = R(/^\/advances\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const a = await getDoc(`adv/${m[1]}`);
    if (!a) throw err(404, "Loan not found.");
    const fin = await finals();
    const recovered = advanceBalances({ advs: [{ ...a, ...b, _id: m[1], opening_as_of: b.opening_as_of === undefined ? a.opening_as_of : b.opening_as_of }], fin })[m[1]] || 0;
    const f: Record<string, string> = {};
    const amount = b.amount === undefined ? Number(a.amount) : num(b.amount);
    const inst = b.installment === undefined ? Number(a.installment) : num(b.installment);
    if (!(amount > 0)) f.amount = "Enter the amount.";
    const extra = loanExtras({ ...a, ...b }, amount);
    const base_ = extra.opening_outstanding ?? amount;
    if (amount > 0 && base_ < recovered) f.amount = `Rs ${X.inr(recovered)} has already been recovered in finalised months; the ${extra.opening_outstanding != null ? "opening outstanding" : "amount"} can't be less than that.`;
    if (!(inst >= 0)) f.installment = "Enter the monthly instalment (0 to pause recovery).";
    const rs_ = b.recovery_start ? E.monthStart(b.recovery_start) : a.recovery_start;
    if (Object.keys(f).length) throw fieldsErr(f);
    const next = { ...a, ...extra, amount, installment: inst, recovery_start: rs_, given_on: b.given_on || a.given_on, note: b.note ?? a.note ?? "",
      updated_at: nowIso(), updated_by: me().id };
    await setDoc(`adv/${m[1]}`, next);
    await audit("update", "advance", m[1], { old: { amount: a.amount, installment: a.installment, recovery_start: a.recovery_start, given_on: a.given_on, note: a.note },
      new: { amount, installment: inst, recovery_start: rs_, given_on: next.given_on, note: next.note } });
    return { ok: true, recovered, balance: amount - recovered };
  }
  if ((m = R(/^\/advances\/([^/]+)\/schedule(\.xlsx)?$/))) {
    const a = await getDoc(`adv/${m[1]}`);
    if (!a) throw err(404, "Loan not found.");
    const [fin, advs, settings, e] = await Promise.all([finals(), list("adv"), loadSettings(), getEmp(a.employee_id)]);
    const cur = await currentWorkMonth();
    const run = await getDoc(`runs/${cur}`);
    const rec = advanceBalances({ advs, fin });
    const aggregate = advs.filter((x: any) => x.employee_id === a.employee_id).reduce((t: number, x: any) => t + Math.max(0, loanBase(x) - (rec[x._id] || 0)), 0);
    const perq = settings.tax?.loan_perquisite || { sbi_rate: null, threshold: 200000 };
    const sch = loanSchedule({ ...a, _id: m[1] }, fin, { override: run?.inputs?.[a.employee_id]?.advance_override ?? null, overrideMonth: cur,
      perq: { rate: perq.sbi_rate === null || perq.sbi_rate === "" ? null : Number(perq.sbi_rate), threshold: Number(perq.threshold ?? 200000) }, aggregate: Math.max(aggregate, loanBase(a)) });
    const out = { employee: { name: e.name, emp_code: e.emp_code }, loan: { ...a, id: m[1] }, ...sch, aggregate_outstanding: aggregate,
      sbi_rate: perq.sbi_rate ?? null, threshold: Number(perq.threshold ?? 200000), recovered_before: a.opening_outstanding != null ? Number(a.amount) - Number(a.opening_outstanding) : 0 };
    if (!m[2]) return out;
    const ExcelJS = await X.excel();
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("Loan schedule");
    X.title(ws, (await loadSettings()).company, `Loan schedule: ${e.name} (${e.emp_code})`);
    ws.addRow([]); ws.addRow([]);
    ws.addRow(["Given on", fmtD(a.given_on), "", "Amount given", Number(a.amount)]);
    if (a.opening_outstanding != null) ws.addRow(["Outstanding as on", fmtD(a.opening_as_of), "", "Opening outstanding", Number(a.opening_outstanding)]), ws.addRow(["", "", "", "Recovered before that", out.recovered_before]);
    ws.addRow(["Monthly instalment", Number(a.installment), "", "Interest charged (% p.a.)", Number(a.interest_rate || 0)]);
    ws.addRow([]);
    const hr = ws.addRow([]); X.hdr(ws, hr.number, ["Month", "Opening balance", "Recovery", "Closing balance", "Status", "Perquisite value"]);
    for (const r of sch.rows) { const rr = ws.addRow([monLabel(r.month + "-01"), r.opening, r.recovery, r.closing, r.status, r.perquisite || null]); [2, 3, 4, 6].forEach((c) => (rr.getCell(c).numFmt = X.MONEY_FMT)); }
    ws.columns.forEach((c: any, i: number) => (c.width = [18, 16, 14, 16, 22, 16][i] || 14));
    await saveFile(`Loan_Schedule_${e.emp_code}.xlsx`, new Blob([await wb.xlsx.writeBuffer()]));
    return "";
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
    const old = run.inputs?.[eid] || null;
    const v: any = { ...(old || {}) };
    for (const k of ["incentive", "conveyance_actual", "arrears", "advance_override"]) {
      if (!(k in b)) continue;
      const x = b[k];
      if (x !== null && x !== undefined && x !== "") { if (isNaN(Number(x)) || Number(x) < 0) throw err(422, `${k.replace(/_/g, " ")} cannot be negative.`); v[k] = Number(x); }
      else v[k] = null;
    }
    for (const k of ["arrears_pf", "arrears_esi", "arrears_pt"]) if (k in b) v[k] = b[k] === undefined ? null : b[k];
    if ("remarks" in b) v.remarks = b.remarks || "";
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

  // ================================================================== tax
  if ((m = R(/^\/employees\/([^/]+)\/tax$/)) && method === "PUT") {
    requireWrite();
    const id = m[1];
    await getEmp(id);
    const nums = (o: any, keys: string[]) => Object.fromEntries(keys.map((k) => [k, Math.max(0, num(o?.[k]))]));
    const decl = { ...nums(b.tax_decl, ["rent_paid_annual", "c80", "d80", "home_loan_interest", "other_deductions", "prev_employer_income", "prev_employer_tds"]),
      metro: b.tax_decl?.metro !== false };
    const op = b.ytd_opening && b.ytd_opening.fy ? { fy: E.fyStart(b.ytd_opening.fy), ...nums(b.ytd_opening, ["gross", "tds", "pt", "basic_da", "hra"]) } : null;
    const regime = b.tax_regime === "OLD" ? "OLD" : "NEW";
    await updateDoc(`emp/${id}`, { tax_regime: regime, tax_decl: decl, ytd_opening: op });
    await audit("update", "employee_tax", id, { regime, decl, ytd_opening: op });
    return { ok: true };
  }
  if (p === "/api/tax/comparison") {
    const month = q.get("month") || (await currentWorkMonth());
    const ctx = await monthContext(month + "-01");
    const run = (await getDoc(`runs/${month}`)) || { inputs: {} };
    const rows = computeAll(ctx, run).filter((x) => x.e.category === "EMPLOYEE").map(({ e, line: ln }) => { const line = ln as any; return {
      employee_id: e._id, emp_code: e.emp_code, name: e.name, regime: line.salary_tax?.regime || "NEW",
      projected_gross: line.salary_tax?.projected_gross || 0, chosen_tax: line.salary_tax?.annual_tax || 0, other_tax: line.salary_tax?.other_regime_tax || 0,
      tds_this_month: line.tds, tds_before: line.salary_tax?.tds_before || 0, months_left: line.salary_tax?.months_left || 0,
      has_opening: !!(e.ytd_opening && e.ytd_opening.fy === E.fyStart(month + "-01")) }; });
    return { month, rows, note: ctx.settings.tax.source_note };
  }
  if (p === "/api/reports/tax-computation.pdf") {
    const id = q.get("employee_id") || "";
    const e = await getEmp(id);
    const month = q.get("month") || (await currentWorkMonth());
    const ctx = await monthContext(month + "-01");
    const run = (await getDoc(`runs/${month}`)) || { inputs: {} };
    const f = await taxComputationFile(ctx, run, e, month);
    await saveFile(f.name, f.blob);
    await audit("export", "report", id, { kind: "tax-computation.pdf" });
    return "";
  }
  if (p === "/api/reports/tax-computations.zip") {
    requireAdmin();
    const month = q.get("month") || (await currentWorkMonth());
    const ctx = await monthContext(month + "-01");
    const run = (await getDoc(`runs/${month}`)) || { inputs: {} };
    const zip = new (await import("jszip")).default();
    let n = 0;
    for (const { e } of computeAll(ctx, run).filter((x) => x.e.category === "EMPLOYEE")) {
      const f = await taxComputationFile(ctx, run, e, month);
      zip.file(f.name, f.blob); n++;
    }
    if (!n) throw err(404, "No salaried employee is in service in " + monLabel(month + "-01") + ".");
    await saveFile(`Tax_Computations_${month}.zip`, await zip.generateAsync({ type: "blob" }));
    await audit("export", "report", month, { kind: "tax-computations.zip", count: n });
    return "";
  }

  // ================================================================== statutory files for a finalised month
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/(ecr\.txt|esic\.xlsx|vouchers\.pdf)$/))) {
    requireAdmin();
    const mon = m[1], kind = m[2];
    if (!(await getDoc(`final/${mon}`))) throw err(409, "Statutory files are made from finalised months. Finalise " + monLabel(mon + "-01") + " first.");
    const [lines, emps, settings, cats] = await Promise.all([list("flines", [["month", "==", mon]]), employees(), loadSettings(), loadCategories()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    if (kind === "ecr.txt") {
      const pf = settings.pf || {};
      // EPS and EDLI wages are capped at the statutory wage ceiling for the month (Rs 25,000 from 17-09-2026, S.O. 5109(E); Rs 15,000 before).
      const ceil = Number(statOn(await loadStatutory(), E.monthEnd(mon + "-01")).pf_wage_ceiling);
      const res = C.ecrText(lines, byId, { eps_wage_ceiling: num(pf.eps_wage_ceiling, ceil), edli_wage_ceiling: num(pf.edli_wage_ceiling, ceil), eps_rate: 8.33 });
      if (res.problems.length) throw new ApiError(422, "Fix these before making the ECR file:", undefined, res.problems);
      if (!res.rows.length) throw err(404, "No PF members were paid in this month.");
      await saveFile(`PF_ECR_${mon}.txt`, new Blob([res.text], { type: "text/plain" }));
    } else if (kind === "esic.xlsx") {
      const res = await C.esicSheet(mon, lines, byId);
      if (res.problems.length) throw new ApiError(422, "Fix these before making the ESIC file:", undefined, res.problems);
      if (!res.count) throw err(404, "No employee was covered by ESI in this month.");
      await saveFile(`ESIC_Contribution_${mon}.xlsx`, res.blob);
    } else {
      await saveFile(`Fee_and_Remuneration_Vouchers_${mon}.pdf`, await C.vouchersPdf(mon, lines, settings.company, catRules(cats)));
    }
    await audit("export", "payroll_run", mon, { kind });
    return "";
  }
  if (p === "/api/reports/registers.xlsx") {
    requireAdmin();
    const fin = Object.keys(await finals()).sort();
    if (!fin.length) throw err(404, "Registers are built from finalised months; none yet.");
    const from = q.get("from") || fin[0], to = q.get("to") || fin[fin.length - 1];
    const months = fin.filter((x) => x >= from && x <= to);
    if (!months.length) throw err(404, "No finalised month in that range.");
    const [settings, holidays] = await Promise.all([loadSettings(), loadHolidays()]);
    const linesBy: Record<string, any[]> = {}, attBy: Record<string, any[]> = {};
    for (const mo of months) {
      linesBy[mo] = (await list("flines", [["month", "==", mo]])).sort((a: any, c: any) => (a.emp_code < c.emp_code ? -1 : 1));
      attBy[mo] = await list("att", [["month", "==", mo]]);
    }
    await saveFile(`Registers_${from}_to_${to}.xlsx`, await C.registersBook(months, linesBy, attBy, settings.company, holidays, attendanceRules(settings).weekly_offs));
    await audit("export", "report", `${from}..${to}`, { kind: "registers.xlsx" });
    return "";
  }

  // ================================================================== pre-run checks and month-on-month comparison
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/checks$/))) {
    const mon = m[1];
    const det = await runDetail(mon);
    const prev = await list("flines", [["month", "==", mkey(E.addMonths(mon + "-01", -1))]]);
    const emps = Object.fromEntries((await employees()).map((e) => [e._id, e]));
    const checks: { level: "error" | "warn" | "info"; who: string; msg: string }[] = [];
    const diff: any[] = [];
    for (const r of det.rows) {
      const l = r.line, e = emps[r.employee_id] || {}, pl = prev.find((x: any) => x.employee_id === r.employee_id);
      const who = `${r.name} (${r.emp_code})`;
      if (l.net_pay <= 0) checks.push({ level: "error", who, msg: "Net pay is zero or negative." });
      if (!e.bank_account || !e.ifsc) checks.push({ level: "error", who, msg: "Bank account or IFSC missing - cannot be paid by bank transfer." });
      if (l.pf_employee > 0 && !/^\d{12}$/.test(e.uan || "")) checks.push({ level: "warn", who, msg: "PF is deducted but the UAN is missing: the ECR file cannot include this person." });
      if (l.esi_employee > 0 && !/^\d{10}$/.test(e.esi_ip || "")) checks.push({ level: "warn", who, msg: "ESI is deducted but the ESI IP number is missing." });
      if (Number(l.lop_days) >= 5) checks.push({ level: "warn", who, msg: `${Number(l.lop_days).toFixed(1)} loss-of-pay days. Check attendance before finalising.` });
      if (!pl) { if (e.doj < mon + "-01") checks.push({ level: "info", who, msg: "Not paid last month in this app (first month, or opening data)." }); else checks.push({ level: "info", who, msg: "Joined this month." }); }
      else {
        const ch = pl.net_pay ? (l.net_pay - pl.net_pay) / pl.net_pay : 0;
        if (Math.abs(ch) >= 0.2) checks.push({ level: "warn", who, msg: `Net pay ${ch > 0 ? "up" : "down"} ${Math.round(Math.abs(ch) * 100)}% on last month (Rs ${X.inr(pl.net_pay)} to Rs ${X.inr(l.net_pay)}).` });
        if (l.tds - pl.tds >= 1000) checks.push({ level: "info", who, msg: `TDS up by Rs ${X.inr(l.tds - pl.tds)}.` });
      }
      diff.push({ emp_code: r.emp_code, name: r.name, prev_gross: pl?.gross_pay ?? null, gross: l.gross_pay, prev_net: pl?.net_pay ?? null, net: l.net_pay,
        prev_deductions: pl?.total_deductions ?? null, deductions: l.total_deductions });
    }
    for (const pl of prev) if (!det.rows.some((r: any) => r.employee_id === pl.employee_id)) {
      checks.push({ level: "info", who: `${pl.name} (${pl.emp_code})`, msg: "Paid last month but not this month (left or no longer in service)." });
      diff.push({ emp_code: pl.emp_code, name: pl.name, prev_gross: pl.gross_pay, gross: null, prev_net: pl.net_pay, net: null, prev_deductions: pl.total_deductions, deductions: null });
    }
    const order = { error: 0, warn: 1, info: 2 };
    checks.sort((a, c) => order[a.level] - order[c.level]);
    return { month: mon, checks, diff, prev_month: prev.length ? mkey(E.addMonths(mon + "-01", -1)) : null };
  }

  // ================================================================== compliance calendar
  if (p === "/api/compliance/calendar") {
    const [fin, runs, filings] = await Promise.all([finals(), runsAll(), list("filing")]);
    const done = Object.fromEntries(filings.map((f: any) => [f._id, f]));
    const t = today();
    const months = Array.from(new Set([...Object.keys(fin), ...Object.keys(runs)])).sort().slice(-6);
    const items: any[] = [];
    const nextMonthDay = (mon: string, d: number) => { const n = E.addMonths(mon + "-01", 1); return n.slice(0, 8) + String(d).padStart(2, "0"); };
    const monthsBetween = (a: string, b: string) => Math.max(1, E.monthsInclusive(a, b) - (Number(b.slice(8)) < Number(a.slice(8)) ? 1 : 0));
    for (const mon of months) {
      const lines = fin[mon] ? await list("flines", [["month", "==", mon]]) : [];
      const s = (f: (l: any) => number) => lines.reduce((a: number, l: any) => a + f(l), 0);
      const ml = monLabel(mon + "-01");
      const tdsDue = mon.endsWith("-03") ? mon.slice(0, 4) + "-04-30" : nextMonthDay(mon, 7);
      const ob = [
        { key: `TDS_${mon}`, what: `Deposit TDS deducted in ${ml}`, law: "Income-tax Act 2025 (rules 2026): by 7th of next month; March by 30 April",
          due: tdsDue, amount: s((l) => Number(l.tds)), penalty: "interest 1.5% a month or part from deduction to payment (s.398)", rate: "tds" },
        { key: `PF_${mon}`, what: `Pay PF and file ECR for ${ml}`, law: "Code on Social Security 2020 / EPF scheme: by 15th of next month",
          due: nextMonthDay(mon, 15), amount: s((l) => Number(l.pf_employee) + Number(l.pf_employer)), penalty: "interest 12% a year, plus penal damages", rate: "pf" },
        { key: `ESI_${mon}`, what: `Pay ESI contribution for ${ml}`, law: "Code on Social Security 2020 / ESI: by 15th of next month",
          due: nextMonthDay(mon, 15), amount: s((l) => Number(l.esi_employee) + Number(l.esi_employer)), penalty: "interest 12% a year, plus damages", rate: "esi" },
      ];
      for (const o of ob) if (o.amount > 0 || !fin[mon]) items.push({ ...o, month: mon, finalised: !!fin[mon] });
      if (mon.endsWith("-09") || mon.endsWith("-03")) {
        const hs = mkey(E.halfYearStart(mon + "-01"));
        let pt = 0;
        for (const x of Object.keys(fin).filter((k) => k >= hs && k <= mon)) pt += (await list("flines", [["month", "==", x]])).reduce((a: number, l: any) => a + Number(l.pt), 0);
        items.push({ key: `PT_${mon}`, what: `Pay professional tax for the half-year ending ${ml}`, law: "Greater Chennai Corporation: by 30 Sep / 31 Mar",
          due: E.monthEnd(mon + "-01"), amount: pt, penalty: "interest / penalty as levied by the Corporation", rate: "pt", month: mon, finalised: !!fin[mon] });
      }
      if (["-06", "-09", "-12", "-03"].some((x) => mon.endsWith(x))) {
        const y = Number(mon.slice(0, 4));
        const due = mon.endsWith("-06") ? `${y}-07-31` : mon.endsWith("-09") ? `${y}-10-31` : mon.endsWith("-12") ? `${y + 1}-01-31` : `${y}-05-31`;
        const q_ = { "06": "Q1", "09": "Q2", "12": "Q3", "03": "Q4" }[mon.slice(5)];
        items.push({ key: `TDSRET_${mon}`, what: `File quarterly TDS statements for ${q_} (Form 138 salary, Form 140 others)`, law: "Income-tax Act 2025 s.397(3)(b)",
          due, amount: 0, penalty: "fee Rs 200 a day, up to the TDS amount (s.427)", rate: "ret", month: mon, finalised: !!fin[mon] });
        if (mon.endsWith("-03")) items.push({ key: `F130_${mon}`, what: `Issue Form 130 (earlier Form 16) to employees for tax year ${E.fyLabel(mon + "-01")}`,
          law: "Generated from TRACES after the Q4 Form 138 is filed", due: `${y}-06-15`, amount: 0, penalty: "penalty for each day of delay", rate: "", month: mon, finalised: !!fin[mon] });
      }
    }
    for (const it of items) {
      const f = done[it.key];
      const imp = fin[it.month]?.imported && !f;
      it.status = f || imp ? "DONE" : it.due < t ? "OVERDUE" : "DUE";
      it.filed = f || (imp ? { paid_on: null, reference: "Handled before the app (imported month)" } : null);
      const end = f?.paid_on || t;
      let est = 0;
      if (imp) { it.penalty_estimate = 0; continue; }
      if (end > it.due && it.amount > 0) {
        if (it.rate === "tds") est = Math.round(it.amount * 0.015 * monthsBetween(E.monthEnd(it.month + "-01"), end));
        if (it.rate === "pf" || it.rate === "esi") est = Math.round((it.amount * 0.12 * ((Date.parse(end) - Date.parse(it.due)) / 86400000)) / 365);
      }
      if (it.rate === "ret" && end > it.due) est = Math.round(200 * ((Date.parse(end) - Date.parse(it.due)) / 86400000));
      it.penalty_estimate = est;
    }
    items.sort((a, c) => (a.due < c.due ? -1 : 1));
    return { today: t, items };
  }
  if (p === "/api/compliance/filings" && method === "POST") {
    requireAdmin();
    const key = String(b.key || "");
    if (!/^[A-Z0-9]+_\d{4}-\d{2}$/.test(key)) throw err(422, "Unknown obligation.");
    if (b.undo) { await delDoc(`filing/${key}`); await audit("delete", "filing", key, {}); return { ok: true }; }
    if (!b.paid_on) throw fieldsErr({ paid_on: "Enter the date it was paid or filed." });
    const doc = { paid_on: b.paid_on, reference: String(b.reference || "").slice(0, 80), amount: num(b.amount), by: me().id, at: nowIso() };
    await setDoc(`filing/${key}`, doc);
    await audit("record", "filing", key, doc);
    return { ok: true };
  }

  // ================================================================== full and final settlement
  if (p === "/api/fnf" && method === "GET") return (await list("fnf")).sort((a: any, c: any) => (a.saved_at < c.saved_at ? 1 : -1));
  if ((p === "/api/fnf/preview" || p === "/api/fnf") && method === "POST") {
    if (p === "/api/fnf") requireAdmin(); else requireWrite();
    const s = await fnfCompute(b);
    if (p === "/api/fnf/preview") return s;
    await assertNoFinalizedFrom(s.last_day, "Recording this exit");
    const e = await getEmp(b.employee_id);
    await updateDoc(`emp/${b.employee_id}`, { dol: s.last_day });
    const id = `${b.employee_id}`;
    await setDoc(`fnf/${id}`, { ...s, saved_at: nowIso(), saved_by: me().id });
    await audit("exit", "employee", b.employee_id, { last_day: s.last_day, net: s.net, reason: s.reason, previous_dol: e.dol || null });
    return s;
  }
  if ((m = R(/^\/fnf\/([^/]+)\/statement\.pdf$/))) {
    const s = await getDoc(`fnf/${m[1]}`);
    if (!s) throw err(404, "No saved settlement for this person.");
    await saveFile(`Full_and_Final_${s.emp_code}.pdf`, await C.fnfPdf((await loadSettings()).company, s));
    return "";
  }

  // ================================================================== arrears on a back-dated revision
  if ((p === "/api/arrears/preview" || p === "/api/arrears/apply") && method === "POST") {
    if (p === "/api/arrears/apply") requireAdmin(); else requireWrite();
    const a = await arrearsCompute(b);
    if (p === "/api/arrears/preview") return a;
    const run = await getDoc(`runs/${a.pay_month}`);
    if (!run) throw err(409, `Start the ${monLabel(a.pay_month + "-01")} payroll first: the arrears are paid in that month.`);
    if (await getDoc(`final/${a.pay_month}`)) throw err(409, `${monLabel(a.pay_month + "-01")} is finalised.`);
    const revDoc = (await getDoc(`rev/${b.employee_id}`)) || { list: [] };
    const effNow = a.pay_month + "-01";
    revDoc.list = (revDoc.list || []).filter((r: any) => r.effective_from !== effNow);
    revDoc.list.push({ id: newId(), effective_from: effNow, monthly_ctc: a.new_ctc, reason: `Revision effective ${fmtD(a.effective_from)}; arrears for ${a.months.length} month(s) paid in ${monLabel(effNow)}`, created_at: nowIso(), created_by: me().id });
    await setDoc(`rev/${b.employee_id}`, revDoc);
    const inputs = run.inputs || {};
    const cur = inputs[b.employee_id] || {};
    inputs[b.employee_id] = { ...cur, arrears: r0(num(cur.arrears) + a.total), arrears_pf: a.pf_base > 0, arrears_esi: a.esi_applies, arrears_pt: true,
      arrears_pf_base: r0(num(cur.arrears_pf_base) + a.pf_base), remarks: [cur.remarks, `Arrears ${fmtD(a.effective_from)} onwards`].filter(Boolean).join("; ") };
    await updateDoc(`runs/${a.pay_month}`, { inputs });
    await setDoc(`arrears/${b.employee_id}_${a.pay_month}`, { ...a, applied_at: nowIso(), applied_by: me().id });
    await audit("arrears", "employee", b.employee_id, { effective_from: a.effective_from, new_ctc: a.new_ctc, total: a.total, pay_month: a.pay_month });
    return a;
  }

  // ================================================================== bulk tools
  if (p === "/api/employees/import.csv") {
    await saveFile("employee_import_template.csv", IMPORT_COLS.join(",") + "\nE101,Asha Kumar,EMPLOYEE,2027-01-04,Accounts Executive,Finance,asha@example.com,9876543210,ABCPK1234F,,,HDFC Bank,50100123456789,HDFC0001234,20000,Y,,\n");
    return "";
  }
  if (p === "/api/employees/import") {
    requireWrite();
    const text = (await (opts.form!.get("file") as File).text()).replace(/^\uFEFF/, "");
    const commit = opts.form!.get("commit") === "1";
    const rows = csvRows(text);
    if (rows.length < 2) throw err(422, "The file has no rows under the header.");
    const head = rows[0].map((h) => h.trim().toLowerCase());
    if (!head.includes("emp_code") || !head.includes("name")) throw err(422, "The header must include at least emp_code and name. Download the template.");
    const existing = new Set((await employees()).map((e) => e.emp_code));
    const seen = new Set<string>();
    const out: any[] = [];
    for (const [i, r] of rows.slice(1).entries()) {
      if (!r.some((x) => x.trim())) continue;
      const b: any = {};
      head.forEach((h, j) => { if (IMPORT_COLS.includes(h)) b[h] = (r[j] || "").trim() || null; });
      b.category = (b.category || "EMPLOYEE").toUpperCase();
      b.pf_member = b.pf_member ? /^(y|yes|true|1)$/i.test(b.pf_member) : b.category === "EMPLOYEE" ? false : null;
      if (b.tds_rate !== null && b.tds_rate !== undefined) b.tds_rate = Number(b.tds_rate);
      const row = { row: i + 2, emp_code: String(b.emp_code || "").toUpperCase(), name: b.name, problems: [] as string[] };
      try {
        const c = structuredClone(b);
        cleanEmp(c, isAdmin());
        if (!(Number(c.monthly_ctc) > 0)) row.problems.push("monthly_ctc: enter the monthly CTC / fee / stipend");
        if (existing.has(c.emp_code)) row.problems.push("emp_code: already used");
        if (seen.has(c.emp_code)) row.problems.push("emp_code: repeated in this file");
        seen.add(c.emp_code);
      } catch (ex: any) {
        if (ex?.fields) for (const [k, v] of Object.entries(ex.fields)) row.problems.push(`${k}: ${v}`);
        else row.problems.push(ex?.message || "invalid");
      }
      out.push({ ...row, data: b });
    }
    const bad = out.filter((x) => x.problems.length);
    if (!commit || bad.length) return { rows: out.map(({ data, ...x }) => x), ok: out.length - bad.length, bad: bad.length, committed: false };
    for (const x of out) await handle("/api/employees", { method: "POST", body: x.data });
    await audit("import", "employee", null, { count: out.length });
    return { rows: out.map(({ data, ...x }) => x), ok: out.length, bad: 0, committed: true };
  }
  if (p === "/api/revisions/bulk" && method === "POST") {
    requireAdmin();
    const eff = String(b.effective_from || "");
    if (!/^\d{4}-\d{2}-01$/.test(eff)) throw fieldsErr({ effective_from: "Revisions start on the 1st of a month." });
    if (!String(b.reason || "").trim()) throw fieldsErr({ reason: "Give a reason (for example, Annual increment 2027)." });
    const rows: any[] = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) throw err(422, "Choose at least one person.");
    const [emps, revs] = await Promise.all([employees(), revisionsMap()]);
    const plan = rows.map((r) => {
      const e = emps.find((x) => x._id === r.employee_id);
      if (!e) throw err(404, "An employee in the list no longer exists.");
      const cur = ctcOn(e, revs[e._id], eff) ?? Number(e.joining_ctc);
      const next = r.monthly_ctc ? r0(num(r.monthly_ctc)) : r0(cur * (1 + num(r.percent ?? b.percent) / 100));
      return { employee_id: e._id, emp_code: e.emp_code, name: e.name, current: cur, revised: next };
    });
    for (const x of plan) if (!(x.revised > 0)) throw err(422, `${x.name}: revised CTC must be more than zero.`);
    if (!b.commit) return { plan };
    await assertNoFinalizedFrom(eff, "Applying these revisions");
    for (const x of plan) await handle(`/api/employees/${x.employee_id}/revisions`, { method: "POST", body: { effective_from: eff, monthly_ctc: x.revised, reason: b.reason } });
    await audit("bulk_revision", "employee", null, { effective_from: eff, count: plan.length, reason: b.reason });
    return { plan, committed: true };
  }
  if (p === "/api/probation/bulk-confirm" && method === "POST") {
    requireAdmin();
    const ids: string[] = Array.isArray(b.employee_ids) ? b.employee_ids : [];
    if (!ids.length) throw err(422, "Choose at least one person.");
    const done: string[] = [], failed: string[] = [];
    for (const id of ids) {
      try { await handle(`/api/employees/${id}/probation`, { method: "POST", body: { decision: "UNCHANGED", remarks: b.remarks || "Confirmed on completing probation" } }); done.push(id); }
      catch (ex: any) { failed.push(`${(await getDoc(`emp/${id}`))?.name || id}: ${ex?.message || "failed"}`); }
    }
    return { confirmed: done.length, failed };
  }

  // ================================================================== payslips as separate files, audit export
  if ((m = R(/^\/payroll\/runs\/([^/]+)\/payslips\.zip$/))) {
    const mon = m[1];
    const det = await runDetail(mon);
    if (det.run.status !== "FINALIZED") throw err(409, "Individual payslips are made for finalised months.");
    const [settings, cats, emps] = await Promise.all([loadSettings(), loadCategories(), employees()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    const zip = new (await import("jszip")).default();
    for (const r of det.rows) zip.file(`Payslip_${mon}_${r.emp_code}_${String(r.name).replace(/[^A-Za-z0-9]+/g, "_")}.pdf`, await X.pdfPayslips(mon, [r], settings.company, false, catRules(cats), byId));
    await saveFile(`Payslips_${mon}.zip`, await zip.generateAsync({ type: "blob" }));
    await audit("export", "payroll_run", mon, { kind: "payslips.zip" });
    return "";
  }
  if (p === "/api/audit.csv" || p === "/api/audit.pdf") {
    requireAdmin();
    const rows = (await list("audit")).sort((a: any, c: any) => (a.ts < c.ts ? 1 : -1));
    const names = await profiles(Array.from(new Set(rows.map((r: any) => r.user))));
    const data = rows.map((a: any) => [a.ts.replace("T", " ").slice(0, 19), names[a.user] || a.user, a.action, a.entity, a.entity_id || "", JSON.stringify(a.detail || {})]);
    if (p.endsWith(".csv")) {
      const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      await saveFile(`Audit_Log_${today()}.csv`, "\uFEFF" + [["Time (UTC)", "User", "Action", "Record", "Record id", "Details"], ...data].map((r) => r.map((v) => esc(String(v))).join(",")).join("\n"));
    } else {
      const { doc, autoTable } = await X.pdfDoc(true);
      X.heading(doc, (await loadSettings()).company, `Audit log to ${fmtD(today())}`, 10);
      autoTable(doc, { head: [["Time (UTC)", "User", "Action", "Record", "Details"]], body: data.map((r) => [r[0], r[1], r[2], `${r[3]} ${r[4]}`, r[5].slice(0, 300)]),
        startY: 33, margin: { left: 10, right: 10 }, styles: { font: "Inter", fontSize: 6.5, cellPadding: 1.2 }, headStyles: { fillColor: [13, 27, 42], textColor: 255 },
        columnStyles: { 4: { cellWidth: 140 } } });
      X.footer(doc, false);
      await saveFile(`Audit_Log_${today()}.pdf`, doc.output("blob"));
    }
    return "";
  }

  // ================================================================== expense claims
  if (p === "/api/claims" && method === "GET") {
    const [claims, emps, fin] = await Promise.all([list("exp"), employees(), finals()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    return claims.map((c: any) => ({ id: c._id, ...c, emp_code: byId[c.employee_id]?.emp_code || "?", name: byId[c.employee_id]?.name || "(deleted)",
      paid: c.status === "APPROVED" && !!fin[c.pay_month] })).sort((a: any, c: any) => (a.submitted_at < c.submitted_at ? 1 : -1));
  }
  if (p === "/api/claims" && method === "POST") {
    requireAdmin();
    await getEmp(b.employee_id);
    const c = validClaim(b, (await loadSettings()).claims);
    const id = newId();
    await setDoc(`exp/${id}`, { ...c, employee_id: b.employee_id, status: "PENDING", submitted_at: nowIso(), submitted_by: me().id, has_receipt: !!b.receipt });
    if (b.receipt) await setDoc(`rcpt/${id}`, fileDoc(b.receipt, 3072, S.OFFICE_TYPES));
    await audit("create", "claim", id, { employee_id: b.employee_id, amount: c.amount });
    return { ok: true, id };
  }
  if ((m = R(/^\/claims\/([^/]+)$/)) && method === "PUT") {
    requireAdmin();
    const c = await getDoc(`exp/${m[1]}`);
    if (!c) throw err(404, "Claim not found.");
    if (c.status === "APPROVED" && (await getDoc(`final/${c.pay_month}`))) throw err(409, `This claim was paid in ${monLabel(c.pay_month + "-01")}, which is finalised. Reopen that month to change it.`);
    const v = validClaim({ ...c, ...b }, (await loadSettings()).claims);
    const next: any = { ...c, ...v };
    if (c.status === "APPROVED" && b.approved_amount !== undefined && b.approved_amount !== "") next.approved_amount = r0(num(b.approved_amount));
    if (b.receipt) { await setDoc(`rcpt/${m[1]}`, fileDoc(b.receipt, 3072, S.OFFICE_TYPES)); next.has_receipt = true; }
    await setDoc(`exp/${m[1]}`, next);
    await audit("update", "claim", m[1], { old: { date: c.date, amount: c.amount, category: c.category, description: c.description, approved_amount: c.approved_amount ?? null },
      new: { date: next.date, amount: next.amount, category: next.category, description: next.description, approved_amount: next.approved_amount ?? null } });
    return { ok: true };
  }
  if ((m = R(/^\/claims\/([^/]+)\/decide$/)) && method === "POST") {
    requireAdmin();
    const c = await getDoc(`exp/${m[1]}`);
    if (!c) throw err(404, "Claim not found.");
    if (b.decision === "UNDO") {
      if (c.status === "APPROVED" && (await getDoc(`final/${c.pay_month}`))) throw err(409, "This claim was paid in a finalised month.");
      await updateDoc(`exp/${m[1]}`, { status: "PENDING", pay_month: null, approved_amount: null, decided_by: null, decided_at: null, decision_note: "" });
      await audit("undo", "claim", m[1], {});
      return { ok: true };
    }
    if (c.status !== "PENDING") throw err(409, "This claim has already been decided.");
    if (b.decision === "REJECT") {
      if (String(b.note || "").trim().length < 3) throw fieldsErr({ note: "Say why it is rejected." });
      await updateDoc(`exp/${m[1]}`, { status: "REJECTED", decided_by: me().id, decided_at: nowIso(), decision_note: b.note });
    } else if (b.decision === "APPROVE") {
      const amt = b.approved_amount === undefined || b.approved_amount === "" ? Number(c.amount) : r0(num(b.approved_amount));
      if (!(amt > 0)) throw fieldsErr({ approved_amount: "Approve an amount above zero." });
      const pm = await currentWorkMonth();
      if (await getDoc(`final/${pm}`)) throw err(409, `${monLabel(pm + "-01")} is finalised; start the next month first.`);
      await updateDoc(`exp/${m[1]}`, { status: "APPROVED", approved_amount: amt, pay_month: pm, decided_by: me().id, decided_at: nowIso(), decision_note: b.note || "" });
    } else throw err(422, "Decision must be APPROVE or REJECT.");
    await audit("decide", "claim", m[1], { decision: b.decision, approved_amount: b.approved_amount });
    return { ok: true };
  }
  if ((m = R(/^\/claims\/([^/]+)\/receipt$/))) {
    const r = await getDoc(`rcpt/${m[1]}`);
    if (!r) throw err(404, "No receipt was attached.");
    await saveFile(r.name, b64Blob(r.b64, r.type));
    return "";
  }

  // ================================================================== overtime
  if (p === "/api/overtime" && method === "GET") {
    const mon = mkey(q.get("month") || today());
    const [settings, emps, att, ots] = await Promise.all([loadSettings(), employees(), list("att", [["month", "==", mon]]), list("ot", [["month", "==", mon]])]);
    const OT = settings.overtime, base = attendanceRules(settings);
    const shifts = settings.shifts || [];
    const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const out: any[] = [];
    for (const a of att) {
      const e = emps.find((x) => x._id === a.emp_id);
      if (!e || e.category !== "EMPLOYEE") continue;
      const sh = shifts.find((x: any) => x.id === e.shift_id);
      const end = mins(sh?.end || base.work_end);
      for (const [dd, r] of Object.entries<any>(a.days || {})) {
        if (!r.o || !r.i) continue;
        const extra = mins(r.o) - end;
        const day = `${mon}-${dd}`;
        const rec = ots.find((o: any) => o.employee_id === e._id && o.day === day);
        if (extra < num(OT.min_minutes, 30) && !rec) continue;
        out.push({ employee_id: e._id, emp_code: e.emp_code, name: e.name, day, in_time: r.i, out_time: r.o, shift_end: sh?.end || base.work_end,
          extra_minutes: Math.max(0, extra), status: rec?.status || "PENDING", approved_minutes: rec?.minutes ?? null, note: rec?.note || "" });
      }
    }
    return { enabled: !!OT.enabled, rule: OT, rows: out.sort((x, y) => (x.day + x.emp_code < y.day + y.emp_code ? -1 : 1)) };
  }
  if (p === "/api/overtime/decide" && method === "POST") {
    requireAdmin();
    const day = String(b.day || "");
    await assertUnlocked(day, "Approving overtime");
    await getEmp(b.employee_id);
    const id = `${mkey(day)}__${b.employee_id}__${day.slice(8)}`;
    if (b.decision === "UNDO") { await delDoc(`ot/${id}`); await audit("undo", "overtime", b.employee_id, { day }); return { ok: true }; }
    const minutes = Math.round(num(b.minutes));
    if (b.decision === "APPROVE" && !(minutes > 0 && minutes <= 24 * 60)) throw fieldsErr({ minutes: "Approve between 1 minute and 24 hours." });
    if (!["APPROVE", "REJECT"].includes(b.decision)) throw err(422, "Decision must be APPROVE or REJECT.");
    await setDoc(`ot/${id}`, { employee_id: b.employee_id, day, month: mkey(day), minutes: b.decision === "APPROVE" ? minutes : 0,
      status: b.decision === "APPROVE" ? "APPROVED" : "REJECTED", note: b.note || "", by: me().id, at: nowIso() });
    await audit("decide", "overtime", b.employee_id, { day, decision: b.decision, minutes });
    return { ok: true };
  }

  // ================================================================== leave requests, team calendar
  if (p === "/api/leave/requests" && method === "GET") {
    const [reqs, emps] = await Promise.all([list("lreq"), employees()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    return reqs.map((r: any) => ({ id: r._id, ...r, emp_code: byId[r.employee_id]?.emp_code || "?", name: byId[r.employee_id]?.name || "(deleted)" }))
      .sort((a: any, c: any) => (a.applied_at < c.applied_at ? 1 : -1));
  }
  if (p === "/api/leave/requests" && method === "POST") {
    requireWrite();
    await getEmp(b.employee_id);
    const r = validLeave(b);
    const id = newId();
    await setDoc(`lreq/${id}`, { ...r, employee_id: b.employee_id, status: "PENDING", applied_at: nowIso(), applied_by: me().id });
    if (b.approve) await handle(`/api/leave/requests/${id}/decide`, { method: "POST", body: { decision: "APPROVE" } });
    return { ok: true, id };
  }
  if ((m = R(/^\/leave\/requests\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const r = await getDoc(`lreq/${m[1]}`);
    if (!r) throw err(404, "Request not found.");
    const v = validLeave({ ...r, ...b });
    const wasApproved = r.status === "APPROVED";
    if (wasApproved) await handle(`/api/leave/requests/${m[1]}/decide`, { method: "POST", body: { decision: "CANCEL" } });
    await setDoc(`lreq/${m[1]}`, { ...r, ...v, status: wasApproved ? "PENDING" : r.status, edited_at: nowIso(), edited_by: me().id });
    if (wasApproved) await handle(`/api/leave/requests/${m[1]}/decide`, { method: "POST", body: { decision: "APPROVE" } });
    await audit("update", "leave_request", m[1], { old: { from: r.from, to: r.to, half_day: r.half_day, reason: r.reason }, new: v });
    return { ok: true };
  }
  if ((m = R(/^\/leave\/requests\/([^/]+)\/decide$/)) && method === "POST") {
    requireWrite();
    const r = await getDoc(`lreq/${m[1]}`);
    if (!r) throw err(404, "Request not found.");
    if (r.status !== "PENDING" && b.decision !== "CANCEL") throw err(409, "This request has already been decided.");
    const [settings, holidays] = await Promise.all([loadSettings(), loadHolidays()]);
    const offs: number[] = attendanceRules(settings).weekly_offs;
    const days: string[] = [];
    for (let d = r.from; d <= r.to; d = E.addDays(d, 1)) if (!offs.includes(E.weekday(d)) && !holidays[d]) days.push(d);
    if (b.decision === "APPROVE") {
      for (const d of days) await assertUnlocked(d, "Approving this leave");
      for (const d of days) {
        const gid = `${mkey(d)}__${r.employee_id}`;
        const cur = (await getDoc(`att/${gid}`)) || { month: mkey(d), emp_id: r.employee_id, days: {} };
        const dd = d.slice(8);
        const prev = cur.days[dd] || {};
        cur.days[dd] = { ...prev, s: r.half_day ? "HALF_LEAVE" : "LEAVE", n: `Leave request ${m[1]}`, src: "LEAVE_REQUEST", ps: prev.src === "LEAVE_REQUEST" ? prev.ps : prev.src || null, pst: prev.src === "LEAVE_REQUEST" ? prev.pst : prev.s || null };
        await setDoc(`att/${gid}`, cur);
      }
      await updateDoc(`lreq/${m[1]}`, { status: "APPROVED", days: days.length * (r.half_day ? 0.5 : 1), decided_by: me().id, decided_at: nowIso() });
    } else if (b.decision === "REJECT") {
      await updateDoc(`lreq/${m[1]}`, { status: "REJECTED", decided_by: me().id, decided_at: nowIso(), decision_note: b.note || "" });
    } else if (b.decision === "CANCEL") {
      if (r.status === "APPROVED") {
        for (const d of days) await assertUnlocked(d, "Cancelling this leave");
        for (const d of days) {
          const gid = `${mkey(d)}__${r.employee_id}`;
          const cur = await getDoc(`att/${gid}`);
          const dd = d.slice(8);
          if (cur?.days?.[dd]?.src === "LEAVE_REQUEST") {
            const { s: _s, n: _n, src: _src, ps, pst, ...rest } = cur.days[dd];
            if (rest.i || rest.o || pst) cur.days[dd] = { ...rest, s: pst || null, n: "", src: ps || "MANUAL" }; else delete cur.days[dd];
            await setDoc(`att/${gid}`, cur);
          }
        }
      }
      await updateDoc(`lreq/${m[1]}`, { status: "CANCELLED", decided_by: me().id, decided_at: nowIso() });
    } else throw err(422, "Decision must be APPROVE, REJECT or CANCEL.");
    await audit("decide", "leave_request", m[1], { decision: b.decision, employee_id: r.employee_id });
    return { ok: true };
  }
  if (p === "/api/calendar") {
    const mon = mkey(q.get("month") || today());
    const [emps, att, holidays, settings, reqs] = await Promise.all([employees(), list("att", [["month", "==", mon]]), loadHolidays(), loadSettings(), list("lreq")]);
    const ms = mon + "-01", me_ = E.monthEnd(ms);
    const people = emps.filter((e) => inService(e, ms, me_) && e.category !== "PARTNER").sort((a, c) => (a.emp_code < c.emp_code ? -1 : 1)).map((e) => {
      const a = att.find((x: any) => x.emp_id === e._id);
      const days: Record<string, string> = {};
      for (const [dd, r] of Object.entries<any>(a?.days || {})) days[dd] = r.s || (r.i && r.o ? "PRESENT" : r.i || r.o ? "PUNCH" : "");
      for (const lr of reqs.filter((x: any) => x.employee_id === e._id && x.status === "PENDING"))
        for (let d = lr.from; d <= lr.to; d = E.addDays(d, 1)) if (mkey(d) === mon && !days[d.slice(8)]) days[d.slice(8)] = "PENDING_LEAVE";
      return { employee_id: e._id, emp_code: e.emp_code, name: e.name, days };
    });
    return { month: mon, days: E.daysInMonth(ms), weekly_offs: attendanceRules(settings).weekly_offs, holidays, people };
  }

  // ================================================================== notices
  if (p === "/api/notices" && method === "GET") return (await list("notice")).sort((a: any, c: any) => (a.published_at < c.published_at ? 1 : -1)).map((n: any) => ({ id: n._id, ...n }));
  if (p === "/api/notices" && method === "POST") {
    requireWrite();
    const title = String(b.title || "").trim().slice(0, 120), body = String(b.body || "").trim().slice(0, 5000);
    if (!title) throw fieldsErr({ title: "Give the notice a title." });
    if (!body) throw fieldsErr({ body: "Write the notice." });
    const id = newId();
    await setDoc(`notice/${id}`, { title, body, pinned: !!b.pinned, expires_on: b.expires_on || null, published_at: nowIso(), by: me().id, by_name: me().name });
    await audit("publish", "notice", id, { title });
    return { ok: true };
  }
  if ((m = R(/^\/notices\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const n = await getDoc(`notice/${m[1]}`);
    if (!n) throw err(404, "Notice not found.");
    const title = String(b.title ?? n.title).trim().slice(0, 120), body = String(b.body ?? n.body).trim().slice(0, 5000);
    if (!title || !body) throw fieldsErr({ ...(title ? {} : { title: "Give the notice a title." }), ...(body ? {} : { body: "Write the notice." }) });
    await setDoc(`notice/${m[1]}`, { ...n, title, body, pinned: b.pinned ?? n.pinned, expires_on: b.expires_on === undefined ? n.expires_on : b.expires_on || null, edited_at: nowIso() });
    await audit("update", "notice", m[1], { title });
    return { ok: true };
  }
  if ((m = R(/^\/notices\/([^/]+)$/)) && method === "DELETE") { requireWrite(); await delDoc(`notice/${m[1]}`); await audit("delete", "notice", m[1]); return { ok: true }; }

  // ================================================================== employee documents
  if (p === "/api/documents" && method === "GET") {
    const eid = q.get("employee_id");
    return (await list("edoc", eid ? [["employee_id", "==", eid]] : [])).sort((a: any, c: any) => (a.uploaded_at < c.uploaded_at ? 1 : -1)).map((d: any) => ({ id: d._id, ...d }));
  }
  if (p === "/api/documents" && method === "POST") {
    requireWrite();
    await getEmp(b.employee_id);
    const f = fileDoc(b.file, 3072, S.OFFICE_TYPES);
    const id = newId();
    await setDoc(`edocdata/${id}`, { b64: f.b64 });
    await setDoc(`edoc/${id}`, { employee_id: b.employee_id, title: String(b.title || f.name).slice(0, 120), name: f.name, type: f.type, size: f.size,
      visible_to_employee: b.visible_to_employee !== false, uploaded_at: nowIso(), uploaded_by: me().id, uploaded_by_name: me().name, source: "OFFICE" });
    await audit("upload", "document", id, { employee_id: b.employee_id, name: f.name });
    return { ok: true };
  }
  if ((m = R(/^\/documents\/([^/]+)$/)) && method === "GET") {
    const [d, data] = await Promise.all([getDoc(`edoc/${m[1]}`), getDoc(`edocdata/${m[1]}`)]);
    if (!d || !data) throw err(404, "Document not found.");
    await saveFile(d.name, b64Blob(data.b64, d.type));
    return "";
  }
  if ((m = R(/^\/documents\/([^/]+)$/)) && method === "PUT") {
    requireWrite();
    const d = await getDoc(`edoc/${m[1]}`);
    if (!d) throw err(404, "Document not found.");
    await updateDoc(`edoc/${m[1]}`, { title: String(b.title ?? d.title).slice(0, 120), visible_to_employee: b.visible_to_employee ?? d.visible_to_employee });
    await audit("update", "document", m[1], { title: b.title, visible_to_employee: b.visible_to_employee });
    return { ok: true };
  }
  if ((m = R(/^\/documents\/([^/]+)$/)) && method === "DELETE") {
    requireAdmin(); await delDoc(`edoc/${m[1]}`); await delDoc(`edocdata/${m[1]}`); await audit("delete", "document", m[1]); return { ok: true };
  }

  // ================================================================== letters with QR verification
  if (p === "/api/letters" && method === "GET") {
    const eid = q.get("employee_id");
    return (await list("letter", eid ? [["employee_id", "==", eid]] : [])).sort((a: any, c: any) => (a.issued_at < c.issued_at ? 1 : -1)).map((l: any) => ({ id: l._id, ...l }));
  }
  if (p === "/api/letters/draft" && method === "POST") {
    requireAdmin();
    const ctx = await letterContext(b.employee_id, b);
    const base = L.draftLetter(b.type, ctx);
    const custom = ctx.settings.letter_templates?.[b.type];
    if (custom?.body) {
      const body = L.fillTemplate(custom.body, ctx), subject = custom.subject ? L.fillTemplate(custom.subject, ctx) : base.subject;
      return { ...base, body, subject, placeholders: L.hasPlaceholders(body), custom: true };
    }
    return base;
  }
  if (p === "/api/letters/template" && method === "GET") {
    requireAdmin();
    const s_ = await loadSettings();
    const t = s_.letter_templates?.[q.get("type") || ""];
    return { custom: !!t?.body, subject: t?.subject || "", body: t?.body || "", tokens: L.TOKENS };
  }
  if (p === "/api/letters" && method === "POST") {
    requireAdmin();
    const e = await getEmp(b.employee_id);
    if (!L.LETTER_TYPES[b.type]) throw err(422, "Unknown letter type.");
    const body = String(b.body || "").trim();
    if (body.length < 40) throw fieldsErr({ body: "The letter text is too short." });
    if (L.hasPlaceholders(body) && !b.allow_placeholders) throw fieldsErr({ body: "Replace the text in [square brackets] before issuing, or confirm you want to issue it as it is." });
    if (!String(b.signatory || "").trim()) throw fieldsErr({ signatory: "Enter who signs the letter." });
    const id = randomToken(16);
    const all = await list("letter");
    const yr = today().slice(0, 4);
    const ref = `SVTVP/HR/${L.LETTER_TYPES[b.type].code}/${yr}/${String(all.filter((l: any) => String(l.ref_no || "").includes(`/${yr}/`)).length + 1).padStart(3, "0")}`;
    const doc = { employee_id: e._id, emp_code: e.emp_code, name: e.name, type: b.type, title: L.LETTER_TYPES[b.type].title, subject: String(b.subject || L.LETTER_TYPES[b.type].title).slice(0, 160),
      body, ref_no: ref, letter_date: b.letter_date || today(), issued_at: nowIso(), issued_by: me().id, issued_by_name: me().name,
      signatory: String(b.signatory || "").slice(0, 80), signatory_title: String(b.signatory_title || "").slice(0, 80), status: "ISSUED", visible_to_employee: b.visible_to_employee !== false };
    await setDoc(`letter/${id}`, doc);
    await audit("issue", "letter", id, { employee_id: e._id, type: b.type, ref_no: ref, replaces: b.replaces || null });
    if (b.replaces) {
      const old = await getDoc(`letter/${b.replaces}`);
      if (old && old.status === "ISSUED") await updateDoc(`letter/${b.replaces}`, { status: "REVOKED", revoked_at: nowIso(), revoked_by: me().id, revoke_reason: `Replaced by ${ref}`, replaced_by: id });
    }
    return { id, ...doc };
  }
  if ((m = R(/^\/letters\/([^/]+)\/pdf$/))) {
    const l = await getDoc(`letter/${m[1]}`);
    if (!l) throw err(404, "Letter not found.");
    const settings = await loadSettings();
    await saveFile(`${l.title.replace(/[^A-Za-z]+/g, "_")}_${l.emp_code}.pdf`, await L.letterPdf(settings.company, l, `${location.origin}/?verify=${m[1]}`));
    return "";
  }
  if ((m = R(/^\/letters\/([^/]+)\/revoke$/)) && method === "POST") {
    requireAdmin();
    if (String(b.reason || "").trim().length < 5) throw fieldsErr({ reason: "Give a reason (at least 5 characters)." });
    await updateDoc(`letter/${m[1]}`, { status: "REVOKED", revoked_at: nowIso(), revoked_by: me().id, revoke_reason: b.reason });
    await audit("revoke", "letter", m[1], { reason: b.reason });
    return { ok: true };
  }

  // ================================================================== portal: tax declarations submitted by employees
  if (p === "/api/tax/submissions" && method === "GET") {
    const [subs, emps] = await Promise.all([list("taxsub"), employees()]);
    const byId = Object.fromEntries(emps.map((e) => [e._id, e]));
    return subs.map((s_: any) => ({ id: s_._id, ...s_, emp_code: byId[s_._id]?.emp_code || "?", name: byId[s_._id]?.name || "(deleted)" }));
  }
  if ((m = R(/^\/tax\/submissions\/([^/]+)\/accept$/)) && method === "POST") {
    requireAdmin();
    const s_ = await getDoc(`taxsub/${m[1]}`);
    if (!s_) throw err(404, "Nothing submitted.");
    const e = await getEmp(m[1]);
    await handle(`/api/employees/${m[1]}/tax`, { method: "PUT", body: { tax_regime: s_.regime, tax_decl: s_.decl, ytd_opening: e.ytd_opening || null } });
    await updateDoc(`taxsub/${m[1]}`, { status: "ACCEPTED", accepted_at: nowIso(), accepted_by: me().id });
    return { ok: true };
  }

  // ================================================================== office check-in QR
  if (p === "/api/checkin/rotate" && method === "POST") {
    requireAdmin();
    const cur = (await getDoc("cfg/settings")) || {};
    const code = randomToken(20);
    cur.checkin = { ...(cur.checkin || {}), enabled: true, code, rotated_at: nowIso() };
    await setDoc("cfg/settings", cur);
    await audit("rotate", "checkin_code", null, {});
    return { ok: true };
  }
  if (p === "/api/checkin/poster.pdf") {
    requireAdmin();
    const s_ = await loadSettings();
    if (!s_.checkin?.code) throw err(409, "Turn on check-in first.");
    await saveFile("Office_Check-in_QR.pdf", await L.checkinPoster(s_.company, `${location.origin}/?checkin=${s_.checkin.code}`));
    return "";
  }
  if (p === "/api/portal/users" && method === "GET") {
    requireAdmin();
    if (!isServer()) return { available: false, users: [] };
    return { available: true, users: (await srv<{ users: any[] }>("users")).users.filter((u: any) => u.role === "EMPLOYEE") };
  }
  if (p === "/api/portal/users" && method === "POST") {
    requireAdmin();
    if (!isServer()) throw err(409, "Employee logins work only on payroll.svtvp.in (the hosted version).");
    const e = await getEmp(b.employee_id);
    const email = String(b.email || e.email || "").trim().toLowerCase();
    if (!email) throw fieldsErr({ email: "Enter the employee's email." });
    const r = await srv("users", { body: { email, name: e.name, role: "EMPLOYEE", employee_id: e._id, password: b.password } });
    await audit("portal_access", "employee", e._id, { email });
    return r;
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
    const strip = (x: any) => (x && typeof x === "object" && !Array.isArray(x) && x.logo ? { ...x, logo: "(image)" } : x);
    await audit("update", "setting", key, { old: strip(old), new: strip(b) });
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
  if (key === "shifts") {
    if (!Array.isArray(v) || v.length > 20) bad("shifts must be a list (at most 20)");
    const ids = new Set();
    for (const x of v) {
      if (!x.id || !String(x.name || "").trim()) bad("each shift needs a name");
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(x.start || "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.end || "")) bad(`${x.name}: start and end must be HH:MM`);
      if (x.end <= x.start) bad(`${x.name}: night shifts that cross midnight are not supported yet`);
      if (ids.has(x.id)) bad("duplicate shift"); ids.add(x.id);
    }
  }
  if (key === "overtime") {
    for (const f of ["multiplier", "days_divisor", "hours_per_day", "min_minutes"]) if (f in v) { if (!(Number(v[f]) >= 0)) bad(f); v[f] = Number(v[f]); }
    if ("multiplier" in v && v.multiplier < 1) bad("multiplier must be at least 1");
    if ("days_divisor" in v && !(v.days_divisor >= 1 && v.days_divisor <= 31)) bad("days divisor must be 1 to 31");
    if ("hours_per_day" in v && !(v.hours_per_day >= 1 && v.hours_per_day <= 12)) bad("hours per day must be 1 to 12");
    if ("enabled" in v) v.enabled = !!v.enabled;
  }
  if (key === "checkin") { delete v.code; delete v.rotated_at; if ("enabled" in v) v.enabled = !!v.enabled; }
  if (key === "claims") {
    if ("categories" in v && (!Array.isArray(v.categories) || !v.categories.length || v.categories.some((c: any) => !String(c).trim()))) bad("claim categories");
    if ("max_receipt_kb" in v) { v.max_receipt_kb = Number(v.max_receipt_kb); if (!(v.max_receipt_kb >= 100 && v.max_receipt_kb <= 2048)) bad("receipt size must be 100 to 2048 KB"); }
  }
  if (key === "company" && v.logo) {
    if (!/^data:image\/(png|jpeg);base64,/.test(v.logo)) bad("logo must be a PNG or JPG image");
    if (v.logo.length > 400000) bad("logo is too large; use an image under 300 KB");
  }
  if (key === "payroll" && "probation_months" in v) { if (isNaN(Number(v.probation_months)) || Number(v.probation_months) < 0) bad("probation months"); v.probation_months = Number(v.probation_months); }
}
