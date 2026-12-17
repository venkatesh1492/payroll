import type { StatConfig } from "../engine/engine";
import { DEFAULT_TAX } from "../engine/tax";

export const DEFAULT_SETTINGS: any = {
  company: { name: "", address: "", pt_location: "Greater Chennai Corporation" },
  structure: { basic_pct: 50, basic_basis: "CTC", da_pct_of_basic: 0, hra_pct_of_basic: 50, conveyance_fixed: 0, other_allowance_fixed: 0, esi_base: "GROSS" },
  attendance: { work_start: "09:30", work_end: "18:30", grace_minutes: 5, monthly_late_allowance: 30, comp_after: "19:30", minutes_per_day: 540,
    weekly_offs: [6], comp_carry: "FY", auto_adjust_absence_to_leave: false },
  leave: { annual_days: 15, eligibility_months: 6, rounding: "HALF", encash_divisor: 30, encash_month: 3 },
  payroll: { pt_mode: "HALF_YEAR_END", probation_months: 3, block_on_incomplete_onboarding: false },
  tax: { ...DEFAULT_TAX, salary_tds: true, default_regime: "NEW",
    thresholds: { PROFESSIONAL: 50000, PARTNER: 20000 },
    loan_perquisite: { sbi_rate: null as number | null, threshold: 200000,
      note: "Income-tax Rules 2026, rule 15(5) Table IV: interest at the SBI rate (as on 1 April of the tax year, for the same purpose) less interest charged, on each month's maximum outstanding. Exempt if the employee's loans in aggregate do not exceed Rs 2,00,000, or for treatment of specified diseases." },
    threshold_note: "Annual thresholds: fees for professional services Rs 50,000; payments to partners Rs 20,000 (s.393, earlier s.194J / s.194T). Edit if the Finance Act changes them." },
  exit: { notice_divisor: 30, gratuity_days: 15, gratuity_month_days: 26, gratuity_ceiling: 2000000, gratuity_min_years: 5,
    four_years_240_days: true, bonus_pct: 8.33, bonus_eligibility_wages: 21000, bonus_calc_ceiling: 7000 },
  overtime: { enabled: false, multiplier: 2, days_divisor: 26, hours_per_day: 8, min_minutes: 30,
    note: "Code on Wages, 2019, s.27: overtime beyond normal hours is paid at not less than twice the normal rate of wages. Hourly rate = monthly wages / days divisor / hours per day." },
  shifts: [] as any[],
  letter_templates: {} as Record<string, { subject: string; body: string }>,
  checkin: { enabled: false, code: "" },
  claims: { categories: ["Travel", "Conveyance", "Food", "Client visit", "Office supplies", "Communication", "Other"], max_receipt_kb: 1500 },
  employer: { pf_code: "TN/MAS/3434141", esic_code: "", pt_number: "", tan: "" },
  onboarding_template: [
    "Appointment letter issued", "PAN collected", "Aadhaar collected", "Educational qualification certificates collected",
    "Intimation sent to HDFC banker for salary account opening", "Employee created in ClickUp", "Employee created in Petpooja",
    "Employee created in Zoho Payroll",
  ],
};

const SLABS = [{ upto: 21000, amount: 0 }, { upto: 30000, amount: 180 }, { upto: 45000, amount: 425 }, { upto: 60000, amount: 930 },
  { upto: 75000, amount: 1025 }, { upto: null, amount: 1250 }];

export const DEFAULT_STATUTORY: (StatConfig & { id: string })[] = [
  { id: "s2025", effective_from: "2025-04-01", pf_employee_rate: 12, pf_employer_rate: 12, pf_wage_ceiling: 15000, esi_employee_rate: 0.75,
    esi_employer_rate: 3.25, esi_wage_ceiling: 21000, basic_da_cap: 21000, code_wages_min_pct: 50, pt_slabs: SLABS,
    source_note: "PF ceiling Rs 15,000 (pre-revision). PT: Greater Chennai Corporation half-yearly slabs revised w.e.f. 1-Oct-2024. ESI ceiling Rs 21,000." },
  { id: "s2026", effective_from: "2026-09-17", pf_employee_rate: 12, pf_employer_rate: 12, pf_wage_ceiling: 25000, esi_employee_rate: 0.75,
    esi_employer_rate: 3.25, esi_wage_ceiling: 21000, basic_da_cap: 21000, code_wages_min_pct: 50, pt_slabs: SLABS,
    source_note: "PF wage ceiling Rs 25,000 - Notification S.O. 5109(E) dated 17-Sep-2026 under s.2(89) Code on Social Security, 2020. Verify against the Gazette." },
];

