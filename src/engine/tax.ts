/**
 * Tax on salary (Income-tax Act, 2025: s.392, earlier s.192) and threshold-based TDS on fees / partner payments.
 * Rates are configuration (Settings > Tax), not code, so a Finance Act change is a settings edit.
 * Defaults are the rates for tax year 2026-27 (unchanged from FY 2025-26).
 */
import { r0 } from "./engine";

export type Slab = { upto: number | null; rate: number };
export type RegimeConfig = {
  slabs: Slab[]; standard_deduction: number; rebate_limit: number; rebate_max: number; marginal_relief: boolean;
  pt_deductible: boolean;
};
export type TaxConfig = {
  tax_year: string; cess_pct: number; new: RegimeConfig; old: RegimeConfig;
  caps: { c80: number; d80: number; home_loan_interest: number };
  source_note: string;
};

export const DEFAULT_TAX: TaxConfig = {
  tax_year: "2026-27",
  cess_pct: 4,
  new: {
    slabs: [{ upto: 400000, rate: 0 }, { upto: 800000, rate: 5 }, { upto: 1200000, rate: 10 }, { upto: 1600000, rate: 15 },
      { upto: 2000000, rate: 20 }, { upto: 2400000, rate: 25 }, { upto: null, rate: 30 }],
    standard_deduction: 75000, rebate_limit: 1200000, rebate_max: 60000, marginal_relief: true, pt_deductible: false,
  },
  old: {
    slabs: [{ upto: 250000, rate: 0 }, { upto: 500000, rate: 5 }, { upto: 1000000, rate: 20 }, { upto: null, rate: 30 }],
    standard_deduction: 50000, rebate_limit: 500000, rebate_max: 12500, marginal_relief: false, pt_deductible: true,
  },
  caps: { c80: 150000, d80: 25000, home_loan_interest: 200000 },
  source_note: "Tax year 2026-27: same slabs, standard deduction and rebate as FY 2025-26 (no change in Budget 2026). Surcharge (income above Rs 50 lakh) is not modelled.",
};

/** What an employee declares for the year (old regime uses these; new regime ignores them except previous-employer figures). */
export type Declarations = {
  rent_paid_annual?: number; metro?: boolean; c80?: number; d80?: number; home_loan_interest?: number; other_deductions?: number;
  prev_employer_income?: number; prev_employer_tds?: number;
};

export type SalaryYear = {
  gross: number;          // projected salary for the year with this employer (all taxable components)
  basic_da: number;       // projected Basic + DA (for HRA exemption)
  hra: number;            // projected HRA received
  pt: number;             // projected professional tax deducted
  months_in_year: number; // months of salary in the year (for HRA)
  perquisites?: number;   // taxable value of perquisites for the year (e.g. interest-free or concessional loans)
};

export type TaxResult = {
  regime: "NEW" | "OLD"; gross_salary: number; hra_exempt: number; standard_deduction: number; pt_deduction: number;
  income_from_salary: number; deductions: number; taxable: number; tax_on_income: number; rebate: number; marginal_relief: number;
  tax_after_rebate: number; cess: number; total_tax: number; lines: [string, number][];
};

function slabTax(income: number, slabs: Slab[]) {
  let tax = 0, lower = 0;
  for (const s of slabs) {
    const top = s.upto ?? Infinity;
    if (income > lower) tax += ((Math.min(income, top) - lower) * s.rate) / 100;
    lower = top;
  }
  return tax;
}

export function hraExemption(y: SalaryYear, d: Declarations) {
  const rent = Number(d.rent_paid_annual || 0);
  if (!(rent > 0) || !(y.hra > 0)) return 0;
  const pctOfSalary = (y.basic_da * (d.metro === false ? 40 : 50)) / 100;
  return Math.max(0, Math.min(y.hra, rent - 0.1 * y.basic_da, pctOfSalary));
}

