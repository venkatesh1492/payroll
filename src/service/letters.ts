/** HR letters (drafted from the employee record, edited by Admin, issued with a QR code that anyone can check) and the office check-in poster. */
import * as X from "./exports";

export const LETTER_TYPES: Record<string, { title: string; code: string }> = {
  OFFER: { title: "Offer Letter", code: "OFF" },
  APPOINTMENT: { title: "Appointment Letter", code: "APP" },
  CONFIRMATION: { title: "Confirmation Letter", code: "CNF" },
  EXPERIENCE: { title: "Experience Certificate", code: "EXP" },
  RELIEVING: { title: "Relieving Letter", code: "REL" },
  SALARY_CERTIFICATE: { title: "Salary Certificate", code: "SAL" },
};

const d = (iso?: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("-") : "");
const LABELS: Record<string, string> = { BASIC: "Basic", DA: "Dearness Allowance", HRA: "House Rent Allowance", CONVEYANCE: "Conveyance Allowance",
  SPECIAL: "Special Allowance", STAFF_WELFARE: "Staff Welfare Allowance", OTHER: "Other Allowance", FEE: "Professional Fee", STIPEND: "Stipend", REMUNERATION: "Remuneration" };
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** Placeholders in [square brackets] must be replaced before a letter can be issued. */
export const hasPlaceholders = (t: string) => /\[[^\]]{2,60}\]/.test(t);

