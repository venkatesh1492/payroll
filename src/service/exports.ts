/** Excel (ExcelJS) and PDF (jsPDF) outputs in the firm's navy / gold / cream system. */
import interRegular from "../fonts/Inter_400Regular.ttf?url";
import interSemi from "../fonts/Inter_600SemiBold.ttf?url";
import interBold from "../fonts/Inter_700Bold.ttf?url";
import playfair from "../fonts/PlayfairDisplay_700Bold.ttf?url";

const NAVY = "0D1B2A", GOLD = "C9A84C", CREAM = "FAF7F0";
export const monthName = (m: string) => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" });

export function inr(v: number) {
  const neg = v < 0;
  let s = Math.round(Math.abs(v)).toString();
  if (s.length > 3) {
    let head = s.slice(0, -3);
    const tail = s.slice(-3), parts: string[] = [];
    while (head.length > 2) { parts.unshift(head.slice(-2)); head = head.slice(0, -2); }
    if (head) parts.unshift(head);
    s = parts.join(",") + "," + tail;
  }
  return (neg ? "-" : "") + s;
}
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const two = (n: number) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : ""));
const three = (n: number) => { const h = Math.floor(n / 100), r = n % 100; return (h ? ONES[h] + " Hundred" + (r ? " " : "") : "") + (r ? two(r) : ""); };
export function words(v: number) {
  let n = Math.round(v);
  if (n === 0) return "Rupees Zero Only";
  const out: string[] = [];
  for (const [div, name] of [[1e7, "Crore"], [1e5, "Lakh"], [1e3, "Thousand"]] as [number, string][]) {
    const q = Math.floor(n / div); n %= div;
    if (q) out.push((q >= 100 ? three(q) : two(q)) + " " + name);
  }
  if (n) out.push(three(n));
  return "Rupees " + out.join(" ") + " Only";
}

const E = (r: any, k: string) => Number(r.line.earned?.[k] || 0);
export const REGISTER_COLS: [string, (r: any) => any, boolean][] = [
  ["Code", (r) => r.emp_code, false], ["Employee Name", (r) => r.name, false],
  ["Category", (r) => ({ EMPLOYEE: "Employee", PROFESSIONAL: "Professional", PARTNER: "Partner", ARTICLE: "Article" } as any)[r.category], false],
  ["Paid Days", (r) => Number(r.line.paid_days), false], ["CTC", (r) => r.line.monthly_ctc, true],
  ["Basic", (r) => E(r, "BASIC") + E(r, "FEE") + E(r, "STIPEND") + E(r, "REMUNERATION"), true], ["DA", (r) => E(r, "DA"), true], ["HRA", (r) => E(r, "HRA"), true],
  ["Allowances", (r) => E(r, "CONVEYANCE") + E(r, "SPECIAL") + E(r, "STAFF_WELFARE") + E(r, "OTHER") + r.line.conveyance_actual + r.line.leave_encashment, true],
  ["Incentives", (r) => r.line.incentive + Number(r.line.overtime || 0), true], ["Arrears", (r) => r.line.arrears + r.line.differential, true],
  ["PF", (r) => r.line.pf_employee, true], ["ESI", (r) => r.line.esi_employee, true], ["PT", (r) => r.line.pt, true], ["TDS", (r) => r.line.tds, true],
  ["LOP", (r) => r.line.lop_amount, true], ["Advance Deduction", (r) => r.line.advance_deduction, true], ["Reimbursement", (r) => Number(r.line.reimbursement || 0), true], ["Net Salary", (r) => r.line.net_pay, true],
];

export async function excel() { return (await import("exceljs")).default; }

export function hdr(ws: any, row: number, headers: string[]) {
  headers.forEach((h, i) => {
    const c = ws.getCell(row, i + 1);
    c.value = h;
    c.font = { name: "Inter", bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + NAVY } };
    c.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    c.border = { bottom: { style: "thin", color: { argb: "FF" + GOLD } } };
  });
  ws.getRow(row).height = 32;
}
export function title(ws: any, company: any, t: string) {
  ws.getCell(1, 1).value = company?.name || "Company name not set";
  ws.getCell(1, 1).font = { name: "Playfair Display", bold: true, size: 16, color: { argb: "FF" + NAVY } };
  ws.getCell(2, 1).value = t;
  ws.getCell(2, 1).font = { name: "Inter", bold: true, size: 11, color: { argb: "FF" + GOLD } };
  ws.getCell(3, 1).value = company?.address || "";
  ws.getCell(3, 1).font = { name: "Inter", size: 9, color: { argb: "FF555555" } };
}
export const MONEY_FMT = "#,##,##0;[Red]-#,##,##0";
export const colL = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

