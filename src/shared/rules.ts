/** Checks shared by the browser app and the server (employee portal submissions). No imports, so both sides can use it. */
export type Checked<T> = { value: T | null; errors: Record<string, string> };
const r0 = (x: number) => Math.round(x);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));

export const OK_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export const OFFICE_TYPES = [...OK_TYPES, "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv", "text/plain", "application/zip"];
export function checkFile(f: any, maxKb: number, types: string[] = OK_TYPES): Checked<{ name: string; type: string; size: number; b64: string }> {
  if (!f || typeof f.b64 !== "string" || !f.b64) return { value: null, errors: { file: "Choose a file." } };
  if (!/^[A-Za-z0-9+/=]+$/.test(f.b64)) return { value: null, errors: { file: "The file couldn't be read." } };
  const size = Math.floor((f.b64.length * 3) / 4);
  if (!types.includes(f.type)) return { value: null, errors: { file: types === OK_TYPES ? "Upload a PDF, JPG, PNG or WEBP file." : "This file type can't be stored. Use PDF, an image, Word, Excel, CSV, text or ZIP." } };
  if (size > maxKb * 1024) return { value: null, errors: { file: `The file is larger than ${Math.round((maxKb / 1024) * 10) / 10} MB.` } };
  return { value: { name: String(f.name || "file").replace(/[^A-Za-z0-9._ -]+/g, "_").slice(0, 100), type: f.type, size, b64: f.b64 }, errors: {} };
}
export function checkClaim(b: any, categories: string[], office = false): Checked<{ date: string; amount: number; category: string; description: string }> {
  const f: Record<string, string> = {};
  const amount = r0(Number(b?.amount) || 0);
  if (!isDate(b?.date)) f.date = "Enter the date of the expense.";
  else if (!office && b.date > istToday()) f.date = "The date cannot be in the future.";
  if (!(amount > 0)) f.amount = "Enter the amount.";
  else if (!office && amount > 200000) f.amount = "Claims above Rs 2,00,000 should be paid separately.";
  if (office ? !String(b?.category || "").trim() : !categories.includes(b?.category)) f.category = "Choose a category.";
  if (String(b?.description || "").trim().length < 3) f.description = "Describe the expense.";
  if (Object.keys(f).length) return { value: null, errors: f };
  return { value: { date: b.date, amount, category: String(b.category).trim().slice(0, 60), description: String(b.description).trim().slice(0, 300) }, errors: {} };
}
export function checkLeave(b: any, office = false): Checked<{ from: string; to: string; half_day: boolean; reason: string }> {
  const f: Record<string, string> = {};
  const to = b?.half_day ? b?.from : b?.to || b?.from;
  if (!isDate(b?.from)) f.from = "Enter the first day.";
  else if (!isDate(to)) f.to = "Enter the last day.";
  else if (to < b.from) f.to = "The last day is before the first.";
  else if (!office && Date.parse(to) - Date.parse(b.from) > 60 * 86400000) f.to = "Apply for at most 60 days at a time.";
  if (String(b?.reason || "").trim().length < 3) f.reason = "Give a reason.";
  if (Object.keys(f).length) return { value: null, errors: f };
  return { value: { from: b.from, to, half_day: !!b.half_day, reason: String(b.reason).trim().slice(0, 300) }, errors: {} };
}
const DECL_KEYS = ["rent_paid_annual", "c80", "d80", "home_loan_interest", "other_deductions", "prev_employer_income", "prev_employer_tds"];
export function checkDeclaration(b: any): Checked<{ regime: "OLD" | "NEW"; decl: Record<string, any> }> {
  const decl: Record<string, any> = { metro: b?.decl?.metro !== false };
  const f: Record<string, string> = {};
  for (const k of DECL_KEYS) {
    const v = Number(b?.decl?.[k] || 0);
    if (!(v >= 0) || v > 1e8) f[k] = "Enter an amount (0 if none).";
    decl[k] = r0(v || 0);
  }
  if (Object.keys(f).length) return { value: null, errors: f };
  return { value: { regime: b?.regime === "OLD" ? "OLD" : "NEW", decl }, errors: {} };
}