export function computeTax(regime: "NEW" | "OLD", y: SalaryYear, d: Declarations, cfg: TaxConfig): TaxResult {
  const R = regime === "NEW" ? cfg.new : cfg.old;
  const prev = Number(d.prev_employer_income || 0);
  const perq = Number(y.perquisites || 0);
  const gross = y.gross + prev + perq;
  const hra = regime === "OLD" ? r0(hraExemption(y, d)) : 0;
  const std = Math.min(R.standard_deduction, Math.max(0, gross - hra));
  const ptd = R.pt_deductible ? y.pt : 0;
  const salary = Math.max(0, gross - hra - std - ptd);
  let ded = 0;
  const lines: [string, number][] = [["Gross salary" + (prev ? " (incl. previous employer)" : ""), gross - perq]];
  if (perq) lines.push(["Add: Perquisite, interest-free or concessional loan", perq]);
  if (hra) lines.push(["Less: HRA exemption", -hra]);
  lines.push(["Less: Standard deduction", -std]);
  if (ptd) lines.push(["Less: Professional tax", -ptd]);
  lines.push(["Income from salary", salary]);
  if (regime === "OLD") {
    const c80 = Math.min(Number(d.c80 || 0), cfg.caps.c80), d80 = Math.min(Number(d.d80 || 0), cfg.caps.d80);
    const hl = Math.min(Number(d.home_loan_interest || 0), cfg.caps.home_loan_interest), oth = Number(d.other_deductions || 0);
    ded = c80 + d80 + hl + oth;
    if (hl) lines.push(["Less: Interest on housing loan (self-occupied)", -hl]);
    if (c80) lines.push(["Less: Deduction for investments (old s.80C)", -c80]);
    if (d80) lines.push(["Less: Health insurance (old s.80D)", -d80]);
    if (oth) lines.push(["Less: Other deductions declared", -oth]);
  }
  const taxable = Math.max(0, Math.round((salary - ded) / 10) * 10); // income rounded to nearest Rs 10
  const t = slabTax(taxable, R.slabs);
  let rebate = 0, mr = 0;
  if (taxable <= R.rebate_limit) rebate = Math.min(t, R.rebate_max);
  else if (R.marginal_relief) { const excess = taxable - R.rebate_limit; if (t > excess) mr = t - excess; }
  const after = Math.max(0, t - rebate - mr);
  const cess = (after * cfg.cess_pct) / 100;
  const total = r0(after + cess);
  lines.push(["Taxable income", taxable], ["Tax on income", r0(t)]);
  if (rebate) lines.push(["Less: Rebate (income up to Rs " + R.rebate_limit.toLocaleString("en-IN") + ")", -r0(rebate)]);
  if (mr) lines.push(["Less: Marginal relief", -r0(mr)]);
  lines.push([`Health and education cess (${cfg.cess_pct}%)`, r0(cess)], ["Total tax for the year", total]);
  return { regime, gross_salary: gross, hra_exempt: hra, standard_deduction: std, pt_deduction: ptd, income_from_salary: salary, deductions: ded,
    taxable, tax_on_income: r0(t), rebate: r0(rebate), marginal_relief: r0(mr), tax_after_rebate: r0(after), cess: r0(cess), total_tax: total, lines };
}

/** Monthly TDS: spread the tax still due over the months left in the year, this month included. Never negative. */
export function monthlyTds(annualTax: number, alreadyDeducted: number, monthsLeftInclThis: number) {
  const due = Math.max(0, annualTax - alreadyDeducted);
  return monthsLeftInclThis > 0 ? r0(due / monthsLeftInclThis) : r0(due);
}

/**
 * TDS on fees / partner payments with an annual threshold: nothing is deducted until the year's total crosses the threshold;
 * in the month it crosses, tax is deducted on the whole year's total so far (less any deducted earlier).
 */
export function thresholdTds(rate: number, threshold: number, paidBefore: number, tdsBefore: number, thisMonth: number) {
  const total = paidBefore + thisMonth;
  if (total <= threshold) return 0;
  return Math.max(0, r0((total * rate) / 100) - tdsBefore);
}