export async function excelRegister(month: string, rows: any[], company: any, draft: boolean) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  const status = draft ? "  (DRAFT - not finalised)" : "";
  const ws = wb.addWorksheet("Payroll Register", { views: [{ state: "frozen", xSplit: 2, ySplit: 5 }] });
  title(ws, company, `Payroll Register - ${monthName(month)}${status}`);
  hdr(ws, 5, REGISTER_COLS.map((c) => c[0]));
  rows.forEach((r, i) => {
    REGISTER_COLS.forEach(([, f, money], j) => {
      const c = ws.getCell(6 + i, j + 1);
      c.value = f(r);
      c.font = { name: "Inter", size: 10 };
      if (money) c.numFmt = MONEY_FMT;
      if (j === 3) c.numFmt = "0.00";
      if (i % 2) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + CREAM } };
    });
  });
  const tr = 6 + rows.length;
  ws.getCell(tr, 2).value = "TOTAL";
  ws.getCell(tr, 2).font = { name: "Inter", bold: true };
  REGISTER_COLS.forEach(([, f, money], j) => {
    if (!money) return;
    const L = colL(j + 1);
    const c = ws.getCell(tr, j + 1);
    c.value = { formula: `SUM(${L}6:${L}${tr - 1})`, result: rows.reduce((s, r) => s + Number(f(r)), 0) };
    c.font = { name: "Inter", bold: true }; c.numFmt = MONEY_FMT;
    c.border = { top: { style: "thin", color: { argb: "FF" + NAVY } }, bottom: { style: "double", color: { argb: "FF" + NAVY } } };
  });
  [10, 26, 13, 9].concat(Array(REGISTER_COLS.length - 4).fill(12)).forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  const cols: [string, (r: any) => any][] = [
    ["Code", (r) => r.emp_code], ["Name", (r) => r.name], ["Calendar Days", (r) => r.line.calendar_days], ["Service Days", (r) => r.line.service_days],
    ["Paid Days", (r) => r.line.paid_days], ["LOP Days", (r) => r.line.lop_days], ["Full Gross", (r) => r.line.full_gross],
    ...["BASIC", "DA", "HRA", "CONVEYANCE", "SPECIAL", "STAFF_WELFARE", "OTHER"].map((k) => [k.replace("_", " ").replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()), (r: any) => E(r, k)] as [string, any]),
    ["Fee / Stipend", (r) => E(r, "FEE") + E(r, "STIPEND")], ["Incentive", (r) => r.line.incentive], ["Conveyance (actual)", (r) => r.line.conveyance_actual],
    ["Arrears", (r) => r.line.arrears], ["Probation Differential", (r) => r.line.differential], ["Leave Encashment", (r) => r.line.leave_encashment],
    ["Gross Pay", (r) => r.line.gross_pay], ["PF Wages", (r) => r.line.pf_wages], ["PF (Employee)", (r) => r.line.pf_employee], ["PF (Employer)", (r) => r.line.pf_employer],
    ["ESI Wages", (r) => r.line.esi_wages], ["ESI (Employee)", (r) => r.line.esi_employee], ["ESI (Employer)", (r) => r.line.esi_employer],
    ["PT Gross", (r) => r.line.pt_gross], ["PT", (r) => r.line.pt], ["TDS", (r) => r.line.tds], ["Advance", (r) => r.line.advance_deduction],
    ["Advance Balance", (r) => r.line.advance_balance_after], ["Total Deductions", (r) => r.line.total_deductions], ["Net Pay", (r) => r.line.net_pay],
    ["Employer Cost", (r) => r.line.employer_cost], ["Code Wages Add-back", (r) => r.line.code_wages_addback],
  ];
  const ws2 = wb.addWorksheet("Detailed", { views: [{ state: "frozen", xSplit: 2, ySplit: 5 }] });
  title(ws2, company, `Detailed Payroll - ${monthName(month)}${status}`);
  hdr(ws2, 5, cols.map((c) => c[0]));
  rows.forEach((r, i) => cols.forEach(([, f], j) => {
    const c = ws2.getCell(6 + i, j + 1); c.value = f(r); c.font = { name: "Inter", size: 10 };
    c.numFmt = j >= 6 ? MONEY_FMT : j >= 4 ? "0.00" : "General";
  }));
  cols.forEach((_, i) => { ws2.getColumn(i + 1).width = i === 1 ? 26 : 13; });

  const acols: [string, (a: any, r: any) => any][] = [
    ["Code", (_a, r) => r.emp_code], ["Name", (_a, r) => r.name], ["Working Days", (a) => a.working_days], ["Present", (a) => a.present_days],
    ["Absent", (a) => a.absent_days], ["Leave Availed", (a) => a.leave_availed], ["Leave Shortfall", (a) => a.leave_shortfall],
    ["Late Min", (a) => a.late_minutes], ["Late Allowed", (a) => a.late_allowed], ["Late Excess", (a) => a.late_excess_minutes],
    ["Early Min", (a) => a.early_minutes], ["Comp Opening", (a) => a.comp_opening], ["Comp Earned", (a) => a.comp_earned],
    ["Comp Used", (a) => a.comp_used], ["Comp Closing", (a) => a.comp_closing], ["LOP Minutes", (a) => a.lop_minutes],
    ["LOP Days", (_a, r) => r.line.lop_days], ["Leave Balance", (a) => a.leave_balance_after],
  ];
  const ws3 = wb.addWorksheet("Attendance");
  title(ws3, company, `Attendance Summary - ${monthName(month)}${status}`);
  hdr(ws3, 5, acols.map((c) => c[0]));
  rows.forEach((r, i) => acols.forEach(([, f], j) => { const c = ws3.getCell(6 + i, j + 1); c.value = f(r.line.attendance, r); c.font = { name: "Inter", size: 10 }; }));
  acols.forEach((_, i) => { ws3.getColumn(i + 1).width = i === 1 ? 26 : 12; });
  return new Blob([await wb.xlsx.writeBuffer()]);
}