export const DEFAULT_COMPONENTS = [
  { code: "BASIC", name: "Basic", kind: "FIXED", pf: true, esi: true, pt: true, note: "Wages." },
  { code: "DA", name: "Dearness Allowance", kind: "FIXED", pf: true, esi: true, pt: true, note: "Wages." },
  { code: "HRA", name: "House Rent Allowance", kind: "FIXED", pf: false, esi: true, pt: true, note: "Excluded from wages (s.2(y)); PF only via the 50% add-back." },
  { code: "CONVEYANCE", name: "Conveyance Allowance (fixed)", kind: "FIXED", pf: false, esi: true, pt: true, note: "Excluded from wages (s.2(y)); PF only via the 50% add-back." },
  { code: "SPECIAL", name: "Other / Special Allowance", kind: "FIXED", pf: true, esi: true, pt: true, note: "Balancing figure. Not an excluded item under s.2(y), so it is wages (as in the firm's payroll sheet)." },
  { code: "STAFF_WELFARE", name: "Staff Welfare Allowance", kind: "FIXED", pf: true, esi: false, pt: true,
    note: "Excess of Basic+DA over the cap. Not an excluded item under s.2(y), so treated as wages for PF; excluded from ESI per spec, but ESI wages never go below Code wages." },
  { code: "OTHER", name: "Fixed Other Allowance", kind: "FIXED", pf: true, esi: true, pt: true, note: "Wages unless it is one of the s.2(y) exclusions." },
  { code: "FEE", name: "Professional Fee", kind: "FIXED", pf: false, esi: false, pt: false, note: "Professionals." },
  { code: "REMUNERATION", name: "Partner Remuneration", kind: "FIXED", pf: false, esi: false, pt: false, note: "LLP partners." },
  { code: "STIPEND", name: "Stipend", kind: "FIXED", pf: false, esi: false, pt: false, note: "CA / CMA articles." },
  { code: "INCENTIVE", name: "Incentive", kind: "VARIABLE", pf: false, esi: false, pt: false, note: "Spec: no PF / ESI / PT. Verify ESI treatment." },
  { code: "CONVEYANCE_ACTUAL", name: "Conveyance (actuals)", kind: "VARIABLE", pf: false, esi: false, pt: false, note: "Reimbursement at actuals." },
  { code: "OVERTIME", name: "Overtime", kind: "VARIABLE", pf: false, esi: true, pt: true, note: "Overtime allowance is excluded from 'wages' (Code on Wages s.2(y)), so no PF; ESI contribution applies to overtime pay. Verify for your case." },
  { code: "LEAVE_ENCASHMENT", name: "Leave Encashment", kind: "VARIABLE", pf: false, esi: false, pt: true, note: "March payroll only." },
];

export const DEFAULT_CATEGORIES = [
  { category: "EMPLOYEE", label: "Employee", statutory: true, tds: false, leave: true, attendance: true, payslip_title: "Payslip", amount_label: "Monthly CTC", tds_section_label: "" },
  { category: "PROFESSIONAL", label: "Professional / Consultant", statutory: false, tds: true, leave: false, attendance: true, payslip_title: "Statement of Fees", amount_label: "Monthly Fee",
    tds_section_label: "TDS on fees for professional or technical services: s.393(1), Income-tax Act 2025 (earlier s.194J)" },
  { category: "PARTNER", label: "Partner (LLP)", statutory: false, tds: true, leave: false, attendance: false, payslip_title: "Statement of Partner Remuneration", amount_label: "Monthly Remuneration",
    tds_section_label: "TDS on salary, remuneration, commission, bonus or interest to a partner: s.393(3) Sl. 7, Income-tax Act 2025 (earlier s.194T)" },
  { category: "ARTICLE", label: "CA / CMA Article", statutory: false, tds: false, leave: true, attendance: true, payslip_title: "Stipend Statement", amount_label: "Monthly Stipend", tds_section_label: "" },
];
