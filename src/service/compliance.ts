/** Statutory files and registers built from finalised payroll lines. */
import * as E from "../engine/engine";
import { colL, excel, footer, hdr, heading, inr, MONEY_FMT, monthName, pdfDoc, title, words } from "./exports";

const r0 = E.r0;
const dmy = (s: string) => s.split("-").reverse().join("/");

// ------------------------------------------------------------------ PF ECR (EPFO ECR 2.0, 11 fields separated by #~#)
export type EcrSettings = { eps_wage_ceiling: number; edli_wage_ceiling: number; eps_rate: number };
export function ecrText(lines: any[], emps: Record<string, any>, s: EcrSettings) {
  const out: string[] = [], problems: string[] = [];
  const rows: any[] = [];
  for (const l of lines) {
    if (!(Number(l.pf_employee) > 0 || Number(l.pf_wages) > 0)) continue;
    const e = emps[l.employee_id] || {};
    const uan = String(l.employee?.uan || e.uan || "").trim();
    if (!/^\d{12}$/.test(uan)) { problems.push(`${l.name}: UAN missing or not 12 digits.`); continue; }
    const name = String(l.name).toUpperCase().replace(/[^A-Z. ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 85);
    const epf = r0(l.pf_wages);
    const epsMember = e.eps_member !== false;
    const eps = epsMember ? Math.min(epf, s.eps_wage_ceiling) : 0;
    const edli = Math.min(epf, s.edli_wage_ceiling);
    const ee = r0(l.pf_employee);
    const epsC = r0((eps * s.eps_rate) / 100);
    const er = r0(l.pf_employer) - epsC;
    const ncp = Math.min(l.calendar_days, Math.round(Number(l.lop_days) + (l.calendar_days - l.service_days)));
    const f = [uan, name, r0(l.gross_pay), epf, eps, edli, ee, epsC, er, ncp, 0];
    out.push(f.join("#~#"));
    rows.push({ name, uan, gross: f[2], epf, eps, edli, ee, epsC, er, ncp });
  }
  return { text: out.join("\n") + (out.length ? "\n" : ""), problems, rows };
}

// ------------------------------------------------------------------ ESIC monthly contribution sheet
export async function esicSheet(month: string, lines: any[], emps: Record<string, any>) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  const head = ["IP Number (10 Digits)", "IP Name (Only Alphabets and Space)", "No of Days for which wages paid/payable during the month",
    "Total Monthly Wages", "Reason Code for Zero workings days (numeric only; provide 0 for all other reasons)", "Last Working Day (Format DD/MM/YYYY)"];
  hdr(ws, 1, head);
  const problems: string[] = [];
  let r = 2;
  const me_ = E.monthEnd(month + "-01"), ms = E.monthStart(month + "-01");
  for (const l of lines) {
    const e = emps[l.employee_id] || {};
    const covered = Number(l.esi_wages) > 0 || Number(l.esi_employee) > 0;
    if (!covered) continue;
    const ip = String(l.employee?.esi_ip || e.esi_ip || "").trim();
    if (!/^\d{10}$/.test(ip)) { problems.push(`${l.name}: ESI IP number missing or not 10 digits.`); continue; }
    const days = Math.ceil(Number(l.paid_days) - 1e-9);
    const left = e.dol && e.dol >= ms && e.dol <= me_;
    const reason = days === 0 ? (left ? 2 : 1) : left ? 2 : 0;
    const vals = [ip, String(l.name).replace(/[^A-Za-z ]/g, " ").replace(/\s+/g, " ").trim(), days, r0(l.esi_wages), reason, left ? dmy(e.dol) : ""];
    vals.forEach((v, j) => { const c = ws.getCell(r, j + 1); c.value = v; if (j === 0 || j === 5) c.numFmt = "@"; });
    r++;
  }
  [16, 30, 18, 16, 22, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const note = wb.addWorksheet("Read me");
  note.getCell(1, 1).value = `ESIC monthly contribution for ${monthName(month)}. Upload "Sheet1" on the ESIC portal (File monthly contribution > upload).`;
  note.getCell(2, 1).value = "Reason codes used: 0 = none, 1 = on leave (no wages), 2 = left service. If the portal asks for an .xls file, open this file and save it as Excel 97-2003.";
  note.getColumn(1).width = 120;
  return { blob: new Blob([await wb.xlsx.writeBuffer()]), problems, count: r - 2 };
}

// ------------------------------------------------------------------ registers pack
const CODE: Record<string, string> = { PRESENT: "P", ABSENT: "A", HALF_DAY: "HD", LEAVE: "L", HALF_LEAVE: "HL" };
export async function registersBook(months: string[], linesByMonth: Record<string, any[]>, attByMonth: Record<string, any[]>,
  company: any, holidays: Record<string, string>, weeklyOffs: number[]) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  // Register of wages
  const w = wb.addWorksheet("Register of Wages");
  title(w, company, `Register of wages: ${monthName(months[0])} to ${monthName(months[months.length - 1])}`);
  const wh = ["Month", "Code", "Name", "Designation", "Paid days", "Basic", "DA", "HRA", "Other allowances", "Fee / Stipend / Remuneration",
    "Incentive", "Arrears", "Leave encashment", "Gross earned", "PF", "ESI", "PT", "TDS", "Advance recovery", "Total deductions", "Net paid", "Employer PF", "Employer ESI"];
  hdr(w, 5, wh);
  let r = 6;
  for (const m of months) for (const l of linesByMonth[m] || []) {
    const e = l.earned || {};
    const vals = [monthName(m), l.emp_code, l.name, l.employee?.designation || "", Number(l.paid_days),
      e.BASIC || 0, e.DA || 0, e.HRA || 0, (e.CONVEYANCE || 0) + (e.SPECIAL || 0) + (e.STAFF_WELFARE || 0) + (e.OTHER || 0) + Number(l.conveyance_actual || 0),
      (e.FEE || 0) + (e.STIPEND || 0) + (e.REMUNERATION || 0), l.incentive, Number(l.arrears) + Number(l.differential || 0), l.leave_encashment,
      l.gross_pay, l.pf_employee, l.esi_employee, l.pt, l.tds, l.advance_deduction, l.total_deductions, l.net_pay, l.pf_employer, l.esi_employer];
    vals.forEach((v, j) => { const c = w.getCell(r, j + 1); c.value = v; if (j >= 5) c.numFmt = MONEY_FMT; if (j === 4) c.numFmt = "0.00"; });
    r++;
  }
  if (r > 6) { w.getCell(r, 3).value = "TOTAL"; for (let j = 6; j <= wh.length; j++) { w.getCell(r, j).value = { formula: `SUM(${colL(j)}6:${colL(j)}${r - 1})` }; w.getCell(r, j).numFmt = MONEY_FMT; } w.getRow(r).font = { bold: true }; }
  [12, 9, 24, 18, 8, ...Array(18).fill(12)].forEach((x, i) => { w.getColumn(i + 1).width = x; });
  w.views = [{ state: "frozen", ySplit: 5, xSplit: 3 }];

  // Muster roll / attendance register
  const a = wb.addWorksheet("Muster Roll");
  title(a, company, "Muster roll (attendance register)");
  let ar = 5;
  for (const m of months) {
    const dim = E.daysInMonth(m + "-01");
    a.getCell(ar, 1).value = monthName(m); a.getCell(ar, 1).font = { bold: true, size: 11 }; ar++;
    hdr(a, ar, ["Code", "Name", ...Array.from({ length: dim }, (_, i) => String(i + 1)), "Present", "Leave", "Absent / LOP days", "Paid days"]);
    ar++;
    for (const l of linesByMonth[m] || []) {
      const att = (attByMonth[m] || []).find((x: any) => x.emp_id === l.employee_id);
      const cells: string[] = [];
      for (let d = 1; d <= dim; d++) {
        const day = `${m}-${String(d).padStart(2, "0")}`;
        const rec = att?.days?.[String(d).padStart(2, "0")];
        const doj = l.employee?.doj || "";
        if (doj && day < doj) { cells.push("-"); continue; }
        if (holidays[day]) cells.push("H");
        else if (weeklyOffs.includes(E.weekday(day))) cells.push("WO");
        else if (rec?.s) cells.push(CODE[rec.s] || rec.s);
        else if (rec?.i && rec?.o) cells.push("P");
        else if (rec?.i || rec?.o) cells.push("?");
        else cells.push(l.category === "PARTNER" ? "" : "A");
      }
      const at = l.attendance || {};
      const vals = [l.emp_code, l.name, ...cells, Number(at.present_days || 0), Number(at.leave_availed || 0), Number(l.lop_days || 0), Number(l.paid_days || 0)];
      vals.forEach((v, j) => { const c = a.getCell(ar, j + 1); c.value = v; if (j >= 2 && j < 2 + dim) c.alignment = { horizontal: "center" }; });
      ar++;
    }
    ar++;
  }
  a.getColumn(1).width = 9; a.getColumn(2).width = 22;
  for (let j = 3; j <= 33; j++) a.getColumn(j).width = 4.2;
  a.getCell(ar + 1, 1).value = "P present, A absent, L leave, HL half-day leave, HD half day, WO weekly off, H holiday, ? one punch only, - not yet joined.";

  // Register of deductions and advances
  const d = wb.addWorksheet("Register of Deductions");
  title(d, company, "Register of deductions (statutory deductions and recovery of advances)");
  hdr(d, 5, ["Month", "Code", "Name", "Deduction", "Amount", "Basis / authority"]);
  let dr = 6;
  const add = (m: string, l: any, what: string, amt: number, basis: string) => {
    if (!amt) return;
    [monthName(m), l.emp_code, l.name, what, amt, basis].forEach((v, j) => { const c = d.getCell(dr, j + 1); c.value = v; if (j === 4) c.numFmt = MONEY_FMT; });
    dr++;
  };
  for (const m of months) for (const l of linesByMonth[m] || []) {
    add(m, l, "Provident fund (employee)", l.pf_employee, `Code on Social Security, 2020: 12% of PF wages Rs ${inr(l.pf_wages)}`);
    add(m, l, "ESI (employee)", l.esi_employee, `Code on Social Security, 2020: 0.75% of ESI wages Rs ${inr(l.esi_wages)}`);
    add(m, l, "Professional tax", l.pt, "Tamil Nadu Urban Local Bodies Act, 1998: half-yearly slab");
    add(m, l, "Income tax (TDS)", l.tds, l.category === "EMPLOYEE" ? "Income-tax Act, 2025 s.392" : l.category === "PARTNER" ? "Income-tax Act, 2025 s.393(3)" : "Income-tax Act, 2025 s.393(1)");
    for (const x of l.advance_allocation || []) add(m, l, "Recovery of salary advance / loan", x.amount, `Instalment as agreed; balance after Rs ${inr(x.balance_after)}`);
  }
  [12, 9, 24, 30, 12, 60].forEach((x, i) => { d.getColumn(i + 1).width = x; });
  return new Blob([await wb.xlsx.writeBuffer()]);
}