export async function excelBank(month: string, rows: any[], emps: Record<string, any>) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Bank Transfer");
  hdr(ws, 1, ["Code", "Beneficiary Name", "Account Number", "IFSC", "Bank", "Amount", "Narration"]);
  rows.forEach((r, i) => {
    const e = emps[r.employee_id] || {};
    const vals = [r.emp_code, r.name, e.bank_account || "", e.ifsc || "", e.bank_name || "", r.line.net_pay, `Salary ${monthName(month)}`];
    vals.forEach((v, j) => { const c = ws.getCell(2 + i, j + 1); c.value = v; if (j === 2) c.numFmt = "@"; if (j === 5) c.numFmt = "#,##,##0"; });
  });
  const tr = rows.length + 2;
  ws.getCell(tr, 5).value = "TOTAL"; ws.getCell(tr, 5).font = { bold: true };
  ws.getCell(tr, 6).value = { formula: `SUM(F2:F${tr - 1})`, result: rows.reduce((s, r) => s + r.line.net_pay, 0) };
  ws.getCell(tr, 6).font = { bold: true };
  [10, 28, 22, 14, 18, 14, 20].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return new Blob([await wb.xlsx.writeBuffer()]);
}

// ------------------------------------------------------------------ PDF
let fontCache: Record<string, string> | null = null;
async function b64(url: string) {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
export async function pdfDoc(landscape: boolean) {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  if (!fontCache) fontCache = { reg: await b64(interRegular), semi: await b64(interSemi), bold: await b64(interBold), pf: await b64(playfair) };
  const doc = new jsPDF({ orientation: landscape ? "landscape" : "portrait", unit: "mm", format: "a4" });
  for (const [file, data, name, style] of [["Inter-R.ttf", fontCache.reg, "Inter", "normal"], ["Inter-S.ttf", fontCache.semi, "InterSemi", "normal"],
    ["Inter-B.ttf", fontCache.bold, "Inter", "bold"], ["PF.ttf", fontCache.pf, "Playfair", "bold"]] as string[][]) {
    doc.addFileToVFS(file, data); doc.addFont(file, name, style);
  }
  return { doc, autoTable };
}
export function footer(doc: any, draft: boolean) {
  const n = doc.getNumberOfPages();
  const w = doc.internal.pageSize.getWidth(), h = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    if (draft) {
      doc.saveGraphicsState();
      doc.setGState(new doc.GState({ opacity: 0.12 }));
      doc.setFont("Inter", "bold"); doc.setFontSize(60); doc.setTextColor(200, 30, 30);
      doc.text("DRAFT", w / 2, h / 2, { align: "center", angle: 30 });
      doc.restoreGraphicsState();
    }
    doc.setFont("Inter", "normal"); doc.setFontSize(7); doc.setTextColor(136, 136, 136);
    doc.text(`Page ${i} of ${n}`, w - 12, h - 8, { align: "right" });
  }
}
export function heading(doc: any, company: any, t: string, x: number) {
  if (company?.logo && company.logo_w && company.logo_h) {
    const w = doc.internal.pageSize.getWidth();
    let lw = 30, lh = (company.logo_h / company.logo_w) * 30;
    if (lh > 16) { lh = 16; lw = (company.logo_w / company.logo_h) * 16; }
    try { doc.addImage(company.logo, company.logo.startsWith("data:image/png") ? "PNG" : "JPEG", w - x - lw, 8, lw, lh); } catch { /* bad image: skip */ }
  }
  doc.setFont("Playfair", "bold"); doc.setFontSize(15); doc.setTextColor(13, 27, 42);
  doc.text(company?.name || "Company name not set", x, 16);
  doc.setFont("Inter", "normal"); doc.setFontSize(8); doc.setTextColor(85, 85, 85);
  doc.text(company?.address || "", x, 21);
  doc.setFont("InterSemi", "normal"); doc.setFontSize(10.5); doc.setTextColor(201, 168, 76);
  doc.text(t, x, 28);
}

