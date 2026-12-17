import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { deliverEmail } from "../../utils/email";
import {
  buildOfferLetterData,
  buildOfferLetterEmailHtml,
  formatJoiningDateLong,
  formatOfferDateDisplay,
  generateOfferLetterPdf,
  generateProbationCompletionPdf,
  OfferLetterData,
} from "../../utils/offerLetterPdf";

export const publicOfferRouter = Router();
export const hrOfferRouter = Router();

function hashOfferToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function resolvePortalBaseOrigin(req: Request): string {
  const configured = env.APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (originHeader) return originHeader.replace(/\/$/, "");
  const firstCors = env.CORS_ORIGIN.split(",")[0]?.trim();
  return (firstCors || "http://localhost:5173").replace(/\/$/, "");
}

async function loadOfferEmployee(employeeId: string) {
  const emp = await prisma.employee.findUnique({
    where: { id: employeeId },
    include: {
      department: true,
      designation: true,
      branch: true,
      manager: { select: { id: true, firstName: true, lastName: true } },
      salaryStructure: true,
    },
  });
  if (!emp) {
    throw new ApiError(404, "Candidate / employee not found");
  }
  return emp;
}

// ------------------------------------------------------------------
// PUBLIC OFFER PORTAL ROUTES (No Auth Required, Token-Gated)
// ------------------------------------------------------------------

const respondOfferSchema = z.object({
  token: z.string().min(10),
  decision: z.enum(["ACCEPTED", "REJECTED"]),
  reason: z.string().max(500).optional(),
});

publicOfferRouter.get(
  "/verify",
  asyncHandler(async (req: Request, res: Response) => {
    const rawToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
    if (!rawToken) {
      throw new ApiError(400, "Missing offer token");
    }

    const tokenHash = hashOfferToken(rawToken);
    const emp = await prisma.employee.findUnique({
      where: { offerTokenHash: tokenHash },
      include: {
        department: true,
        designation: true,
        branch: true,
        manager: { select: { id: true, firstName: true, lastName: true } },
        salaryStructure: true,
      },
    });

    if (!emp) {
      throw new ApiError(404, "Invalid or unknown offer link");
    }

    if (emp.offerTokenExpiresAt && emp.offerTokenExpiresAt < new Date() && emp.offerStatus === "SENT") {
      throw new ApiError(410, "This offer link has expired. Please contact HR for an updated offer.");
    }

    const offerData = (emp.offerSnapshot as unknown as OfferLetterData | null) || buildOfferLetterData(emp);

    res.json({
      success: true,
      data: {
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        offerStatus: emp.offerStatus,
        offerSentAt: emp.offerSentAt,
        offerRespondedAt: emp.offerRespondedAt,
        offerRejectionReason: emp.offerRejectionReason,
        offer: offerData,
      },
    });
  })
);

publicOfferRouter.post(
  "/respond",
  validate({ body: respondOfferSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { token, decision, reason } = req.body as z.infer<typeof respondOfferSchema>;
    const tokenHash = hashOfferToken(token.trim());

    const emp = await prisma.employee.findUnique({
      where: { offerTokenHash: tokenHash },
      include: { designation: true, department: true },
    });

    if (!emp) {
      throw new ApiError(404, "Invalid or unknown offer link");
    }

    if (emp.offerStatus === "ACCEPTED" || emp.offerStatus === "REJECTED") {
      res.json({
        success: true,
        data: {
          alreadyResponded: true,
          offerStatus: emp.offerStatus,
          offerRespondedAt: emp.offerRespondedAt,
          message:
            emp.offerStatus === "ACCEPTED"
              ? "You have already accepted this offer. HR will send your onboarding credentials shortly."
              : "You have already declined this offer.",
        },
      });
      return;
    }

    if (emp.offerTokenExpiresAt && emp.offerTokenExpiresAt < new Date()) {
      throw new ApiError(410, "This offer link has expired. Please contact HR for an updated offer.");
    }

    const now = new Date();
    const updated = await prisma.employee.update({
      where: { id: emp.id },
      data: {
        offerStatus: decision,
        offerLetterAccepted: decision === "ACCEPTED",
        offerRespondedAt: now,
        offerRejectionReason: decision === "REJECTED" ? reason?.trim() || null : null,
      },
    });

    // Notify all active HR_ADMIN and SUPER_ADMIN users
    const hrUsers = await prisma.user.findMany({
      where: { role: { in: ["HR_ADMIN", "SUPER_ADMIN"] }, isActive: true },
      select: { id: true },
    });

    const fullName = `${emp.firstName} ${emp.lastName}`.trim();
    if (hrUsers.length > 0) {
      await prisma.notificationItem.createMany({
        data: hrUsers.map((u) => ({
          userId: u.id,
          title:
            decision === "ACCEPTED"
              ? `Offer Accepted: ${fullName}`
              : `Offer Declined: ${fullName}`,
          message:
            decision === "ACCEPTED"
              ? `${fullName} (${emp.designation?.title || "Candidate"}) has accepted the offer letter. You can now send onboarding credentials.`
              : `${fullName} (${emp.designation?.title || "Candidate"}) has declined the offer letter${reason ? `: ${reason}` : "."}`,
          type: "employee",
          link: "/people/employees",
        })),
      });
    }

    res.json({
      success: true,
      data: {
        alreadyResponded: false,
        offerStatus: updated.offerStatus,
        offerRespondedAt: updated.offerRespondedAt,
        message:
          decision === "ACCEPTED"
            ? "Thank you for accepting the offer! Our HR team has been notified and will send your onboarding credentials shortly."
            : "Your response has been recorded and our HR team has been notified. Thank you for your time.",
      },
    });
  })
);