// ------------------------------------------------------------------ fee / remuneration vouchers
export async function vouchersPdf(month: string, lines: any[], company: any, cats: Record<string, any>) {
  const { doc, autoTable } = await pdfDoc(false);
  const navy: [number, number, number] = [13, 27, 42], gold: [number, number, number] = [201, 168, 76];
  const list = lines.filter((l) => l.category === "PROFESSIONAL" || l.category === "PARTNER");
  list.forEach((l, i) => {
    if (i) doc.addPage();
    const cat = cats[l.category] || {};
    heading(doc, company, `${l.category === "PARTNER" ? "Partner remuneration" : "Professional fee"} voucher - ${monthName(month)}`, 15);
    const rows: string[][] = [
      ["Payee", l.name], ["Code", l.emp_code], ["PAN", l.employee?.pan || "-"],
      ["Bank", `${l.employee?.bank_name || "-"} · A/c XXXX${l.employee?.bank_last4 || ""} · ${l.employee?.ifsc || ""}`],
      [l.category === "PARTNER" ? "Remuneration" : "Fee", "Rs " + inr(l.gross_pay)],
      ["TDS deducted", "Rs " + inr(l.tds) + (l.tds ? ` (${l.employee?.tds_rate}%)` : "")],
    ];
    if (Number(l.tds_not_deducted)) rows.push(["TDS not deducted (Form 149)", "Rs " + inr(l.tds_not_deducted)]);
    if (Number(l.advance_deduction)) rows.push(["Advance recovered", "Rs " + inr(l.advance_deduction)]);
    rows.push(["Net payable", "Rs " + inr(l.net_pay)]);
    autoTable(doc, { body: rows, startY: 34, margin: { left: 15, right: 15 }, theme: "plain",
      styles: { font: "Inter", fontSize: 10, cellPadding: 2.2 }, columnStyles: { 0: { font: "InterSemi", textColor: navy, cellWidth: 55 } },
      tableLineColor: gold, tableLineWidth: 0.3 });
    let y = (doc as any).lastAutoTable.finalY + 8;
    doc.setFont("Inter", "normal"); doc.setFontSize(8.5); doc.setTextColor(85, 85, 85);
    doc.text(doc.splitTextToSize(cat.tds_section_label || "", 180), 15, y); y += 10;
    doc.text(doc.splitTextToSize("Net payable in words: " + words(l.net_pay), 180), 15, y);
    y += 24;
    doc.setTextColor(13, 27, 42);
    doc.text("Prepared by", 15, y); doc.text("Approved by", 85, y); doc.text("Received by", 155, y);
  });
  if (!list.length) { doc.setFont("Inter", "normal"); doc.text("No consultant or partner payments this month.", 15, 40); }
  footer(doc, false);
  return doc.output("blob");
}

