import PDFDocument from "pdfkit";

export interface OfferCompensationBreakup {
  basicMonthly: number;
  basicAnnual: number;
  hraMonthly: number;
  hraAnnual: number;
  specialAllowanceMonthly: number;
  specialAllowanceAnnual: number;
  grossMonthly: number;
  grossAnnual: number;
  pfEmployeeMonthly: number;
  pfEmployeeAnnual: number;
  professionalTaxMonthly: number;
  professionalTaxAnnual: number;
  totalEmployeeContributionMonthly: number;
  totalEmployeeContributionAnnual: number;
  pfEmployerMonthly: number;
  pfEmployerAnnual: number;
  totalEmployerContributionMonthly: number;
  totalEmployerContributionAnnual: number;
  netPayableMonthly: number;
  netPayableAnnual: number;
  fixedCtcMonthly: number;
  fixedCtcAnnual: number;
  pliPayoutMode: string;
  pliAnnual: number;
  totalCtcAnnual: number;
}

export interface OfferLetterData {
  offerDate: string;
  candidateName: string;
  position: string;
  functionName: string;
  joiningDate: string;
  reportingManager: string;
  location: string;
  placeOfEmployment: string;
  probationMonths: number;
  compensation: OfferCompensationBreakup;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function formatOfferDateDisplay(dateInput?: string | Date | null): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) return String(dateInput || "");
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export function formatJoiningDateLong(dateInput?: string | null): string {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return dateInput;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

export function buildOfferLetterData(emp: {
  firstName: string;
  lastName: string;
  joiningDate: string;
  probationMonths?: number | null;
  monthlyCtc: number;
  annualCtc: number;
  performanceBonusAmount?: number | null;
  performanceBonusFrequency?: string | null;
  designation?: { title: string } | null;
  department?: { name: string } | null;
  branch?: { name: string; city?: string | null } | null;
  manager?: { firstName: string; lastName: string } | null;
  salaryStructure?: {
    basic: number;
    hra: number;
    specialAllowance: number;
    pfEmployee: number;
    professionalTax: number;
    monthlyCtc: number;
    annualCtc: number;
  } | null;
}): OfferLetterData {
  const sal = emp.salaryStructure;
  const fixedMonthly = round2(sal?.monthlyCtc || emp.monthlyCtc || (emp.annualCtc ? emp.annualCtc / 12 : 0));
  const fixedAnnual = round2(sal?.annualCtc || emp.annualCtc || fixedMonthly * 12);

  // Derive breakup from SalaryStructure if available, else standard 46.75% / 50-30-20 split
  const basicMonthly = round2(sal?.basic ?? fixedMonthly * 0.4675);
  const hraMonthly = round2(sal?.hra ?? basicMonthly * 0.6);
  const specialAllowanceMonthly = round2(sal?.specialAllowance ?? basicMonthly * 0.4);
  const grossMonthly = round2(basicMonthly + hraMonthly + specialAllowanceMonthly);

  const pfEmployeeMonthly = round2(sal?.pfEmployee ?? Math.min(3000, Math.round(basicMonthly * 0.12)));
  const professionalTaxMonthly = round2(sal?.professionalTax ?? (grossMonthly > 10000 ? 200 : 0));
  const totalEmployeeContributionMonthly = round2(pfEmployeeMonthly + professionalTaxMonthly);

  const pfEmployerMonthly = round2(Math.max(0, fixedMonthly - grossMonthly));
  const totalEmployerContributionMonthly = pfEmployerMonthly;

  const netPayableMonthly = round2(grossMonthly - totalEmployeeContributionMonthly);

  const pliAnnual = round2(emp.performanceBonusAmount ?? 0);
  const pliPayoutMode =
    emp.performanceBonusFrequency === "QUARTERLY"
      ? "Quarterly"
      : emp.performanceBonusFrequency === "HALF_YEARLY"
      ? "Half-Yearly"
      : "Yearly";

  const totalCtcAnnual = round2(fixedAnnual + pliAnnual);

  const reportingManager = emp.manager
    ? `${emp.manager.firstName} ${emp.manager.lastName}`.trim()
    : "Ummeaiman Ansari";

  return {
    offerDate: formatOfferDateDisplay(new Date()),
    candidateName: `${emp.firstName} ${emp.lastName}`.trim(),
    position: emp.designation?.title || "Executive",
    functionName: emp.department?.name || "Operations",
    joiningDate: formatJoiningDateLong(emp.joiningDate),
    reportingManager,
    location: emp.branch?.name || "Head Office",
    placeOfEmployment: emp.branch?.city || "Pune",
    probationMonths: emp.probationMonths ?? 3,
    compensation: {
      basicMonthly,
      basicAnnual: round2(basicMonthly * 12),
      hraMonthly,
      hraAnnual: round2(hraMonthly * 12),
      specialAllowanceMonthly,
      specialAllowanceAnnual: round2(specialAllowanceMonthly * 12),
      grossMonthly,
      grossAnnual: round2(grossMonthly * 12),
      pfEmployeeMonthly,
      pfEmployeeAnnual: round2(pfEmployeeMonthly * 12),
      professionalTaxMonthly,
      professionalTaxAnnual: round2(professionalTaxMonthly * 12),
      totalEmployeeContributionMonthly,
      totalEmployeeContributionAnnual: round2(totalEmployeeContributionMonthly * 12),
      pfEmployerMonthly,
      pfEmployerAnnual: round2(pfEmployerMonthly * 12),
      totalEmployerContributionMonthly,
      totalEmployerContributionAnnual: round2(totalEmployerContributionMonthly * 12),
      netPayableMonthly,
      netPayableAnnual: round2(netPayableMonthly * 12),
      fixedCtcMonthly: fixedMonthly,
      fixedCtcAnnual: fixedAnnual,
      pliPayoutMode,
      pliAnnual,
      totalCtcAnnual,
    },
  };
}

export function getOfferTermsClauses(data: OfferLetterData): Array<{ title: string; body: string }> {
  return [
    {
      title: "1. Probation",
      body: `Initially, you will be on probation for a period of ${data.probationMonths} Months from the effective start date of your employment with Company. Company may, in its sole discretion, at any time, curtail or extend this period of probation. You will be considered for confirmation on the expiry of the initial or extended probationary period, if your work and conduct are found to be satisfactory. This probation period will stand automatically extended till you are confirmed in writing. Notwithstanding anything contained herein, during your probation period, Company may terminate your employment upon immediate effect, in case of unsatisfactory work or conduct. If you desire to terminate your employment during the probation period, you shall provide Company 1-day prior written notice with relevant reasons.`,
    },
    {
      title: "2. Duties",
      body: `The roles, responsibilities and duties appropriate to your designation or your employment, will be specified by Company from time to time. Company may at any time, in its sole discretion, upon notice to you, alter or otherwise modify these roles, responsibilities and duties. Further, at any time, you may be required to provide services, directly or indirectly, to Company, its holding company(s), its subsidiary company(s) and its affiliates and their employees, contractors and clients.`,
    },
    {
      title: "3. Place of Employment",
      body: `Your place of employment is ${data.placeOfEmployment}. You acknowledge and agree that you may be assigned, transferred or deputed to offices, departments or units of Company and/or its affiliates and/or their contractors and clients, either in existence or may come into existence whether in India or abroad. In the event of any assignment, transfer or deputation of your services, your salary and other benefits may be adjusted in accordance with Company's policies with respect to such assignment, transfer, or deputation.`,
    },
    {
      title: "4. Travel and Expenses",
      body: `You may be required to travel, whether in or around India or overseas, in connection with your employment with Company upon short notice to you. While travelling for work, your expenses and costs in connection with such travel and any other expenses incurred by you during the course of your employment will be reimbursed in accordance with the current travel and expense policy of the Company. You are expected to keep your passport valid at all times.`,
    },
    {
      title: "5. Salary and Benefits",
      body: `Your annual compensation shall be as per the details contained in Annexure-1 of this letter. Your compensation will be reviewed on an annual basis and your salary may be adjusted, depending upon various factors, including your performance during the preceding performance period. Performance Pay/ Bonus, as per the applicable policy, for the year will be paid to only those employees who will be on the role of the company as on the last date of the financial year, i.e. 31st March. If it's a quarterly bonus, the last quarter bonus will be paid only to employees who are on the rolls as on 31st March. This Performance Bonus shall be in lieu of Statutory Bonus, if applicable to you.`,
    },
    {
      title: "6. Leave Policy",
      body: `Company's leave policy shall apply to your employment, which may be modified by Company at any time, in its sole discretion upon notice to you.`,
    },
    {
      title: "7. Termination & Notice Period",
      body: `Your employment shall terminate immediately: (a) When you reach the age of 60 years or earlier if not medically or mentally fit. (b) After confirmation, either party can terminate the employment by giving two months' notice in writing or 2 months gross salary in lieu thereof, Subject to management discretion. The Company reserves the right to terminate your service without any compensation or notice thereof, if you are found to be in moral breach of your responsibilities, breach of a code of conduct of the Company and/or breach of any of the terms & conditions as stated herein. (c) Upon Company's notice to you, if you are in breach of any of the terms contained herein or any of the Company's policies and you have failed to cure such breach within forty-five (45) days of notice of such breach.`,
    },
    {
      title: "Consequences of Termination",
      body: `Upon termination or expiration of your employment, for any reason, or as otherwise requested by Company, you will return to the Company: a. Any property belonging to the Company, such as a laptop computer, mobile phone, access card and other devices with details of any passwords or user ids installed therein; and b. All Confidential Information and any Work Product. Company shall be entitled to pursue any remedy available in law or in contract to ensure settlement of any amounts owed by you hereunder, and withhold the relieving letter and all other documents regarding your employment hereunder.`,
    },
    {
      title: "8. Mode of Communication",
      body: `Other than general notices, which may be intimated by e-mail, general notice, announcement on the Company's web site, bulletin e-mail, bulletin boards and other similar postings, notices will be provided to you in person, by email or by ordinary post at the address given by you at the time of your employment or such other address as may be intimated by you to the management thereafter.`,
    },
    {
      title: "9. Confidentiality",
      body: `To safeguard the company's confidential data related to its clients and other confidential information, you will sign the NDA (Non-Disclosure Agreement) with us. During the term of your employment and thereafter, you shall hold Confidential Information in the strictest confidence, not disclose or use it except as expressly permitted by the Company, and not divulge it to any third party without prior authorization.`,
    },
    {
      title: "10. Intellectual Property",
      body: `You agree that any rights, title and interest whatsoever, including patents, copyright, trade secret and design rights arising or created as a result of any tangible or intangible work product or materials produced by you during or as a consequence of your employment ("Work Product") shall belong exclusively to the Company.`,
    },
    {
      title: "Data Privacy Policy",
      body: `Company may, in connection with your employment, receive personal data relating to you or third parties associated with you. By signing these Terms of Employment, you consent to the processing of your personal data and sensitive personal data in accordance with Company's Privacy Policy.`,
    },
    {
      title: "11. Non-Compete",
      body: `During the term of your employment or these Terms of Employment, you will not, directly or indirectly, either alone or jointly with or as manager, agent, consultant or employee of any person, firm or company, engage yourself in any activity or business which could result in direct or indirect competition with the business of the Company.`,
    },
    {
      title: "12. Warranties",
      body: `You warrant that your employment with the Company will not violate or otherwise conflict with any agreement (oral or otherwise) to which you are or have been a party to and/or will not violate any third party rights of whatsoever nature.`,
    },
    {
      title: "13. Indemnification",
      body: `You agree to indemnify the Company and its affiliates for any losses or damages sustained by Company and its affiliates which is caused by or related to your breach of any of the provisions contained in this Terms of Employment.`,
    },
    {
      title: "14. General",
      body: `These Terms of Employment and your employment is personal to you and you cannot assign, subcontract or transfer your obligations hereunder to any other person or entity. The terms of this letter and this offer are valid for two (2) days from the date of this letter. Accordingly, please indicate your acceptance of this offer by responding through the offer portal.`,
    },
  ];
}

function fmtInr(n: number): string {
  return Math.round(n).toLocaleString("en-IN");
}

export function buildOfferLetterEmailHtml(data: OfferLetterData, portalUrl: string): string {
  const c = data.compensation;
  const clausesHtml = getOfferTermsClauses(data)
    .map(
      (cl) =>
        `<p style="margin:0 0 10px 0;"><strong>${cl.title}</strong><br/><span style="color:#374151;">${cl.body}</span></p>`
    )
    .join("");

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:720px;margin:0 auto;color:#111827;line-height:1.55;font-size:13.5px;">
    <div style="background:#111312;color:#ffffff;padding:20px 24px;border-radius:10px 10px 0 0;">
      <h2 style="margin:0;font-size:20px;">Offer Letter — Gryphon Academy Pvt. Ltd.</h2>
      <p style="margin:4px 0 0 0;color:#A3E635;font-size:12px;">Date: ${data.offerDate}</p>
    </div>
    <div style="padding:24px;border:1px solid #E5E7EB;border-top:none;border-radius:0 0 10px 10px;background:#ffffff;">
      <p>Dear <strong>${data.candidateName}</strong>,</p>
      <p>We are pleased to offer you the position of <strong>${data.position}</strong> at <strong>Gryphon Academy Pvt. Ltd.</strong> We truly believe that you will be a valuable addition to our team.</p>

      <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;padding:14px 16px;margin:16px 0;">
        <h3 style="margin:0 0 8px 0;font-size:14px;color:#111827;">Profile Details</h3>
        <p style="margin:2px 0;"><strong>Position:</strong> ${data.position}</p>
        <p style="margin:2px 0;"><strong>Joining Date:</strong> ${data.joiningDate}</p>
        <p style="margin:2px 0;"><strong>Reporting Manager:</strong> ${data.reportingManager}</p>
        <p style="margin:2px 0;"><strong>Location:</strong> ${data.location}</p>
      </div>

      <div style="margin:20px 0;text-align:center;">
        <a href="${portalUrl}" style="display:inline-block;background:#A3E635;color:#111312;text-decoration:none;font-weight:700;padding:12px 26px;border-radius:8px;font-size:14px;">Review &amp; Accept / Reject Offer</a>
        <p style="margin:8px 0 0 0;font-size:11.5px;color:#6B7280;">Please review the offer details and submit your decision using the portal link above.</p>
      </div>

      <p>Your CTC will be structured as per the attached <strong>Annexure 1 - Compensation Details</strong>.</p>

      <h3 style="margin:18px 0 10px 0;font-size:14px;border-bottom:1px solid #E5E7EB;padding-bottom:4px;">Terms of Employment</h3>
      <p style="margin:0 0 10px 0;">Your employment with &ldquo;Gryphon Academy Pvt. Ltd.&rdquo; will be governed by the Company's policies, as modified, from time to time and at the Company's sole discretion, upon notice to you.</p>
      ${clausesHtml}

      <p style="margin-top:16px;">We look forward to witnessing your continued growth and success.</p>
      <p>Sincerely,<br/><strong>Ummeaiman Ansari</strong><br/>Co-Founder, Gryphon Academy Pvt. Ltd.</p>

      <h3 style="margin:24px 0 10px 0;font-size:14px;border-bottom:1px solid #E5E7EB;padding-bottom:4px;">Annexure 1: Compensation &amp; Benefits</h3>
      <p style="margin:2px 0;"><strong>Name:</strong> ${data.candidateName} &nbsp;|&nbsp; <strong>Function:</strong> ${data.functionName} &nbsp;|&nbsp; <strong>Location:</strong> ${data.location} &nbsp;|&nbsp; <strong>Designation:</strong> ${data.position}</p>
      <table style="width:100%;border-collapse:collapse;margin-top:10px;font-size:12.5px;">
        <thead>
          <tr style="background:#111312;color:#ffffff;">
            <th style="text-align:left;padding:7px 8px;border:1px solid #D1D5DB;">Compensation Break up</th>
            <th style="text-align:right;padding:7px 8px;border:1px solid #D1D5DB;">Monthly (INR)</th>
            <th style="text-align:right;padding:7px 8px;border:1px solid #D1D5DB;">Annual (INR)</th>
          </tr>
        </thead>
        <tbody>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">Basic</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.basicMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.basicAnnual)}</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">HRA</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.hraMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.hraAnnual)}</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">Special Allowance</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.specialAllowanceMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.specialAllowanceAnnual)}</td></tr>
          <tr style="background:#F3F4F6;font-weight:700;"><td style="padding:6px 8px;border:1px solid #D1D5DB;">Gross</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.grossMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.grossAnnual)}</td></tr>
          <tr><td colspan="3" style="padding:6px 8px;border:1px solid #D1D5DB;font-weight:700;background:#F9FAFB;">Employee's Contribution</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">PF - Employee Contribution</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.pfEmployeeMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.pfEmployeeAnnual)}</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">Profession Tax</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.professionalTaxMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.professionalTaxAnnual)}</td></tr>
          <tr style="font-weight:700;"><td style="padding:6px 8px;border:1px solid #D1D5DB;">Total Employee's Contribution</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.totalEmployeeContributionMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.totalEmployeeContributionAnnual)}</td></tr>
          <tr><td colspan="3" style="padding:6px 8px;border:1px solid #D1D5DB;font-weight:700;background:#F9FAFB;">Employer's Contribution</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">PF - Employer Contribution</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.pfEmployerMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.pfEmployerAnnual)}</td></tr>
          <tr style="font-weight:700;"><td style="padding:6px 8px;border:1px solid #D1D5DB;">Total Employer's Contribution</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.totalEmployerContributionMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.totalEmployerContributionAnnual)}</td></tr>
          <tr style="background:#ECFCCB;font-weight:700;"><td style="padding:6px 8px;border:1px solid #D1D5DB;">Net Payable</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.netPayableMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.netPayableAnnual)}</td></tr>
          <tr style="font-weight:700;"><td style="padding:6px 8px;border:1px solid #D1D5DB;">Fixed CTC</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.fixedCtcMonthly)}</td><td style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.fixedCtcAnnual)}</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">PLI Payout Mode</td><td colspan="2" style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${c.pliPayoutMode}</td></tr>
          <tr><td style="padding:6px 8px;border:1px solid #D1D5DB;">PLI (Performance Linked Incentive)</td><td colspan="2" style="text-align:right;padding:6px 8px;border:1px solid #D1D5DB;">${fmtInr(c.pliAnnual)}</td></tr>
          <tr style="background:#111312;color:#ffffff;font-weight:700;"><td style="padding:7px 8px;border:1px solid #D1D5DB;">Total CTC</td><td colspan="2" style="text-align:right;padding:7px 8px;border:1px solid #D1D5DB;">${fmtInr(c.totalCtcAnnual)}</td></tr>
        </tbody>
      </table>
      <p style="margin-top:16px;">Sincerely,<br/><strong>Ummeaiman Ansari</strong><br/>Co-Founder, Gryphon Academy Pvt. Ltd.</p>
    </div>
  </div>`;
}

export function generateOfferLetterPdf(data: OfferLetterData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 45 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Header
    doc.fontSize(18).font("Helvetica-Bold").text("Offer Letter", { align: "left" });
    doc.fontSize(10).font("Helvetica").text(`Date: ${data.offerDate}`);
    doc.moveDown(0.8);

    doc.fontSize(10.5).text(`Dear ${data.candidateName},`);
    doc.moveDown(0.4);
    doc.text(
      `We are pleased to offer you the position of ${data.position} at Gryphon Academy Pvt. Ltd. We truly believe that you will be a valuable addition to our team.`
    );
    doc.moveDown(0.6);

    doc.font("Helvetica-Bold").fontSize(11).text("Profile Details");
    doc.font("Helvetica").fontSize(10);
    doc.text(`Position: ${data.position}`);
    doc.text(`Joining Date: ${data.joiningDate}`);
    doc.text(`Reporting Manager: ${data.reportingManager}`);
    doc.text(`Location: ${data.location}`);
    doc.moveDown(0.5);
    doc.text("Your CTC will be structured as per the attached Annexure 1 - Compensation Details.");
    doc.moveDown(0.6);

    doc.font("Helvetica-Bold").fontSize(11).text("Terms of Employment");
    doc.font("Helvetica").fontSize(9.5);
    doc.text(
      `Your employment with "Gryphon Academy Pvt. Ltd." will be governed by the Company's policies, as modified, from time to time and at the Company's sole discretion, upon notice to you. The terms and conditions contained herein must be read as a part of all of the Company's current policies.`
    );
    doc.moveDown(0.4);

    for (const clause of getOfferTermsClauses(data)) {
      doc.font("Helvetica-Bold").fontSize(9.5).text(clause.title);
      doc.font("Helvetica").fontSize(9.2).text(clause.body, { align: "justify" });
      doc.moveDown(0.35);
    }

    doc.moveDown(0.4);
    doc.font("Helvetica").fontSize(10).text("We look forward to witnessing your continued growth and success.");
    doc.moveDown(0.5);
    doc.font("Helvetica-Bold").text("Sincerely,");
    doc.text("Ummeaiman Ansari");
    doc.font("Helvetica").text("Co-Founder");
    doc.text("Gryphon Academy Pvt. Ltd.");

    // Annexure 1 on a fresh page
    doc.addPage();
    doc.font("Helvetica-Bold").fontSize(13).text("Annexure 1: Compensation & Benefits");
    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(10);
    doc.text(`Name: ${data.candidateName}`);
    doc.text(`Function: ${data.functionName}`);
    doc.text(`Location: ${data.location}`);
    doc.text(`Designation: ${data.position}`);
    doc.moveDown(0.8);

    const c = data.compensation;
    const rows: Array<[string, string, string, boolean?]> = [
      ["Compensation Break up", "Monthly", "Annual", true],
      ["Basic", fmtInr(c.basicMonthly), fmtInr(c.basicAnnual)],
      ["HRA", fmtInr(c.hraMonthly), fmtInr(c.hraAnnual)],
      ["Special Allowance", fmtInr(c.specialAllowanceMonthly), fmtInr(c.specialAllowanceAnnual)],
      ["Gross", fmtInr(c.grossMonthly), fmtInr(c.grossAnnual), true],
      ["Employee's contribution", "", "", true],
      ["PF - Employee Contribution", fmtInr(c.pfEmployeeMonthly), fmtInr(c.pfEmployeeAnnual)],
      ["Profession Tax", fmtInr(c.professionalTaxMonthly), fmtInr(c.professionalTaxAnnual)],
      ["Total Employee's contribution", fmtInr(c.totalEmployeeContributionMonthly), fmtInr(c.totalEmployeeContributionAnnual), true],
      ["Employer's contribution", "", "", true],
      ["PF - Employer Contribution", fmtInr(c.pfEmployerMonthly), fmtInr(c.pfEmployerAnnual)],
      ["Total Employer's contribution", fmtInr(c.totalEmployerContributionMonthly), fmtInr(c.totalEmployerContributionAnnual), true],
      ["Net Payable", fmtInr(c.netPayableMonthly), fmtInr(c.netPayableAnnual), true],
      ["Fixed CTC", fmtInr(c.fixedCtcMonthly), fmtInr(c.fixedCtcAnnual), true],
      ["PLI Payout Mode", c.pliPayoutMode, ""],
      ["PLI (Performance Linked Incentive)", "", fmtInr(c.pliAnnual)],
      ["Total CTC", "", fmtInr(c.totalCtcAnnual), true],
    ];

    const startX = 45;
    let y = doc.y;
    const colWidths = [270, 115, 115];
    const rowHeight = 20;

    for (let i = 0; i < rows.length; i++) {
      const [label, col1, col2, bold] = rows[i];
      if (i === 0) {
        doc.rect(startX, y, 500, rowHeight).fill("#111312");
        doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(9.5);
      } else {
        doc.rect(startX, y, 500, rowHeight).stroke("#D1D5DB");
        doc.fillColor("#111827").font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9.5);
      }
      doc.text(label, startX + 6, y + 5, { width: colWidths[0] - 10 });
      doc.text(col1, startX + colWidths[0], y + 5, { width: colWidths[1] - 8, align: "right" });
      doc.text(col2, startX + colWidths[0] + colWidths[1], y + 5, { width: colWidths[2] - 8, align: "right" });
      y += rowHeight;
    }

    doc.y = y + 20;
    doc.x = startX;
    doc.fillColor("#111827").font("Helvetica-Bold").fontSize(10).text("Sincerely,");
    doc.text("Ummeaiman Ansari");
    doc.font("Helvetica").text("Co-Founder");
    doc.text("Gryphon Academy Pvt. Ltd.");

    doc.end();
  });
}