export function draftLetter(type: string, c: any) {
  const e = c.e, co = c.company || {};
  const firm = co.name || "[firm name]";
  const pos = e.designation || "[designation]";
  const he = "[he/she]", his = "[his/her]";
  const ctcLine = `Rs ${X.inr(c.ctc)} per month (Rupees ${X.words(c.ctc).replace(/^Rupees /, "").replace(/ Only$/, "")} only)`;
  const breakup = c.structure ? Object.entries<number>(c.structure.components).filter(([, v]) => v).map(([k, v]) => `    ${LABELS[k] || k}: Rs ${X.inr(v)}`).join("\n") : "";
  const att = c.settings?.attendance || {}, lv = c.settings?.leave || {};
  const probMonths = Number(c.settings?.payroll?.probation_months || 0);
  const out = (subject: string, body: string) => ({ type, title: LETTER_TYPES[type].title, subject, body, signatory: co.signatory || "", signatory_title: co.signatory_title || "",
    placeholders: hasPlaceholders(body) });
  switch (type) {
    case "OFFER":
      return out(`Offer of employment as ${pos}`, `Dear ${e.name},

We are pleased to offer you the position of ${pos}${e.department ? ` in our ${e.department} team` : ""} at ${firm}. We expect you to join on ${d(e.doj)}.

Your cost to the firm will be ${ctcLine}. The monthly break-up is:
${breakup}

Statutory deductions (provident fund, employees' state insurance, professional tax and income tax) will be made as the law requires.

${probMonths ? `You will be on probation for ${probMonths} months from your date of joining. ` : ""}The detailed terms of employment will be set out in your appointment letter.

Please sign and return a copy of this letter by [date] to confirm that you accept this offer.

We look forward to working with you.`);
    case "APPOINTMENT":
      return out(`Appointment as ${pos}`, `Dear ${e.name},

We are pleased to appoint you as ${pos}${e.department ? ` in the ${e.department} team` : ""} of ${firm} with effect from ${d(e.doj)}, on the following terms.

1. Remuneration: ${ctcLine}, with the monthly break-up below. It will be reviewed periodically.
${breakup}

2. Probation: ${probMonths ? `You will be on probation for ${probMonths} months, up to ${d(e.probation_end)}. Your confirmation will be communicated in writing.` : "There is no probation period."}

3. Working hours: ${att.work_start || "[start time]"} to ${att.work_end || "[end time]"}, with the weekly off as notified by the firm.

4. Leave: ${lv.annual_days || "[number]"} days of paid leave a year, available after ${lv.eligibility_months ?? "[number]"} months of service, as per the firm's leave policy.

5. Notice period: either party may end this employment by giving [notice period] notice in writing, or salary in lieu of the notice.

6. Confidentiality: you will keep confidential all information about the firm and its clients that you receive during your employment, both during and after it.

7. You will follow the firm's policies and code of conduct as amended from time to time.

Please sign and return a copy of this letter to confirm your acceptance.`);
    case "CONFIRMATION":
      return out("Confirmation of employment", `Dear ${e.name},

We are pleased to confirm your employment as ${pos} with effect from ${d(e.probation_end ? addDays(e.probation_end, 1) : c.extra?.effective || "")}${c.prob?.new_ctc ? `, with a revised cost to the firm of Rs ${X.inr(c.prob.new_ctc)} per month from ${d(c.prob.revision_effective)}` : ""}.

All other terms of your appointment remain unchanged.

We appreciate your contribution and wish you continued success with ${firm}.`);
    case "EXPERIENCE":
      return out("Experience certificate", `TO WHOMSOEVER IT MAY CONCERN

This is to certify that ${e.name} ${e.dol ? `was employed with ${firm} from ${d(e.doj)} to ${d(e.dol)}` : `has been employed with ${firm} since ${d(e.doj)}`}. ${e.dol ? `At the time of leaving, ${he} was working` : `${he[0].toUpperCase() + he.slice(1)} is working`} as ${pos}.

During ${his} tenure, ${he} [describe the work and conduct].

We wish ${e.name} every success.`);
    case "RELIEVING":
      if (!e.dol) return out("Relieving letter", "Set the leaving date on the employee record first. [leaving date]");
      return out("Relieving letter", `Dear ${e.name},

This is to confirm that your resignation has been accepted and you are relieved from the services of ${firm} at the close of business on ${d(e.dol)}.

You were employed with us as ${pos} from ${d(e.doj)} to ${d(e.dol)}.${c.extra?.fnf_done ? " Your full and final settlement has been completed." : ""}

We thank you for your contribution and wish you well in your future endeavours.`);
    case "SALARY_CERTIFICATE": {
      const rows = (c.lines || []).map((l: any) => `    ${X.monthName(l.month)}: gross Rs ${X.inr(l.gross_pay)}, deductions Rs ${X.inr(l.total_deductions)}, net Rs ${X.inr(l.net_pay)}`).join("\n");
      return out("Salary certificate", `TO WHOMSOEVER IT MAY CONCERN

This is to certify that ${e.name} has been employed with ${firm} as ${pos} since ${d(e.doj)}.

${his[0].toUpperCase() + his.slice(1)} present cost to the firm is ${ctcLine}.${rows ? `

Salary paid in the last ${(c.lines || []).length} month(s):
${rows}` : ""}

This certificate is issued at the request of the employee for [purpose].`);
    }
  }
  throw new Error("Unknown letter type");
}

async function qrDataUrl(text: string) {
  const QR = (await import("qrcode")).default;
  return QR.toDataURL(text, { errorCorrectionLevel: "M", margin: 1, width: 360 });
}