export async function pdfRegister(month: string, rows: any[], company: any, draft: boolean) {
  const { doc, autoTable } = await pdfDoc(true);
  heading(doc, company, `Payroll Register - ${monthName(month)}${draft ? " (DRAFT - not finalised)" : ""}`, 10);
  const short: Record<string, string> = { "Advance Deduction": "Advance", "Employee Name": "Name" };
  const head = [REGISTER_COLS.map((c) => short[c[0]] || c[0])];
  const body = rows.map((r) => REGISTER_COLS.map(([, f, money], j) => (money ? inr(f(r)) : j === 3 ? Number(f(r)).toFixed(2) : String(f(r)))));
  const tot = ["", "TOTAL", "", "", ...REGISTER_COLS.slice(4).map(([, f]) => inr(rows.reduce((s, r) => s + Number(f(r)), 0)))];
  autoTable(doc, {
    head, body, foot: [tot], startY: 33, margin: { left: 10, right: 10 }, theme: "plain",
    styles: { font: "Inter", fontSize: 6.8, cellPadding: 1.4, textColor: [29, 39, 51] },
    headStyles: { fillColor: [13, 27, 42], textColor: 255, font: "InterSemi" },
    footStyles: { font: "Inter", fontStyle: "bold", fillColor: [250, 247, 240], lineWidth: { top: 0.4 }, lineColor: [13, 27, 42] },
    alternateRowStyles: { fillColor: [250, 247, 240] },
    columnStyles: Object.fromEntries(REGISTER_COLS.map((_, j) => [j, j >= 3 ? { halign: "right" } : {}])),
    didParseCell: (d: any) => { if ((d.section === "head" || d.section === "foot") && d.column.index >= 3) d.cell.styles.halign = "right"; },
  });
  footer(doc, draft);
  return doc.output("blob");
}

const EARN = [["BASIC", "Basic"], ["DA", "Dearness Allowance"], ["HRA", "House Rent Allowance"], ["CONVEYANCE", "Conveyance Allowance"],
  ["SPECIAL", "Special Allowance"], ["STAFF_WELFARE", "Staff Welfare Allowance"], ["OTHER", "Other Allowance"], ["FEE", "Professional Fee"], ["STIPEND", "Stipend"], ["REMUNERATION", "Partner Remuneration"]];