export function generateProbationCompletionPdf(params: {
  letterDate: string;
  employeeName: string;
  employeeCode: string;
  designation: string;
  department: string;
  joiningDate: string;
  completionDate: string;
  location: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.font("Helvetica-Bold").fontSize(16).text("Gryphon Academy Pvt. Ltd.");
    doc.font("Helvetica").fontSize(9.5).text(params.location);
    doc.moveDown(1);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke("#111827");
    doc.moveDown(1);

    doc.font("Helvetica-Bold").fontSize(13).text("PROBATION COMPLETION & CONFIRMATION LETTER", { align: "center" });
    doc.moveDown(1);
    doc.font("Helvetica").fontSize(10).text(`Date: ${params.letterDate}`);
    doc.text(`Employee ID: ${params.employeeCode}`);
    doc.moveDown(0.8);

    doc.font("Helvetica-Bold").text(`Dear ${params.employeeName},`);
    doc.moveDown(0.6);
    doc.font("Helvetica").text(
      `Further to your appointment with Gryphon Academy Pvt. Ltd. (joined on ${params.joiningDate}), we are pleased to inform you that your performance and conduct during the probationary period have been reviewed and found satisfactory.`,
      { align: "justify" }
    );
    doc.moveDown(0.6);
    doc.text(
      `Accordingly, your employment with the Company stands confirmed effective ${params.completionDate} in the designation of ${params.designation} (${params.department}).`,
      { align: "justify" }
    );
    doc.moveDown(0.6);
    doc.text(
      "All other terms and conditions of your employment as stated in your Offer Letter remain unchanged. We congratulate you on your confirmation and wish you continued success with Gryphon Academy Pvt. Ltd.",
      { align: "justify" }
    );
    doc.moveDown(1.5);

    doc.font("Helvetica-Bold").text("Sincerely,");
    doc.text("Ummeaiman Ansari");
    doc.font("Helvetica").text("Co-Founder");
    doc.text("Gryphon Academy Pvt. Ltd.");

    doc.end();
  });
}