export async function letterPdf(company: any, l: any, verifyUrl: string) {
  const { doc } = await X.pdfDoc(false);
  X.heading(doc, company, l.title, 20);
  doc.setFont("Inter", "normal"); doc.setFontSize(9); doc.setTextColor(60, 60, 60);
  doc.text(`Ref: ${l.ref_no}`, 20, 38);
  doc.text(`Date: ${d(l.letter_date)}`, 190, 38, { align: "right" });
  let y = 48;
  doc.setFont("InterSemi", "normal"); doc.setFontSize(10); doc.setTextColor(13, 27, 42);
  doc.text(`Subject: ${l.subject || l.title}`, 20, y); y += 9;
  doc.setFont("Inter", "normal"); doc.setFontSize(10); doc.setTextColor(29, 39, 51);
  for (const para of String(l.body).split("\n")) {
    const lines = para.trim() ? doc.splitTextToSize(para.replace(/^ {4}/, "     "), 170) : [""];
    for (const ln of lines) {
      if (y > 245) { doc.addPage(); y = 25; }
      doc.text(ln, 20, y); y += 5.2;
    }
  }
  if (y > 225) { doc.addPage(); y = 25; }
  y += 8;
  doc.setFont("InterSemi", "normal"); doc.text(`For ${company?.name || ""}`, 20, y);
  y += 18;
  doc.setFont("Inter", "normal"); doc.text(l.signatory || "", 20, y); doc.text(l.signatory_title || "", 20, y + 5);
  if (l.status === "REVOKED") {
    doc.setFont("Inter", "bold"); doc.setFontSize(40); doc.setTextColor(200, 30, 30);
    doc.text("REVOKED", 105, 150, { align: "center", angle: 25 });
  }
  const pages = doc.getNumberOfPages();
  doc.setPage(pages);
  const img = await qrDataUrl(verifyUrl);
  doc.addImage(img, "PNG", 170, 255, 22, 22);
  doc.setFont("Inter", "normal"); doc.setFontSize(7); doc.setTextColor(110, 110, 110);
  doc.text(["Scan the code to check that this letter was issued", `by ${company?.name || "the firm"} and has not been revoked.`, verifyUrl.replace(/^https?:\/\//, "")], 166, 262, { align: "right" });
  X.footer(doc, false);
  return doc.output("blob") as Blob;
}

export async function checkinPoster(company: any, url: string) {
  const { doc } = await X.pdfDoc(false);
  doc.setFont("Playfair", "bold"); doc.setFontSize(22); doc.setTextColor(13, 27, 42);
  doc.text(company?.name || "", 105, 35, { align: "center" });
  doc.setFont("InterSemi", "normal"); doc.setFontSize(16); doc.text("Office check-in", 105, 48, { align: "center" });
  doc.addImage(await qrDataUrl(url), "PNG", 55, 60, 100, 100);
  doc.setFont("Inter", "normal"); doc.setFontSize(11); doc.setTextColor(60, 60, 60);
  doc.text(["Scan with your phone camera when you arrive and when you leave.", "Sign in to the payroll portal with your own email and password if asked.",
    "Keep this poster inside the office. If it is copied outside, ask the Admin to issue a new code."], 105, 175, { align: "center" });
  return doc.output("blob") as Blob;
}

/** Fields a custom letter template can use, written in curly brackets, e.g. {name}. */
export const TOKENS: [string, string][] = [
  ["name", "Full name"], ["first_name", "First name"], ["emp_code", "Employee code"], ["designation", "Designation"], ["department", "Department"],
  ["address", "Employee's address"], ["doj", "Date of joining"], ["dol", "Date of leaving"], ["probation_end", "Probation end date"],
  ["ctc", "Monthly CTC (Rs)"], ["ctc_words", "Monthly CTC in words"], ["annual_ctc", "Annual CTC (Rs)"], ["breakup", "Monthly salary break-up (one line per component)"],
  ["firm", "Firm name"], ["firm_address", "Firm address"], ["today", "Today's date"],
];
export function fillTemplate(t: string, c: any) {
  const e = c.e, co = c.company || {};
  const breakup = c.structure ? Object.entries<number>(c.structure.components).filter(([, v]) => v).map(([k, v]) => `    ${LABELS[k] || k}: Rs ${X.inr(v)}`).join("\n") : "";
  const v: Record<string, string> = {
    name: e.name, first_name: String(e.name).split(" ")[0], emp_code: e.emp_code, designation: e.designation || "[designation]", department: e.department || "",
    address: e.address || "[address]", doj: d(e.doj), dol: e.dol ? d(e.dol) : "[leaving date]", probation_end: e.probation_end ? d(e.probation_end) : "[probation end]",
    ctc: X.inr(c.ctc), ctc_words: X.words(c.ctc), annual_ctc: X.inr(c.ctc * 12), breakup, firm: co.name || "[firm name]", firm_address: co.address || "",
    today: d(new Date().toISOString().slice(0, 10)),
  };
  return t.replace(/\{([a-z_]+)\}/g, (m, k) => (k in v ? v[k] : m));
}