// ------------------------------------------------------------------
// HR OFFER LETTER & PROBATION COMPLETION ROUTES (Authenticated)
// ------------------------------------------------------------------

hrOfferRouter.use(authenticate);

hrOfferRouter.get(
  "/:id/offer-letter/preview",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const emp = await loadOfferEmployee(String(req.params.id));
    const offerData = buildOfferLetterData(emp);
    const portalOrigin = resolvePortalBaseOrigin(req);
    const previewPortalUrl = `${portalOrigin}/offer?token=PREVIEW`;
    const emailHtml = buildOfferLetterEmailHtml(offerData, previewPortalUrl);
    const pdfBuffer = await generateOfferLetterPdf(offerData);

    res.json({
      success: true,
      data: {
        employeeId: emp.id,
        recipientEmail: emp.personalEmail || emp.email || null,
        offerStatus: emp.offerStatus,
        offer: offerData,
        emailHtml,
        pdfBase64: pdfBuffer.toString("base64"),
      },
    });
  })
);

hrOfferRouter.post(
  "/:id/offer-letter/send",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const emp = await loadOfferEmployee(String(req.params.id));
    const recipient = (emp.personalEmail || emp.email || "").trim();
    if (!recipient) {
      throw new ApiError(400, "Candidate does not have a personal or official email address.");
    }

    const offerData = buildOfferLetterData(emp);
    const rawToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = hashOfferToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
    const portalOrigin = resolvePortalBaseOrigin(req);
    const portalUrl = `${portalOrigin}/offer?token=${encodeURIComponent(rawToken)}`;

    const emailHtml = buildOfferLetterEmailHtml(offerData, portalUrl);
    const pdfBuffer = await generateOfferLetterPdf(offerData);
    const safeName = offerData.candidateName.replace(/[^a-zA-Z0-9_-]+/g, "_");

    const delivery = await deliverEmail({
      to: recipient,
      subject: `Offer Letter — ${offerData.position} at Gryphon Academy Pvt. Ltd.`,
      html: emailHtml,
      text: `Dear ${offerData.candidateName}, We are pleased to offer you the position of ${offerData.position} at Gryphon Academy Pvt. Ltd. Please review and respond to your offer here: ${portalUrl}`,
      attachments: [
        {
          filename: `Offer_Letter_${safeName}.pdf`,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    const updated = await prisma.employee.update({
      where: { id: emp.id },
      data: {
        offerStatus: "SENT",
        offerSentAt: new Date(),
        offerRespondedAt: null,
        offerRejectionReason: null,
        offerLetterAccepted: false,
        offerTokenHash: tokenHash,
        offerTokenExpiresAt: expiresAt,
        offerSnapshot: offerData as unknown as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog({
      req,
      action: "Offer Letter Sent",
      module: "Employees",
      recordId: emp.id,
      details: `Sent Offer Letter PDF & portal link to ${offerData.candidateName} (${recipient})`,
    });

    res.json({
      success: true,
      data: {
        employeeId: updated.id,
        offerStatus: updated.offerStatus,
        offerSentAt: updated.offerSentAt,
        portalUrl,
        emailDelivery: delivery,
      },
    });
  })
);

const probationLetterSchema = z.object({
  completionDate: z.string().min(1),
  designationId: z.string().optional(),
  designationTitle: z.string().optional(),
  sendEmail: z.boolean().optional().default(true),
});

hrOfferRouter.get(
  "/:id/probation-letter/preview",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const emp = await loadOfferEmployee(String(req.params.id));
    const completionDateRaw =
      typeof req.query.completionDate === "string" && req.query.completionDate.trim()
        ? req.query.completionDate.trim()
        : new Date().toISOString().slice(0, 10);

    let designationTitle =
      typeof req.query.designationTitle === "string" && req.query.designationTitle.trim()
        ? req.query.designationTitle.trim()
        : emp.designation?.title || "Executive";

    if (typeof req.query.designationId === "string" && req.query.designationId.trim()) {
      const d = await prisma.designation.findUnique({
        where: { id: req.query.designationId.trim() },
        select: { title: true },
      });
      if (d) designationTitle = d.title;
    }

    const pdfBuffer = await generateProbationCompletionPdf({
      letterDate: formatOfferDateDisplay(new Date()),
      employeeName: `${emp.firstName} ${emp.lastName}`.trim(),
      employeeCode: emp.employeeCode,
      designation: designationTitle,
      department: emp.department?.name || "Operations",
      joiningDate: formatJoiningDateLong(emp.joiningDate),
      completionDate: formatJoiningDateLong(completionDateRaw),
      location: emp.branch?.name || "Head Office",
    });

    res.json({
      success: true,
      data: {
        employeeId: emp.id,
        employeeName: `${emp.firstName} ${emp.lastName}`.trim(),
        employeeCode: emp.employeeCode,
        designation: designationTitle,
        completionDate: completionDateRaw,
        pdfBase64: pdfBuffer.toString("base64"),
      },
    });
  })
);

hrOfferRouter.post(
  "/:id/probation-letter/generate",
  requirePermission("employees:write"),
  validate({ body: probationLetterSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const emp = await loadOfferEmployee(String(req.params.id));
    const { completionDate, designationId, designationTitle, sendEmail } = req.body as z.infer<
      typeof probationLetterSchema
    >;

    let finalDesignationId = emp.designationId;
    let finalDesignationTitle = designationTitle?.trim() || emp.designation?.title || "Executive";

    if (designationId && designationId.trim()) {
      const desig = await prisma.designation.findUnique({ where: { id: designationId.trim() } });
      if (!desig) {
        throw new ApiError(400, "Selected designation not found");
      }
      finalDesignationId = desig.id;
      finalDesignationTitle = desig.title;
    }

    const employeeName = `${emp.firstName} ${emp.lastName}`.trim();
    const pdfBuffer = await generateProbationCompletionPdf({
      letterDate: formatOfferDateDisplay(new Date()),
      employeeName,
      employeeCode: emp.employeeCode,
      designation: finalDesignationTitle,
      department: emp.department?.name || "Operations",
      joiningDate: formatJoiningDateLong(emp.joiningDate),
      completionDate: formatJoiningDateLong(completionDate),
      location: emp.branch?.name || "Head Office",
    });

    const updated = await prisma.employee.update({
      where: { id: emp.id },
      data: {
        status: "ACTIVE",
        probationCompletedAt: completionDate,
        designationId: finalDesignationId,
      },
    });

    let emailDelivery = null;
    const recipient = (emp.email || emp.personalEmail || "").trim();
    if (sendEmail && recipient) {
      const safeName = employeeName.replace(/[^a-zA-Z0-9_-]+/g, "_");
      emailDelivery = await deliverEmail({
        to: recipient,
        subject: `Probation Completion & Confirmation Letter — ${employeeName}`,
        html: `<p>Dear <strong>${employeeName}</strong>,</p><p>Congratulations! Your probation period has been successfully completed effective <strong>${formatJoiningDateLong(completionDate)}</strong> in the designation of <strong>${finalDesignationTitle}</strong>.</p><p>Please find your official Probation Completion &amp; Confirmation Letter attached.</p><p>Sincerely,<br/>HR Team, Gryphon Academy Pvt. Ltd.</p>`,
        text: `Dear ${employeeName}, Congratulations! Your probation period has been completed effective ${formatJoiningDateLong(completionDate)} as ${finalDesignationTitle}. Please find your confirmation letter attached.`,
        attachments: [
          {
            filename: `Probation_Completion_${safeName}.pdf`,
            content: pdfBuffer,
            contentType: "application/pdf",
          },
        ],
      });
    }

    await recordAuditLog({
      req,
      action: "Probation Completion Letter Generated",
      module: "Employees",
      recordId: emp.id,
      details: `Confirmed ${employeeName} (${emp.employeeCode}) as ${finalDesignationTitle} effective ${completionDate}`,
    });

    res.json({
      success: true,
      data: {
        employee: updated,
        pdfBase64: pdfBuffer.toString("base64"),
        emailDelivery,
      },
    });
  })
);