// ------------------------------------------------------------------ tax computation (working for Form 130 Part B)
export async function taxComputationPdf(company: any, emp: any, fyText: string, months: { month: string; gross: number; tds: number; pt: number }[],
  projectionNote: string, chosen: any, other: any) {
  const { doc, autoTable } = await pdfDoc(false);
  const navy: [number, number, number] = [13, 27, 42], gold: [number, number, number] = [201, 168, 76];
  heading(doc, company, `Salary and tax computation - tax year ${fyText}`, 15);
  autoTable(doc, { body: [["Employee", `${emp.name} (${emp.emp_code})`], ["PAN", emp.pan || "-"], ["Regime", chosen.regime === "OLD" ? "Old regime (opted)" : "New regime"]],
    startY: 34, margin: { left: 15, right: 15 }, theme: "plain", styles: { font: "Inter", fontSize: 9.5, cellPadding: 1.6 },
    columnStyles: { 0: { font: "InterSemi", textColor: navy, cellWidth: 40 } } });
  autoTable(doc, { head: [["Month", "Salary (Rs)", "Professional tax (Rs)", "TDS (Rs)"]],
    body: months.map((m) => [monthName(m.month), inr(m.gross), inr(m.pt), inr(m.tds)]),
    foot: [["Total so far", inr(months.reduce((a, m) => a + m.gross, 0)), inr(months.reduce((a, m) => a + m.pt, 0)), inr(months.reduce((a, m) => a + m.tds, 0))]],
    startY: (doc as any).lastAutoTable.finalY + 5, margin: { left: 15, right: 15 }, theme: "plain",
    styles: { font: "Inter", fontSize: 9, cellPadding: 1.5 }, headStyles: { fillColor: navy, textColor: 255, font: "InterSemi" },
    footStyles: { font: "Inter", fontStyle: "bold", lineWidth: { top: 0.4 }, lineColor: navy },
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } },
    didParseCell: (d: any) => { if (d.column.index > 0) d.cell.styles.halign = "right"; } });
  const comp = (res: any, label: string) => {
    autoTable(doc, { head: [[label, "Rs"]], body: res.lines.map(([k, v]: [string, number]) => [k, inr(v)]),
      startY: (doc as any).lastAutoTable.finalY + 6, margin: { left: 15, right: 15 }, theme: "plain",
      styles: { font: "Inter", fontSize: 9, cellPadding: 1.5 }, headStyles: { fillColor: navy, textColor: 255, font: "InterSemi" },
      columnStyles: { 1: { halign: "right", cellWidth: 40 } }, didParseCell: (d: any) => { if (d.column.index === 1) d.cell.styles.halign = "right"; },
      tableLineColor: gold, tableLineWidth: 0.2 });
  };
  comp(chosen, `Computation - ${chosen.regime === "OLD" ? "old" : "new"} regime (used for TDS)`);
  comp(other, `For comparison - ${other.regime === "OLD" ? "old" : "new"} regime`);
  const y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFont("Inter", "normal"); doc.setFontSize(8); doc.setTextColor(85, 85, 85);
  doc.text(doc.splitTextToSize(projectionNote + " This is a working, not the certificate: Form 130 (earlier Form 16) is generated from TRACES after the quarterly statement in Form 138 is filed.", 180), 15, y);
  footer(doc, false);
  return doc.output("blob");
}