export async function pdfPayslips(month: string, rows: any[], company: any, draft: boolean, cats: Record<string, any>, emps: Record<string, any>) {
  const { doc, autoTable } = await pdfDoc(false);
  const navy: [number, number, number] = [13, 27, 42], gold: [number, number, number] = [201, 168, 76], cream: [number, number, number] = [250, 247, 240];
  rows.forEach((r, idx) => {
    if (idx) doc.addPage();
    const l = r.line;
    const e = { ...(emps[r.employee_id] || {}), ...(l.employee || {}) };
    if (!e.bank_last4 && e.bank_account) e.bank_last4 = String(e.bank_account).slice(-4);
    const cat = cats[r.category] || {};
    heading(doc, company, `${cat.payslip_title || "Payslip"} for ${monthName(month)}`, 15);
    const info: string[][] = [
      ["Code", r.emp_code, "Name", r.name], ["Designation", e.designation || "-", "Department", e.department || "-"],
      ["Date of Joining", (e.doj || "").split("-").reverse().join("-"), "PAN", e.pan || "-"],
      ["Bank A/c", e.bank_last4 ? "XXXX" + e.bank_last4 : "-", "IFSC", e.ifsc || "-"],
      ["Paid Days", `${Number(l.paid_days).toFixed(2)} of ${l.calendar_days}`, "LOP Days", Number(l.lop_days).toFixed(2)],
    ];
    if (r.category === "EMPLOYEE") info.push(["UAN", e.uan || "-", "ESI IP No.", e.esi_ip || "-"]);
    if (r.category === "ARTICLE" && e.article_start) {
      const yrs = Math.floor((Date.parse(month + "-01") - Date.parse(e.article_start)) / (365 * 86400000)) + 1;
      info.push(["Course", e.article_course || "-", "Articleship Year", `Year ${yrs}`]);
    }
    autoTable(doc, { body: info, startY: 33, margin: { left: 15, right: 15 }, theme: "plain",
      styles: { font: "Inter", fontSize: 8.5, cellPadding: 1.6, fillColor: cream },
      columnStyles: { 0: { font: "InterSemi", textColor: navy, cellWidth: 30 }, 1: { cellWidth: 55 }, 2: { font: "InterSemi", textColor: navy, cellWidth: 30 } },
      tableLineColor: gold, tableLineWidth: 0.3 });
    const earn: [string, number][] = EARN.filter(([k]) => Number(l.earned?.[k] || 0)).map(([k, lbl]) => [lbl, Number(l.earned[k])]);
    for (const [k, lbl] of [["incentive", "Incentive"], ["conveyance_actual", "Conveyance (actuals)"], ["arrears", "Arrears"], ["differential", "Probation Differential"], ["leave_encashment", "Leave Encashment"], ["overtime", "Overtime"]])
      if (Number(l[k])) earn.push([lbl, Number(l[k])]);
    const ded: [string, number][] = ([["pf_employee", "Provident Fund"], ["esi_employee", "ESI"], ["pt", "Professional Tax"], ["tds", "TDS"], ["advance_deduction", "Salary Advance Recovery"]] as [string, string][])
      .filter(([k]) => Number(l[k])).map(([k, lbl]) => [lbl, Number(l[k])]);
    const n = Math.max(earn.length, ded.length, 1);
    const body: string[][] = [];
    for (let i = 0; i < n; i++) body.push([earn[i]?.[0] || "", earn[i] ? inr(earn[i][1]) : "", ded[i]?.[0] || "", ded[i] ? inr(ded[i][1]) : ""]);
    autoTable(doc, { head: [["Earnings", "Amount (Rs)", "Deductions", "Amount (Rs)"]], body,
      foot: [["Gross Earnings", inr(l.gross_pay), "Total Deductions", inr(l.total_deductions)]],
      startY: (doc as any).lastAutoTable.finalY + 5, margin: { left: 15, right: 15 }, theme: "plain",
      styles: { font: "Inter", fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: navy, textColor: 255, font: "InterSemi" },
      footStyles: { font: "Inter", fontStyle: "bold", lineWidth: { top: 0.4 }, lineColor: navy },
      columnStyles: { 0: { cellWidth: 55 }, 1: { cellWidth: 35, halign: "right" }, 2: { cellWidth: 55 }, 3: { cellWidth: 35, halign: "right" } },
      didParseCell: (d: any) => { if ([1, 3].includes(d.column.index)) d.cell.styles.halign = "right"; },
      tableLineColor: gold, tableLineWidth: 0.3 });
    let y = (doc as any).lastAutoTable.finalY + 5;
    doc.setFillColor(...cream); doc.setDrawColor(...navy); doc.setLineWidth(0.4); doc.rect(15, y, 180, 16, "FD");
    doc.setFont("Inter", "bold"); doc.setFontSize(11); doc.setTextColor(...navy);
    doc.text("NET PAY", 18, y + 6); doc.text("Rs " + inr(l.net_pay), 192, y + 6, { align: "right" });
    doc.setFont("Inter", "normal"); doc.setFontSize(8.5); doc.text(words(l.net_pay), 18, y + 12.5);
    y += 23;
    doc.setFontSize(8); doc.setTextColor(85, 85, 85);
    if (r.category === "EMPLOYEE") {
      const t = `Employer contributions (not deducted): PF Rs ${inr(l.pf_employer)}, ESI Rs ${inr(l.esi_employer)}. Leave balance: ${Number(l.attendance.leave_balance_after).toFixed(2)} day(s). Compensatory minutes carried: ${l.attendance.comp_closing}.`;
      doc.text(doc.splitTextToSize(t, 180), 15, y); y += 10;
    }
    if ((r.category === "PROFESSIONAL" || r.category === "PARTNER") && l.tds) { doc.text(doc.splitTextToSize(`TDS deducted at ${Number(e.tds_rate || 0)}%. ${cat.tds_section_label || ""}`, 180), 15, y); y += 10; }
    if (r.category === "EMPLOYEE" && l.salary_tax) {
      const st = l.salary_tax;
      doc.text(doc.splitTextToSize(`Income tax (${st.regime === "OLD" ? "old" : "new"} regime): projected salary for the year Rs ${inr(st.projected_gross)}, estimated tax Rs ${inr(st.annual_tax)}. TDS this month Rs ${inr(l.tds)}.`, 180), 15, y); y += 10;
    }
    doc.text("This is a computer-generated statement.", 15, y + 2);
  });
  if (!rows.length) doc.text("No lines.", 15, 40);
  footer(doc, draft);
  return doc.output("blob");
}

