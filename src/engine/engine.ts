/**
 * Payroll calculation engine (browser). A line-for-line port of the tested Python engine
 * (backend/app/engine) and cross-checked against it on fixed and randomised cases.
 * Dates are ISO strings "YYYY-MM-DD"; times are "HH:MM"; money is rupees as numbers.
 */

// ------------------------------------------------------------------ rounding
const EPS = 1e-9;
export const r0 = (x: number) => (x < 0 ? -Math.floor(-x + 0.5 + EPS) : Math.floor(x + 0.5 + EPS));
export const ceil0 = (x: number) => Math.ceil(x - EPS);
export const r4 = (x: number) => Math.round(x * 10000 + (x >= 0 ? EPS : -EPS)) / 10000;
const pct = (rate: number, base: number) => (base * rate) / 100;

// ------------------------------------------------------------------ dates
export const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return { y, m, d }; };
export const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export const daysInMonth = (s: string) => { const { y, m } = parse(s); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const monthStart = (s: string) => { const { y, m } = parse(s); return iso(y, m, 1); };
export const monthEnd = (s: string) => { const { y, m } = parse(s); return iso(y, m, daysInMonth(s)); };
export function addMonths(s: string, n: number) {
  const { y, m, d } = parse(s);
  const t = m - 1 + n;
  const ny = y + Math.floor(t / 12), nm = ((t % 12) + 12) % 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return iso(ny, nm, Math.min(d, dim));
}
export function addDays(s: string, n: number) {
  const { y, m, d } = parse(s);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export const weekday = (s: string) => { const { y, m, d } = parse(s); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; }; // Mon=0..Sun=6
export const fyStart = (s: string) => { const { y, m } = parse(s); return iso(m >= 4 ? y : y - 1, 4, 1); };
export const fyEnd = (s: string) => { const { y } = parse(fyStart(s)); return iso(y + 1, 3, 31); };
export const fyLabel = (s: string) => { const y = parse(fyStart(s)).y; return `${y}-${String(y + 1).slice(2)}`; };
export function halfYearStart(s: string) {
  const { y, m } = parse(s);
  if (m >= 4 && m <= 9) return iso(y, 4, 1);
  return iso(m >= 10 ? y : y - 1, 10, 1);
}
export const monthsInclusive = (a: string, b: string) => { const A = parse(a), B = parse(b); return (B.y - A.y) * 12 + (B.m - A.m) + 1; };
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ------------------------------------------------------------------ types
export type PTSlab = { upto: number | null; amount: number };
export type StatConfig = {
  effective_from: string; pf_employee_rate: number; pf_employer_rate: number; pf_wage_ceiling: number;
  esi_employee_rate: number; esi_employer_rate: number; esi_wage_ceiling: number; basic_da_cap: number;
  code_wages_min_pct: number; pt_slabs: PTSlab[]; source_note?: string;
};
export type Flags = { pf: boolean; esi: boolean; pt: boolean };
export type StructureRules = {
  basic_pct: number; basic_basis: "CTC" | "GROSS"; da_pct_of_basic: number; hra_pct_of_basic: number;
  conveyance_fixed: number; other_allowance_fixed: number; esi_base: "GROSS" | "CODE_WAGES";
  component_flags: Record<string, Flags>;
};
export type AttendanceRules = {
  work_start: string; work_end: string; grace_minutes: number; monthly_late_allowance: number; comp_after: string;
  minutes_per_day: number; weekly_offs: number[]; comp_carry: "MONTH" | "FY" | "ALWAYS"; auto_adjust_absence_to_leave: boolean;
};
export type LeaveRules = { annual_days: number; eligibility_months: number; rounding: string; encash_divisor: number; encash_month: number };
export type CategoryRule = { category: string; statutory: boolean; tds: boolean; leave: boolean; attendance: boolean; payslip_title: string };
export type DayRecord = { day: string; in_time?: string | null; out_time?: string | null; status?: string | null; ot_minutes?: number };
export type AdvanceDue = { advance_id: string; balance: number; installment: number };
export type VariableInput = {
  incentive: number | null; conveyance_actual: number | null; arrears: number | null;
  arrears_pf?: boolean | null; arrears_esi?: boolean | null; arrears_pt?: boolean | null; advance_override?: number | null;
  /** Part of the arrears that is wages for PF (from the arrears calculator). Default: the whole arrears amount. */
  arrears_pf_base?: number | null;
  /** Approved overtime for the month, already priced (twice the ordinary rate under the Code on Wages, s.27). */
  overtime?: number | null;
  /** Approved expense claims paid with this salary: added to net pay, not part of gross, PF, ESI, PT or TDS. */
  reimbursement?: number | null;
};
export type Differential = { amount: number; pf: boolean | null; esi: boolean | null; pt: boolean | null };
export type EmployeeSnapshot = {
  id: string; code: string; name: string; category: string; doj: string; dol: string | null; monthly_ctc: number | null;
  probation_end: string | null; probation_decided: boolean; pf_member: boolean | null; pf_on_full_wages: boolean;
  tds_rate: number | null; tds_mode?: "DEDUCT" | "FORM149" | null; has_pan: boolean; has_bank: boolean; esi_wage_reference: number | null;
};
export type LeaveContext = { balance_before_credit: number; credit_days: number; credit_date: string | null };
export type PTContext = { mode: "HALF_YEAR_END" | "MONTHLY"; prior_pt_gross: number; prior_pt_deducted: number };
export type MonthInput = {
  month: string; employee: EmployeeSnapshot; category_rule: CategoryRule; stat_segments: [string, string, StatConfig][];
  structure_rules: StructureRules; attendance_rules: AttendanceRules; leave_rules: LeaveRules; holidays: Set<string> | string[];
  days: DayRecord[]; variables: VariableInput; advances: AdvanceDue[]; leave: LeaveContext; comp_opening_minutes: number;
  pt: PTContext; differential: Differential | null; variable_flags: Record<string, Flags>;
};

const FIXED = ["BASIC", "DA", "HRA", "CONVEYANCE", "SPECIAL", "STAFF_WELFARE", "OTHER"] as const;

// ------------------------------------------------------------------ structure
export type Structure = {
  components: Record<string, number>; gross: number; code_wages: number; addback: number; esi_wages: number;
  pf_wages: number; employer_pf: number; employer_esi: number; esi_applicable: boolean; pf_applicable: boolean;
  ctc: number; ctc_difference: number; errors: string[];
};

const sumVals = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

/**
 * Wages under the Code on Wages s.2(y): all remuneration EXCEPT the listed exclusions (HRA, conveyance, etc.).
 * A component is excluded when its flag `pf` (= "counts as wages") is false. If the exclusions exceed
 * (100 - code_wages_min_pct)% of total remuneration, the excess is added back to wages.
 */
export function codeWagesOf(c: Record<string, number>, st: StatConfig, rules?: StructureRules): [number, number] {
  const gross = sumVals(c);
  let excluded = 0;
  for (const [k, v] of Object.entries(c)) {
    const f = rules?.component_flags[k];
    const inWages = f ? f.pf : k === "BASIC" || k === "DA";
    if (!inWages) excluded += v;
  }
  const allowed = (gross * (100 - st.code_wages_min_pct)) / 100;
  const addback = Math.max(0, excluded - allowed);
  return [gross - excluded + addback, addback];
}

export function esiWagesOf(c: Record<string, number>, rules: StructureRules, cw: number) {
  if (rules.esi_base === "CODE_WAGES") return cw;
  let flagged = 0;
  for (const [k, v] of Object.entries(c)) if (!rules.component_flags[k] || rules.component_flags[k].esi) flagged += v;
  return Math.max(flagged, cw);
}

function split(gross: number, ctc: number, rules: StructureRules, st: StatConfig) {
  const base = rules.basic_basis === "CTC" ? ctc : gross;
  const bdaTarget = pct(rules.basic_pct, base);
  const bda = Math.min(bdaTarget, st.basic_da_cap);
  const basic = (bda * 100) / (100 + rules.da_pct_of_basic);
  const da = bda - basic;
  const sw = bdaTarget - bda;
  const hra = pct(rules.hra_pct_of_basic, basic);
  const conv = rules.conveyance_fixed, other = rules.other_allowance_fixed;
  const special = gross - (basic + da + hra + conv + sw + other);
  return { BASIC: basic, DA: da, HRA: hra, CONVEYANCE: conv, SPECIAL: special, STAFF_WELFARE: sw, OTHER: other } as Record<string, number>;
}

function employer(c: Record<string, number>, rules: StructureRules, st: StatConfig, pfApp: boolean, pfFull: boolean, esiOn: boolean, rounded = true) {
  const [cw] = codeWagesOf(c, st, rules);
  const pfBase = pfFull ? cw : Math.min(cw, st.pf_wage_ceiling);
  let epf = pfApp ? pct(st.pf_employer_rate, pfBase) : 0;
  const ew = esiWagesOf(c, rules, cw);
  let eesi = esiOn ? pct(st.esi_employer_rate, ew) : 0;
  if (rounded) { epf = r0(epf); eesi = ceil0(eesi); }
  return { epf, eesi, cw, ew, pfBase };
}

function solve(ctc: number, rules: StructureRules, st: StatConfig, pfApp: boolean, pfFull: boolean, esiOn: boolean): Structure {
  let lo = 0, hi = ctc;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const e = employer(split(mid, ctc, rules, st), rules, st, pfApp, pfFull, esiOn, false);
    if (mid + e.epf + e.eesi > ctc) hi = mid; else lo = mid;
  }
  lo = Math.floor(lo * 100 + 0.5 + EPS) / 100; // deterministic half-rupee ties (same as Python engine)
  const raw = split(lo, ctc, rules, st);
  const comps: Record<string, number> = {};
  for (const k of FIXED) comps[k] = r0(raw[k]);
  for (let i = 0; i < 10; i++) {
    const e = employer(comps, rules, st, pfApp, pfFull, esiOn);
    const fixed = FIXED.filter((k) => k !== "SPECIAL").reduce((a, k) => a + comps[k], 0);
    const ns = ctc - e.epf - e.eesi - fixed;
    if (ns === comps.SPECIAL) break;
    comps.SPECIAL = ns;
  }
  const e = employer(comps, rules, st, pfApp, pfFull, esiOn);
  const [, addback] = codeWagesOf(comps, st, rules);
  const gross = sumVals(comps);
  const s: Structure = {
    components: comps, gross, code_wages: e.cw, addback, esi_wages: e.ew, pf_wages: pfApp ? e.pfBase : 0,
    employer_pf: e.epf, employer_esi: e.eesi, esi_applicable: esiOn, pf_applicable: pfApp, ctc,
    ctc_difference: ctc - gross - e.epf - e.eesi, errors: [],
  };
  if (comps.SPECIAL < 0) s.errors.push("CTC is too low for the configured structure: Special Allowance is negative.");
  return s;
}

export function computeStructure(ctc: number, rules: StructureRules, st: StatConfig,
  opts: { category?: string; pf_applicable?: boolean; pf_full?: boolean; esi_possible?: boolean } = {}): Structure {
  const category = opts.category ?? "EMPLOYEE";
  const pfApp = opts.pf_applicable ?? true, pfFull = opts.pf_full ?? false, esiPossible = opts.esi_possible ?? true;
  if (category === "PROFESSIONAL" || category === "ARTICLE" || category === "PARTNER") {
    const code = category === "PROFESSIONAL" ? "FEE" : category === "PARTNER" ? "REMUNERATION" : "STIPEND";
    return { components: { [code]: r0(ctc) }, gross: r0(ctc), code_wages: 0, addback: 0, esi_wages: 0, pf_wages: 0,
      employer_pf: 0, employer_esi: 0, esi_applicable: false, pf_applicable: false, ctc, ctc_difference: ctc - r0(ctc), errors: [] };
  }
  if (!(ctc > 0)) {
    const s = solve(0.01, rules, st, false, false, false);
    s.errors.push("CTC must be greater than zero.");
    return s;
  }
  if (esiPossible) {
    const w = solve(ctc, rules, st, pfApp, pfFull, true);
    if (w.esi_wages <= st.esi_wage_ceiling) return w;
  }
  return solve(ctc, rules, st, pfApp, pfFull, false);
}

// ------------------------------------------------------------------ leave
export function roundLeave(days: number, rule: string) {
  if (rule === "HALF") return r0(days * 2) / 2;
  if (rule === "WHOLE_NEAREST") return r0(days);
  if (rule === "WHOLE_DOWN") return Math.floor(days + EPS);
  return Math.round(days * 100 + EPS) / 100;
}

export function entitlement(doj: string, anyDay: string, rules: LeaveRules): [string | null, number] {
  const fs = fyStart(anyDay), fe = fyEnd(anyDay);
  const eligible = addMonths(doj, rules.eligibility_months);
  if (eligible <= fs) return [fs, rules.annual_days];
  if (eligible > fe) return [null, 0];
  const firstFull = parse(eligible).d === 1 ? eligible : addMonths(monthStart(eligible), 1);
  if (firstFull > fe) return [eligible, 0];
  const months = monthsInclusive(firstFull, fe);
  return [eligible, roundLeave((rules.annual_days * months) / 12, rules.rounding)];
}

// ------------------------------------------------------------------ statutory
export function effectivePfCeiling(segs: [string, string, StatConfig][], cal: number) {
  let t = 0;
  for (const [a, b, c] of segs) t += c.pf_wage_ceiling * (parse(b).d - parse(a).d + 1);
  return t / cal;
}
export function ptForHalfYear(income: number, slabs: PTSlab[]) {
  const s = [...slabs].sort((a, b) => (a.upto === null ? 1 : 0) - (b.upto === null ? 1 : 0) || (a.upto ?? 0) - (b.upto ?? 0));
  for (const x of s) if (x.upto === null || income <= x.upto + EPS) return x.amount;
  return 0;
}

// ------------------------------------------------------------------ attendance
export type AttendanceResult = {
  calendar_days: number; service_days: number; confirmed_service_days: number; working_days: number; off_days: number;
  present_days: number; absent_days: number; leave_requested: number; leave_availed: number; leave_shortfall: number;
  late_minutes: number; late_allowed: number; late_excess_minutes: number; early_minutes: number;
  comp_opening: number; comp_earned: number; comp_used: number; comp_closing: number; uncovered_early_minutes: number;
  lop_minutes: number; lop_days: number; paid_days: number; leave_balance_after: number;
  missing_punch_days: string[]; unmarked_absent_days: string[]; errors: string[]; warnings: string[];
};

export function evaluateAttendance(month: string, emp: EmployeeSnapshot, rules: AttendanceRules, holidays: Set<string>,
  days: DayRecord[], leave: LeaveContext, o: { leave_applicable: boolean; attendance_applicable: boolean; comp_opening: number }): AttendanceResult {
  const ms = monthStart(month), me = monthEnd(month), cal = daysInMonth(month);
  const sStart = emp.doj > ms ? emp.doj : ms;
  const sEnd = emp.dol && emp.dol < me ? emp.dol : me;
  const service: string[] = [];
  if (sEnd >= sStart) for (let d = sStart; d <= sEnd; d = addDays(d, 1)) service.push(d);
  const confirmed = service.filter((d) => !emp.probation_end || d > emp.probation_end).length;
  const res: AttendanceResult = {
    calendar_days: cal, service_days: service.length, confirmed_service_days: confirmed, working_days: 0, off_days: 0,
    present_days: 0, absent_days: 0, leave_requested: 0, leave_availed: 0, leave_shortfall: 0, late_minutes: 0, late_allowed: 0,
    late_excess_minutes: 0, early_minutes: 0, comp_opening: o.comp_opening, comp_earned: 0, comp_used: 0, comp_closing: o.comp_opening,
    uncovered_early_minutes: 0, lop_minutes: 0, lop_days: 0, paid_days: service.length,
    leave_balance_after: leave.balance_before_credit + (leave.credit_date && leave.credit_date <= me ? leave.credit_days : 0),
    missing_punch_days: [], unmarked_absent_days: [], errors: [], warnings: [],
  };
  if (!o.attendance_applicable) return res;
  const byDay = new Map<string, DayRecord>();
  for (const r of days) if (r.day >= sStart && r.day <= sEnd) byDay.set(r.day, r);
  if (service.length && byDay.size === 0) res.errors.push("No attendance has been uploaded for this employee for the month.");
  const startM = minutes(rules.work_start) + rules.grace_minutes, endM = minutes(rules.work_end), compM = minutes(rules.comp_after);
  const leaveReq: [string, number][] = [];
  let absent: [string, number][] = [];
  for (const d of service) {
    if (rules.weekly_offs.includes(weekday(d)) || holidays.has(d)) { res.off_days++; continue; }
    res.working_days++;
    const rec = byDay.get(d);
    const st = rec?.status || null;
    if (st === "ABSENT") absent.push([d, 1]);
    else if (st === "HALF_DAY") { absent.push([d, 0.5]); res.present_days += 0.5; }
    else if (st === "LEAVE") leaveReq.push([d, 1]);
    else if (st === "HALF_LEAVE") { leaveReq.push([d, 0.5]); res.present_days += 0.5; }
    else if (st === "PRESENT") res.present_days += 1;
    else if (rec && rec.in_time && rec.out_time) {
      res.present_days += 1;
      const i = minutes(rec.in_time), out = minutes(rec.out_time);
      if (out <= i) { res.errors.push(`${d}: out-time is not after in-time.`); continue; }
      res.late_minutes += Math.max(0, i - startM);
      res.early_minutes += Math.max(0, endM - out);
      res.comp_earned += Math.max(0, out - compM - (rec.ot_minutes || 0));
    } else if (rec && (rec.in_time || rec.out_time)) res.missing_punch_days.push(d);
    else { res.unmarked_absent_days.push(d); absent.push([d, 1]); }
  }
  for (const d of res.missing_punch_days) res.errors.push(`${d}: only one punch recorded - mark the day before finalising.`);
  if (res.unmarked_absent_days.length) res.warnings.push(`${res.unmarked_absent_days.length} working day(s) with no punch treated as absent (LOP).`);

  let balance = leave.balance_before_credit, credited = false;
  let requests = [...leaveReq].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (rules.auto_adjust_absence_to_leave) { requests = requests.concat([...absent].sort((a, b) => (a[0] < b[0] ? -1 : 1))); absent = []; }
  for (const [d, q] of requests) {
    res.leave_requested += q;
    if (leave.credit_date && !credited && d >= leave.credit_date) { balance += leave.credit_days; credited = true; }
    const take = o.leave_applicable ? Math.min(q, Math.max(0, balance)) : 0;
    balance -= take; res.leave_availed += take; res.leave_shortfall += q - take;
  }
  if (leave.credit_date && !credited && leave.credit_date <= me) balance += leave.credit_days;
  res.leave_balance_after = balance;
  if (res.leave_shortfall > 0 && leaveReq.length) res.warnings.push(`Leave requested exceeds available balance by ${res.leave_shortfall} day(s); treated as LOP.`);
  res.absent_days = absent.reduce((a, [, q]) => a + q, 0);

  res.late_allowed = Math.min(res.late_minutes, rules.monthly_late_allowance);
  res.late_excess_minutes = res.late_minutes - res.late_allowed;
  const available = o.comp_opening + res.comp_earned;
  res.comp_used = Math.min(res.early_minutes, available);
  res.uncovered_early_minutes = res.early_minutes - res.comp_used;
  let closing = available - res.comp_used;
  if (rules.comp_carry === "MONTH" || (rules.comp_carry === "FY" && parse(month).m === 3)) closing = 0;
  res.comp_closing = closing;
  res.lop_minutes = res.late_excess_minutes + res.uncovered_early_minutes;
  const lop = res.absent_days + res.leave_shortfall + res.lop_minutes / rules.minutes_per_day;
  res.lop_days = r4(Math.min(lop, service.length));
  res.paid_days = r4(service.length - res.lop_days);
  return res;
}

// ------------------------------------------------------------------ monthly line
export type PayLine = {
  salary_tax?: any; tds_info?: any;
  employee_id: string; category: string; monthly_ctc: number; full_gross: number; structure: Record<string, number>;
  earned: Record<string, number>; code_wages_full: number; code_wages_addback: number; calendar_days: number; service_days: number;
  paid_days: number; lop_days: number; lop_amount: number; prorata_reduction: number; statutory_share: number;
  incentive: number; conveyance_actual: number; arrears: number; differential: number; leave_encashment: number; overtime: number; reimbursement: number; gross_pay: number;
  pf_wages: number; pf_employee: number; pf_employer: number; esi_wages: number; esi_employee: number; esi_employer: number;
  pt_gross: number; pt: number; tds: number; tds_not_deducted: number; advance_deduction: number; advance_allocation: { advance_id: string; amount: number; balance_after: number }[];
  advance_balance_after: number; total_deductions: number; net_pay: number; employer_cost: number;
  attendance: Record<string, any>; errors: Record<string, string[]>; warnings: string[];
};

const fmtD = (s: string) => s.split("-").reverse().join("-");

export function computeMonth(inp: MonthInput): PayLine {
  const emp = inp.employee, cat = inp.category_rule;
  const holidays = inp.holidays instanceof Set ? inp.holidays : new Set(inp.holidays);
  const errors: Record<string, string[]> = {};
  const err = (k: string, m: string) => { (errors[k] ||= []).push(m); };
  const warnings: string[] = [];
  const me = monthEnd(inp.month), ms = monthStart(inp.month);
  const cfg = inp.stat_segments[inp.stat_segments.length - 1][2];

  if (emp.monthly_ctc === null) err("monthly_ctc", "CTC is not set.");
  if (emp.category === "EMPLOYEE" && emp.pf_member === null) err("pf_member", "PF membership (Yes/No) has not been set for this employee.");
  if (!emp.has_pan) err("pan", "PAN is missing.");
  if (!emp.has_bank) err("bank", "Bank account / IFSC is missing.");
  if (cat.tds && emp.tds_rate === null) err("tds_rate", "TDS treatment has not been chosen.");
  if (emp.probation_end && emp.probation_end <= me && !emp.probation_decided)
    err("probation", `Probation ended on ${fmtD(emp.probation_end)}. Admin must confirm (unchanged / revision / differential) before payroll.`);

  const ctc = emp.monthly_ctc ?? 0;
  const pfMember = !!emp.pf_member && cat.statutory;
  const st = computeStructure(ctc, inp.structure_rules, cfg, { category: emp.category, pf_applicable: pfMember, pf_full: emp.pf_on_full_wages, esi_possible: cat.statutory });
  for (const e of st.errors) err("monthly_ctc", e);

  const att = evaluateAttendance(inp.month, emp, inp.attendance_rules, holidays, inp.days, inp.leave,
    { leave_applicable: cat.leave, attendance_applicable: cat.attendance, comp_opening: inp.comp_opening_minutes });
  for (const e of att.errors) err("attendance", e);
  warnings.push(...att.warnings);

  const cal = att.calendar_days;
  const factor = att.paid_days / cal;
  const earned: Record<string, number> = {};
  for (const [k, v] of Object.entries(st.components)) earned[k] = r0(v * factor);
  const earnedGross = sumVals(earned);
  const prorata = r0((st.gross * (cal - att.service_days)) / cal);
  const lopAmount = st.gross - earnedGross - prorata;
  const share = att.service_days && cat.statutory ? att.confirmed_service_days / att.service_days : 0;
  if (cat.statutory && share < 1 && att.service_days) warnings.push("Part of the month is under probation: PF/ESI/PT suppressed for those days (firm decision).");

  const v = inp.variables;
  for (const [k, val] of [["incentive", v.incentive], ["conveyance_actual", v.conveyance_actual], ["arrears", v.arrears]] as [string, number | null][]) {
    if (val === null || val === undefined) err(k, "Enter a value (0 if none).");
    else if (val < 0) err(k, "Cannot be negative.");
  }
  const arrears = v.arrears ?? 0;
  if (arrears > 0 && [v.arrears_pf, v.arrears_esi, v.arrears_pt].some((x) => x === null || x === undefined)) err("arrears_flags", "Choose whether arrears attract PF / ESI / PT.");
  const fl = (c: string): Flags => inp.variable_flags[c] || { pf: false, esi: false, pt: false };
  const vars: [string, number, Flags][] = [
    ["INCENTIVE", r0(v.incentive ?? 0), fl("INCENTIVE")],
    ["CONVEYANCE_ACTUAL", r0(v.conveyance_actual ?? 0), fl("CONVEYANCE_ACTUAL")],
    ["ARREARS", r0(arrears), { pf: !!v.arrears_pf, esi: !!v.arrears_esi, pt: !!v.arrears_pt }],
  ];
  const overtime = r0(v.overtime ?? 0);
  if (overtime > 0) vars.push(["OVERTIME", overtime, inp.variable_flags.OVERTIME || { pf: false, esi: true, pt: true }]);
  const reimbursement = r0(v.reimbursement ?? 0);
  let differential = 0;
  if (inp.differential) {
    const d = inp.differential;
    differential = r0(d.amount);
    if ([d.pf, d.esi, d.pt].some((x) => x === null || x === undefined)) err("differential", "Choose whether the probation differential attracts PF / ESI / PT.");
    vars.push(["DIFFERENTIAL", differential, { pf: !!d.pf, esi: !!d.esi, pt: !!d.pt }]);
  }
  let encash = 0;
  if (cat.leave && parse(inp.month).m === inp.leave_rules.encash_month && att.service_days) {
    encash = att.leave_balance_after > 0 ? r0((att.leave_balance_after * st.gross) / inp.leave_rules.encash_divisor) : 0;
    vars.push(["LEAVE_ENCASHMENT", encash, fl("LEAVE_ENCASHMENT")]);
  }
  const varTotal = vars.reduce((a, x) => a + x[1], 0);
  const grossPay = earnedGross + varTotal;
  const varSum = (k: keyof Flags) => vars.filter((x) => x[2][k])
    .reduce((a, x) => a + (k === "pf" && x[0] === "ARREARS" && v.arrears_pf_base !== null && v.arrears_pf_base !== undefined ? r0(v.arrears_pf_base) : x[1]), 0);

  let pfWages = 0, pfEmp = 0, pfEr = 0;
  if (pfMember && share > 0) {
    const wages = st.code_wages * factor * share + varSum("pf") * share;
    const ceiling = effectivePfCeiling(inp.stat_segments, cal);
    pfWages = r0(emp.pf_on_full_wages ? wages : Math.min(wages, ceiling));
    pfEmp = r0(pct(cfg.pf_employee_rate, pfWages));
    pfEr = r0(pct(cfg.pf_employer_rate, pfWages));
  }
  let esiWages = 0, esiEmp = 0, esiEr = 0;
  if (cat.statutory && share > 0) {
    const ref = emp.esi_wage_reference ?? st.esi_wages;
    if (ref <= cfg.esi_wage_ceiling) {
      if (st.esi_wages > cfg.esi_wage_ceiling) warnings.push("ESI continued for the current contribution period (wages crossed the ceiling mid-period).");
      esiWages = r0(st.esi_wages * factor * share + varSum("esi") * share);
      esiEmp = ceil0(pct(cfg.esi_employee_rate, esiWages));
      esiEr = ceil0(pct(cfg.esi_employer_rate, esiWages));
    }
  }
  let ptGross = 0, pt = 0;
  if (cat.statutory && share > 0) {
    const rf = inp.structure_rules.component_flags;
    const ptFixed = Object.entries(earned).filter(([k]) => !rf[k] || rf[k].pt).reduce((a, [, x]) => a + x, 0);
    ptGross = r0(ptFixed * share + varSum("pt") * share);
  }
  if (cat.statutory) {
    const exitHere = !!emp.dol && emp.dol <= me && emp.dol >= ms;
    const due = [9, 3].includes(parse(inp.month).m) || exitHere;
    if (due) pt = Math.max(0, ptForHalfYear(inp.pt.prior_pt_gross + ptGross, cfg.pt_slabs) - inp.pt.prior_pt_deducted);
    else if (inp.pt.mode === "MONTHLY" && ptGross > 0) pt = r0(ptForHalfYear(ptGross * 6, cfg.pt_slabs) / 6);
  }
  let tds = 0, tdsNotDeducted = 0;
  if (cat.tds && emp.tds_rate) {
    const amt = r0(pct(emp.tds_rate, grossPay));
    // FORM149: the firm chose not to deduct; the payee pays the tax and the firm files Form 149 (old Form 26A) after year end.
    if (emp.tds_mode === "FORM149") tdsNotDeducted = amt; else tds = amt;
  }

  const preAdv = pfEmp + esiEmp + pt + tds;
  const totalBal = inp.advances.reduce((a, x) => a + x.balance, 0);
  let dueAdv: number;
  if (v.advance_override !== null && v.advance_override !== undefined) {
    dueAdv = r0(v.advance_override);
    if (dueAdv < 0) { err("advance", "Advance recovery cannot be negative."); dueAdv = 0; }
    if (dueAdv > totalBal) { err("advance", `Recovery ${dueAdv} exceeds outstanding advance ${totalBal}.`); dueAdv = totalBal; }
  } else dueAdv = inp.advances.reduce((a, x) => a + Math.min(x.installment, x.balance), 0);
  const allocation: PayLine["advance_allocation"] = [];
  let rem = dueAdv;
  for (const a of inp.advances) {
    if (rem <= 0) break;
    const take = Math.min(a.balance, rem);
    allocation.push({ advance_id: a.advance_id, amount: take, balance_after: a.balance - take });
    rem -= take;
  }
  const totalDed = preAdv + dueAdv;
  const net = grossPay - totalDed + reimbursement;
  if (net < 0) err("net_pay", "Net pay is negative - reduce the advance recovery or check inputs.");

  return {
    employee_id: emp.id, category: emp.category, monthly_ctc: ctc, full_gross: st.gross, structure: st.components, earned,
    code_wages_full: st.code_wages, code_wages_addback: st.addback, calendar_days: cal, service_days: att.service_days,
    paid_days: att.paid_days, lop_days: att.lop_days, lop_amount: lopAmount, prorata_reduction: prorata, statutory_share: share,
    incentive: vars[0][1], conveyance_actual: vars[1][1], arrears: vars[2][1], differential, leave_encashment: encash, overtime, reimbursement, gross_pay: grossPay,
    pf_wages: pfWages, pf_employee: pfEmp, pf_employer: pfEr, esi_wages: esiWages, esi_employee: esiEmp, esi_employer: esiEr,
    pt_gross: ptGross, pt, tds, tds_not_deducted: tdsNotDeducted, advance_deduction: dueAdv, advance_allocation: allocation, advance_balance_after: totalBal - dueAdv,
    total_deductions: totalDed, net_pay: net, employer_cost: grossPay + pfEr + esiEr,
    attendance: {
      working_days: att.working_days, off_days: att.off_days, present_days: att.present_days, absent_days: att.absent_days,
      leave_requested: att.leave_requested, leave_availed: att.leave_availed, leave_shortfall: att.leave_shortfall,
      leave_balance_after: encash > 0 ? 0 : att.leave_balance_after, late_minutes: att.late_minutes, late_allowed: att.late_allowed,
      late_excess_minutes: att.late_excess_minutes, early_minutes: att.early_minutes, comp_opening: att.comp_opening,
      comp_earned: att.comp_earned, comp_used: att.comp_used, comp_closing: att.comp_closing,
      uncovered_early_minutes: att.uncovered_early_minutes, lop_minutes: att.lop_minutes,
      missing_punch_days: att.missing_punch_days, unmarked_absent_days: att.unmarked_absent_days,
    },
    errors, warnings,
  };
}