// ------------------------------------------------------------------ full & final statement
export async function fnfPdf(company: any, s: any) {
  const { doc, autoTable } = await pdfDoc(false);
  const navy: [number, number, number] = [13, 27, 42], gold: [number, number, number] = [201, 168, 76];
  heading(doc, company, "Full and final settlement statement", 15);
  autoTable(doc, { body: [["Name", `${s.name} (${s.emp_code})`], ["Date of joining", dmy(s.doj)], ["Last working day", dmy(s.last_day)],
    ["Reason", s.reason_label], ["Service", `${s.service.years} years ${s.service.months} months ${s.service.days} days`]],
    startY: 34, margin: { left: 15, right: 15 }, theme: "plain", styles: { font: "Inter", fontSize: 9.5, cellPadding: 1.6 },
    columnStyles: { 0: { font: "InterSemi", textColor: navy, cellWidth: 45 } } });
  autoTable(doc, { head: [["Particulars", "Basis", "Amount (Rs)"]], body: s.items.map((i: any) => [i.label, i.basis, inr(i.amount)]),
    foot: [["Net payable", "", inr(s.net)]], startY: (doc as any).lastAutoTable.finalY + 6, margin: { left: 15, right: 15 }, theme: "plain",
    styles: { font: "Inter", fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: navy, textColor: 255, font: "InterSemi" },
    footStyles: { font: "Inter", fontStyle: "bold", lineWidth: { top: 0.4 }, lineColor: navy },
    columnStyles: { 1: { cellWidth: 85, textColor: [85, 85, 85], fontSize: 8 }, 2: { halign: "right", cellWidth: 30 } },
    didParseCell: (d: any) => { if (d.column.index === 2) d.cell.styles.halign = "right"; }, tableLineColor: gold, tableLineWidth: 0.2 });
  let y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFont("Inter", "normal"); doc.setFontSize(8); doc.setTextColor(85, 85, 85);
  for (const n of s.notes) { const t = doc.splitTextToSize("• " + n, 180); doc.text(t, 15, y); y += t.length * 3.6 + 1; }
  y += 16; doc.setTextColor(13, 27, 42); doc.setFontSize(9);
  doc.text("Prepared by", 15, y); doc.text("Approved by", 85, y); doc.text("Received in full and final settlement", 140, y);
  footer(doc, false);
  return doc.output("blob");
}