// ------------------------------------------------------------------ Form 149 working
/** Payments to consultants where the firm chose not to deduct TDS, for a Form 149 (old Form 26A) filing after year end. */
export async function excelForm149(fyLabelText: string, lines: any[], company: any) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  const sum = wb.addWorksheet("By payee");
  const det = wb.addWorksheet("Monthly detail");
  const asDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const monthEnd = (mon: string) => { const [y, m] = mon.split("-").map(Number); return new Date(Date.UTC(y, m, 0)); };
  const INPUT = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF4CC" } };

  const payees: { name: string; pan: string }[] = [];
  for (const l of lines) if (!payees.some((p) => p.pan === (l.employee?.pan || "") && p.name === l.name)) payees.push({ name: l.name, pan: l.employee?.pan || "" });
  payees.sort((a, b) => a.name.localeCompare(b.name));
  const sorted = [...lines].sort((a, b) => (a.name + a.month).localeCompare(b.name + b.month));

  // Summary sheet
  title(sum, company, `TDS not deducted: working for Form 149, FY ${fyLabelText}`);
  const sh = ["Payee", "PAN", "Fees credited", "TDS not deducted", "Interest end date (enter)", "Interest @ 1% p.m.", "Payee's ITR acknowledgement no. (enter)", "Payee's tax paid on this income (enter)"];
  hdr(sum, 5, sh);
  const firstD = 6, lastD = 5 + sorted.length;
  payees.forEach((p, i) => {
    const r = 6 + i;
    sum.getCell(r, 1).value = p.name;
    sum.getCell(r, 2).value = p.pan;
    const tot = (k: string) => sorted.filter((l) => l.name === p.name).reduce((s, l) => s + Number(l[k] || 0), 0);
    sum.getCell(r, 3).value = { formula: `SUMIFS('Monthly detail'!D${firstD}:D${lastD},'Monthly detail'!B${firstD}:B${lastD},A${r})`, result: tot("gross_pay") };
    sum.getCell(r, 4).value = { formula: `SUMIFS('Monthly detail'!F${firstD}:F${lastD},'Monthly detail'!B${firstD}:B${lastD},A${r})`, result: tot("tds_not_deducted") };
    sum.getCell(r, 5).fill = INPUT as any; sum.getCell(r, 5).numFmt = "dd-mm-yyyy";
    sum.getCell(r, 6).value = { formula: `SUMIFS('Monthly detail'!J${firstD}:J${lastD},'Monthly detail'!B${firstD}:B${lastD},A${r})`, result: 0 };
    sum.getCell(r, 7).fill = INPUT as any; sum.getCell(r, 7).numFmt = "@";
    sum.getCell(r, 8).fill = INPUT as any;
    for (const c of [3, 4, 6, 8]) sum.getCell(r, c).numFmt = MONEY_FMT;
  });
  const st = 6 + payees.length;
  sum.getCell(st, 1).value = "TOTAL";
  for (const c of [3, 4, 6]) { sum.getCell(st, c).value = { formula: `SUM(${colL(c)}6:${colL(c)}${st - 1})` }; sum.getCell(st, c).numFmt = MONEY_FMT; }
  sum.getRow(st).font = { name: "Inter", bold: true };
  const notes = [
    "Yellow cells are for you to fill in. Interest and months are worked out once the interest end date is entered.",
    "Only finalised months are included. The date TDS was deductible is taken as the last day of the month the fee was credited; change it if the fee was paid or credited earlier.",
    "Interest is counted at 1% for every month or part of a month, from the month TDS was deductible to the month of the end date. Check the end date the Act requires (payee's return filing date or date of tax payment) before filing.",
    "Form 149 also needs an accountant's certificate that the payee filed the return including this income and paid tax on it. Collect each payee's acknowledgement and tax payment details.",
  ];
  notes.forEach((n, i) => { const c = sum.getCell(st + 2 + i, 1); c.value = n; c.font = { name: "Inter", size: 9, italic: true, color: { argb: "FF555555" } }; });
  [30, 14, 16, 16, 18, 16, 26, 20].forEach((w, i) => { sum.getColumn(i + 1).width = w; });

  // Detail sheet
  title(det, company, `Monthly detail, FY ${fyLabelText}`);
  hdr(det, 5, ["Month", "Payee", "PAN", "Fees credited", "TDS rate", "TDS not deducted", "Date TDS was deductible", "Interest end date", "Months", "Interest @ 1% p.m."]);
  sorted.forEach((l, i) => {
    const r = firstD + i;
    const pr = 6 + payees.findIndex((p) => p.name === l.name);
    det.getCell(r, 1).value = asDate(l.month + "-01"); det.getCell(r, 1).numFmt = "mmm-yyyy";
    det.getCell(r, 2).value = l.name;
    det.getCell(r, 3).value = l.employee?.pan || "";
    det.getCell(r, 4).value = l.gross_pay; det.getCell(r, 4).numFmt = MONEY_FMT;
    det.getCell(r, 5).value = Number(l.employee?.tds_rate || 0) / 100; det.getCell(r, 5).numFmt = "0%";
    det.getCell(r, 6).value = l.tds_not_deducted; det.getCell(r, 6).numFmt = MONEY_FMT;
    det.getCell(r, 7).value = monthEnd(l.month); det.getCell(r, 7).numFmt = "dd-mm-yyyy";
    det.getCell(r, 8).value = { formula: `IF('By payee'!E${pr}="","",'By payee'!E${pr})` }; det.getCell(r, 8).numFmt = "dd-mm-yyyy";
    det.getCell(r, 9).value = { formula: `IF(H${r}="","",MAX(0,(YEAR(H${r})-YEAR(G${r}))*12+MONTH(H${r})-MONTH(G${r})+1))` };
    det.getCell(r, 10).value = { formula: `IF(H${r}="",0,ROUND(F${r}*1%*I${r},0))`, result: 0 }; det.getCell(r, 10).numFmt = MONEY_FMT;
  });
  const dt = lastD + 1;
  det.getCell(dt, 3).value = "TOTAL";
  for (const c of [4, 6, 10]) { det.getCell(dt, c).value = { formula: `SUM(${colL(c)}${firstD}:${colL(c)}${lastD})` }; det.getCell(dt, c).numFmt = MONEY_FMT; }
  det.getRow(dt).font = { name: "Inter", bold: true };
  [11, 30, 14, 16, 10, 16, 16, 16, 9, 16].forEach((w, i) => { det.getColumn(i + 1).width = w; });
  return new Blob([await wb.xlsx.writeBuffer()]);
}
