import fs from "node:fs";
import path from "node:path";
import { Router, Request, Response } from "express";
import { DocumentCategory, Gender, Prisma } from "@prisma/client";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import {
  sendOnboardingReviewEmail,
  sendOnboardingSubmittedEmails,
} from "../../utils/email";
import {
  buildPublicApiFileUrl,
  readStoredOnboardingFile,
  saveUploadedOnboardingFile,
  verifyFileSignature,
} from "../../utils/fileStorage";
import { verifyToken } from "../../utils/jwt";
import { generateNextOfficialCode, isCandidateCode } from "../employees/employeeCode";
import {
  reviewDossierSchema,
  saveDossierDraftSchema,
  submitDossierSchema,
  updateOnboardingConfigSchema,
  uploadDocumentFileSchema,
} from "./onboarding.schema";

export const onboardingRouter = Router();

// Signed (expiring) or bearer-authenticated file retrieval with ownership check
onboardingRouter.get(
  "/files/:fileId",
  asyncHandler(async (req: Request, res: Response) => {
    const fileId = String(req.params.fileId);
    const sig = typeof req.query.sig === "string" ? req.query.sig : "";
    const exp = typeof req.query.exp === "string" ? req.query.exp : "";
    const queryToken = typeof req.query.token === "string" ? req.query.token : "";
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : queryToken;

    let authorizedBySig = Boolean(sig && exp && verifyFileSignature(fileId, sig, exp));
    let jwtUser: ReturnType<typeof verifyToken> | null = null;

    if (!authorizedBySig && bearerToken) {
      try {
        const decoded = verifyToken(bearerToken);
        const dbUser = await prisma.user.findUnique({
          where: { id: decoded.userId },
          select: { isActive: true, tokenVersion: true, role: true, employeeId: true },
        });
        if (
          dbUser &&
          dbUser.isActive &&
          (typeof decoded.tv !== "number" || dbUser.tokenVersion === decoded.tv)
        ) {
          jwtUser = {
            ...decoded,
            role: dbUser.role,
            employeeId: dbUser.employeeId,
          };
        }
      } catch {
        jwtUser = null;
      }
    }

    if (!authorizedBySig && !jwtUser) {
      throw new ApiError(401, "Missing, invalid, or expired file access signature");
    }

    const stored = await readStoredOnboardingFile(fileId);
    if (!stored) {
      throw new ApiError(404, "Uploaded file not found");
    }

    if (!authorizedBySig && jwtUser) {
      const isHr = hasPermission(jwtUser.role, "employees:write");
      if (!isHr && stored.employeeId && jwtUser.employeeId !== stored.employeeId) {
        throw new ApiError(403, "Insufficient permissions to access this onboarding file");
      }
    }

    const frameAncestors = [
      "'self'",
      ...env.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean),
    ].join(" ");
    res.removeHeader("X-Frame-Options");
    res.setHeader("Content-Security-Policy", `frame-ancestors ${frameAncestors}`);
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Content-Type", stored.mimeType || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${stored.fileName.replace(/["\r\n]/g, "_")}"`
    );
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(stored.buffer);
  })
);

onboardingRouter.use(authenticate);

const FALLBACK_ONBOARDING_SECTIONS: any[] = [
  {
    id: "sec-personal",
    title: "Personal & Identity Details",
    description: "Personal, contact, address, and statutory identity details.",
    order: 2,
    enabled: true,
    icon: "User",
    fields: [
      { id: "fld-firstName", name: "firstName", label: "First Name", type: "TEXT", required: true, order: 1 },
      { id: "fld-lastName", name: "lastName", label: "Last Name", type: "TEXT", required: true, order: 2 },
      { id: "fld-phone", name: "phone", label: "Mobile Number", type: "PHONE", required: true, order: 3 },
      { id: "fld-pan", name: "pan", label: "PAN Number", type: "TEXT", required: false, order: 4 },
      { id: "fld-aadhaar", name: "aadhaar", label: "Aadhaar Number", type: "TEXT", required: false, order: 5 },
    ],
  },
  {
    id: "sec-family",
    title: "Family & Emergency",
    description: "Family details and emergency contact information.",
    order: 3,
    enabled: true,
    icon: "Users",
    fields: [],
  },
  {
    id: "sec-education",
    title: "Academic History",
    description: "Add your educational qualifications.",
    order: 4,
    enabled: true,
    icon: "GraduationCap",
    isRepeating: true,
    fields: [],
  },
  {
    id: "sec-experience",
    title: "Previous Employment",
    description: "Add prior work experience if applicable.",
    order: 5,
    enabled: true,
    icon: "Briefcase",
    isRepeating: true,
    fields: [],
  },
  {
    id: "sec-banking",
    title: "Bank & Statutory",
    description: "Salary disbursement bank account and PF/ESIC details.",
    order: 6,
    enabled: true,
    icon: "Landmark",
    fields: [],
  },
  {
    id: "sec-documents",
    title: "KYC & Document Upload",
    description: "Upload mandatory verification documents.",
    order: 7,
    enabled: true,
    icon: "UploadCloud",
    fields: [],
    documents: [
      { id: "doc-pan", name: "PAN Card", required: true, acceptedFormats: ["PDF", "JPG", "JPEG", "PNG"], maxSizeBytes: 5 * 1024 * 1024, category: "IDENTITY" },
      { id: "doc-aadhaar", name: "Aadhaar Card", required: true, acceptedFormats: ["PDF", "JPG", "JPEG", "PNG"], maxSizeBytes: 5 * 1024 * 1024, category: "IDENTITY" },
    ],
  },
  {
    id: "sec-policies",
    title: "Company Policies",
    description: "Review and accept company policies and declarations.",
    order: 8,
    enabled: true,
    icon: "ShieldCheck",
    fields: [
      { id: "fld-coc", name: "codeOfConductAccepted", label: "Code of Conduct", type: "CHECKBOX", required: true, order: 1 },
      { id: "fld-nda", name: "ndaAccepted", label: "Non-Disclosure Agreement", type: "CHECKBOX", required: true, order: 2 },
      { id: "fld-posh", name: "poshAccepted", label: "POSH Policy", type: "CHECKBOX", required: true, order: 3 },
    ],
  },
];

async function ensureOnboardingConfig() {
  const existing = await prisma.onboardingConfig.findFirst({
    orderBy: { version: "desc" },
  });
  if (existing) return existing;

  let seedConfig: any = null;
  try {
    const seedPath = path.resolve(process.cwd(), "prisma", "seed-data.json");
    if (fs.existsSync(seedPath)) {
      const parsed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
      seedConfig = parsed?.onboardingConfig ?? null;
    }
  } catch {
    seedConfig = null;
  }

  try {
    return await prisma.onboardingConfig.create({
      data: {
        id: seedConfig?.id || "cfg-onb-default",
        tenantId: seedConfig?.tenantId || "tenant-ga",
        title: seedConfig?.title || "Standard Enterprise Candidate Onboarding",
        version: typeof seedConfig?.version === "number" ? seedConfig.version : 1,
        isPublished: seedConfig?.isPublished ?? true,
        publishedAt: seedConfig?.publishedAt ?? new Date().toISOString(),
        sections: (seedConfig?.sections || FALLBACK_ONBOARDING_SECTIONS) as Prisma.InputJsonValue,
      },
    });
  } catch {
    const retry = await prisma.onboardingConfig.findFirst({
      orderBy: { version: "desc" },
    });
    if (retry) return retry;
    throw new ApiError(500, "Failed to initialize onboarding configuration.");
  }
}

function buildEmployeeOnboardingSyncData(formData: Record<string, any>): Prisma.EmployeeUpdateInput {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const genderVal = str(formData.gender);
  const validGender: Gender | undefined =
    genderVal === "MALE" || genderVal === "FEMALE" || genderVal === "OTHER" ? genderVal : undefined;

  const educationVal =
    formData.education ?? formData["sec-education"] ?? formData["sec_education"] ?? formData.educationDetails;
  const experienceVal =
    formData.experience ?? formData["sec-experience"] ?? formData["sec_experience"] ?? formData.workExperienceDetails;
  const offerVal = formData.offerAccepted !== undefined ? formData.offerAccepted : formData.acceptOffer;
  const policiesVal =
    formData.policiesAccepted !== undefined
      ? formData.policiesAccepted
      : formData.acceptPolicies !== undefined
      ? formData.acceptPolicies
      : formData.codeOfConduct !== undefined ||
        formData.ndaAccepted !== undefined ||
        formData.poshAcknowledged !== undefined
      ? Boolean(
          formData.codeOfConduct &&
            formData.ndaAccepted &&
            formData.ipAgreement &&
            formData.poshAcknowledged &&
            formData.leaveAttendancePolicy &&
            formData.itSecurityPolicy &&
            formData.employeeHandbook &&
            formData.declAccuracyInfo &&
            formData.declAuthenticDocs &&
            formData.declConflictOfInterest &&
            formData.declDataProcessing
        )
      : undefined;

  const familyObj =
    formData.familyDetails && typeof formData.familyDetails === "object"
      ? formData.familyDetails
      : formData.fathersName || formData.mothersName || formData.spouseName
      ? {
          fathersName: formData.fathersName ?? "",
          mothersName: formData.mothersName ?? "",
          spouseName: formData.spouseName ?? "",
        }
      : undefined;

  const socialObj =
    formData.socialDetails && typeof formData.socialDetails === "object"
      ? formData.socialDetails
      : formData.linkedinUrl || formData.githubUrl || formData.portfolioUrl
      ? {
          linkedin: str(formData.linkedinUrl) ?? "",
          github: str(formData.githubUrl) ?? "",
          portfolio: str(formData.portfolioUrl) ?? "",
        }
      : undefined;

  return {
    ...(str(formData.firstName) ? { firstName: str(formData.firstName) } : {}),
    ...(str(formData.middleName) ? { middleName: str(formData.middleName) } : {}),
    ...(str(formData.lastName) ? { lastName: str(formData.lastName) } : {}),
    ...(str(formData.dob) ? { dob: str(formData.dob) } : {}),
    ...(validGender ? { gender: validGender } : {}),
    ...(str(formData.bloodGroup) ? { bloodGroup: str(formData.bloodGroup) } : {}),
    ...(str(formData.maritalStatus) ? { maritalStatus: str(formData.maritalStatus) } : {}),
    ...(str(formData.nationality) ? { nationality: str(formData.nationality) } : {}),
    ...(str(formData.personalEmail) ? { personalEmail: str(formData.personalEmail) } : {}),
    ...(str(formData.phone) || str(formData.personalMobile)
      ? { phone: str(formData.phone) || str(formData.personalMobile) }
      : {}),
    ...(str(formData.alternatePhone) ? { alternatePhone: str(formData.alternatePhone) } : {}),
    ...(str(formData.presentAddress) ? { presentAddress: str(formData.presentAddress) } : {}),
    ...(str(formData.permanentAddress) ? { permanentAddress: str(formData.permanentAddress) } : {}),
    ...(str(formData.presentCity) ? { presentCity: str(formData.presentCity) } : {}),
    ...(str(formData.permanentCity) ? { permanentCity: str(formData.permanentCity) } : {}),
    ...(str(formData.presentState) ? { presentState: str(formData.presentState) } : {}),
    ...(str(formData.permanentState) ? { permanentState: str(formData.permanentState) } : {}),
    ...(str(formData.presentPincode) ? { presentPincode: str(formData.presentPincode) } : {}),
    ...(str(formData.permanentPincode) ? { permanentPincode: str(formData.permanentPincode) } : {}),
    ...(str(formData.emergencyContactName) ? { emergencyContactName: str(formData.emergencyContactName) } : {}),
    ...(str(formData.emergencyContactRelation) ? { emergencyContactRelation: str(formData.emergencyContactRelation) } : {}),
    ...(str(formData.emergencyContactPhone) ? { emergencyContactPhone: str(formData.emergencyContactPhone) } : {}),
    ...(str(formData.nomineeName) ? { nomineeName: str(formData.nomineeName) } : {}),
    ...(str(formData.nomineeRelationship) ? { nomineeRelationship: str(formData.nomineeRelationship) } : {}),
    ...(str(formData.bankName) ? { bankName: str(formData.bankName) } : {}),
    ...(str(formData.accountHolderName) ? { accountHolderName: str(formData.accountHolderName) } : {}),
    ...(str(formData.accountNumber) ? { accountNumber: str(formData.accountNumber) } : {}),
    ...(str(formData.ifscCode) ? { ifscCode: str(formData.ifscCode) } : {}),
    ...(str(formData.pan) ? { pan: str(formData.pan) } : {}),
    ...(str(formData.aadhaar) ? { aadhaar: str(formData.aadhaar) } : {}),
    ...(str(formData.uan) ? { uan: str(formData.uan) } : {}),
    ...(str(formData.esicNumber) ? { esicNumber: str(formData.esicNumber) } : {}),
    ...(familyObj ? { familyDetails: familyObj as Prisma.InputJsonValue } : {}),
    ...(Array.isArray(educationVal) ? { educationDetails: educationVal as Prisma.InputJsonValue } : {}),
    ...(Array.isArray(experienceVal) ? { workExperienceDetails: experienceVal as Prisma.InputJsonValue } : {}),
    ...(socialObj ? { socialDetails: socialObj as Prisma.InputJsonValue } : {}),
    ...(formData.firstReference && typeof formData.firstReference === "object"
      ? { firstReference: formData.firstReference as Prisma.InputJsonValue }
      : {}),
    ...(formData.secondReference && typeof formData.secondReference === "object"
      ? { secondReference: formData.secondReference as Prisma.InputJsonValue }
      : {}),
    ...(offerVal !== undefined ? { offerLetterAccepted: Boolean(offerVal) } : {}),
    ...(policiesVal !== undefined ? { policiesAccepted: Boolean(policiesVal) } : {}),
  };
}

function ensureSelfOrHr(req: Request, employeeId: string): void {
  const isHr = req.user ? hasPermission(req.user.role, "employees:write") : false;
  if (!isHr && req.user?.employeeId !== employeeId) {
    throw new ApiError(403, "Insufficient permissions to access this onboarding dossier.");
  }
}

function ensureDossierEditable(req: Request, status?: string): void {
  const isHr = req.user ? hasPermission(req.user.role, "employees:write") : false;
  if (isHr) return;
  if (status === "APPROVED") {
    throw new ApiError(409, "Your onboarding dossier has already been approved and locked.");
  }
  if (status === "REJECTED") {
    throw new ApiError(403, "This onboarding application has been closed.");
  }
  if (status === "SUBMITTED" || status === "RESUBMITTED") {
    throw new ApiError(
      409,
      "Your onboarding dossier is currently under HR review and cannot be edited unless HR requests changes."
    );
  }
}

function refreshDossierDocumentUrls<T extends { uploadedDocuments?: unknown } | null>(
  req: Request,
  dossier: T
): T {
  if (!dossier || !Array.isArray(dossier.uploadedDocuments)) return dossier;
  const refreshedDocs = dossier.uploadedDocuments.map((doc: any) => {
    if (!doc || typeof doc !== "object") return doc;
    const rawUrl = typeof doc.url === "string" ? doc.url : "";
    const match = /\/api\/onboarding\/files\/([^/?#]+)/.exec(rawUrl);
    if (match?.[1]) {
      return { ...doc, url: buildPublicApiFileUrl(req, match[1]) };
    }
    return doc;
  });
  return { ...dossier, uploadedDocuments: refreshedDocs };
}

// --- CONFIG ---
onboardingRouter.get(
  "/config",
  asyncHandler(async (_req: Request, res: Response) => {
    const config = await ensureOnboardingConfig();
    res.json({ success: true, data: config });
  })
);

onboardingRouter.put(
  "/config",
  requirePermission("employees:write"),
  validate({ body: updateOnboardingConfigSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id, tenantId, title, version, sections } = req.body;
    const existing = id
      ? await prisma.onboardingConfig.findUnique({ where: { id } })
      : await prisma.onboardingConfig.findFirst({ orderBy: { version: "desc" } });

    const config = existing
      ? await prisma.onboardingConfig.update({
          where: { id: existing.id },
          data: {
            title,
            version: version ?? existing.version,
            sections: sections as Prisma.InputJsonValue,
          },
        })
      : await prisma.onboardingConfig.create({
          data: {
            tenantId: tenantId || "ga-tenant",
            title,
            version: version ?? 1,
            sections: sections as Prisma.InputJsonValue,
          },
        });

    await recordAuditLog({
      req,
      action: "Onboarding Form Config Updated",
      module: "Onboarding",
      recordId: config.id,
      details: `Updated onboarding config "${config.title}" (v${config.version})`,
    });

    res.json({ success: true, data: config });
  })
);

onboardingRouter.post(
  "/config/publish",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const latest = await prisma.onboardingConfig.findFirst({
      orderBy: { version: "desc" },
    });
    if (!latest) {
      throw new ApiError(404, "No onboarding configuration found to publish");
    }

    const updated = await prisma.onboardingConfig.update({
      where: { id: latest.id },
      data: {
        isPublished: true,
        publishedAt: new Date().toISOString(),
        version: latest.version + 1,
      },
    });

    await recordAuditLog({
      req,
      action: "Onboarding Form Config Published",
      module: "Onboarding",
      recordId: updated.id,
      details: `Published onboarding config v${updated.version}`,
    });

    res.json({ success: true, data: updated });
  })
);

// --- DOSSIERS ---
onboardingRouter.get(
  "/dossiers",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const dossiers = await prisma.candidateDossier.findMany({
      orderBy: { lastSavedAt: "desc" },
    });
    res.json({
      success: true,
      data: dossiers.map((d) => refreshDossierDocumentUrls(req, d)),
    });
  })
);

onboardingRouter.get(
  "/dossiers/:employeeId",
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    ensureSelfOrHr(req, employeeId);
    const dossier = await prisma.candidateDossier.findFirst({
      where: { employeeId },
      orderBy: { lastSavedAt: "desc" },
    });
    res.json({ success: true, data: refreshDossierDocumentUrls(req, dossier) });
  })
);

onboardingRouter.patch(
  "/dossiers/:employeeId/draft",
  validate({ body: saveDossierDraftSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    ensureSelfOrHr(req, employeeId);

    const { currentSectionId, formData, uploadedDocuments } = req.body;
    const existing = await prisma.candidateDossier.findFirst({ where: { employeeId } });
    ensureDossierEditable(req, existing?.status);

    let dossier;
    if (existing) {
      const mergedForm = {
        ...((existing.formData as Record<string, unknown>) || {}),
        ...formData,
      };
      dossier = await prisma.candidateDossier.update({
        where: { id: existing.id },
        data: {
          currentSectionId: currentSectionId ?? existing.currentSectionId,
          formData: mergedForm as Prisma.InputJsonValue,
          ...(uploadedDocuments !== undefined
            ? { uploadedDocuments: uploadedDocuments as Prisma.InputJsonValue }
            : {}),
          status: existing.status === "NOT_STARTED" ? "IN_PROGRESS" : existing.status,
        },
      });
    } else {
      const config = await ensureOnboardingConfig();
      dossier = await prisma.candidateDossier.create({
        data: {
          employeeId,
          configId: config.id,
          configVersion: config.version,
          status: "IN_PROGRESS",
          currentSectionId: currentSectionId ?? null,
          formData: formData as Prisma.InputJsonValue,
          uploadedDocuments: (uploadedDocuments ?? []) as Prisma.InputJsonValue,
        },
      });
    }

    await prisma.employee.update({
      where: { id: employeeId },
      data: { onboardingStatus: "IN_PROGRESS" },
    });

    res.json({ success: true, data: dossier });
  })
);

onboardingRouter.post(
  "/dossiers/:employeeId/upload",
  validate({ body: uploadDocumentFileSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    ensureSelfOrHr(req, employeeId);

    const existing = await prisma.candidateDossier.findFirst({
      where: { employeeId },
      select: { status: true },
    });
    ensureDossierEditable(req, existing?.status);

    const { fileName, mimeType, dataUrl } = req.body as {
      fileName: string;
      mimeType: string;
      dataUrl: string;
    };

    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId,
      fileName,
      mimeType,
      dataUrl,
    });

    res.status(201).json({
      success: true,
      data: {
        ...saved,
        fileName,
        mimeType,
      },
    });
  })
);

onboardingRouter.post(
  "/dossiers/:employeeId/submit",
  validate({ body: submitDossierSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    ensureSelfOrHr(req, employeeId);

    const { formData, uploadedDocuments } = req.body;
    const now = new Date();
    const existing = await prisma.candidateDossier.findFirst({ where: { employeeId } });
    ensureDossierEditable(req, existing?.status);
    const isResubmission = existing?.status === "CHANGES_REQUESTED";
    const nextDossierStatus = isResubmission ? "RESUBMITTED" : "SUBMITTED";

    let dossier;
    if (existing) {
      dossier = await prisma.candidateDossier.update({
        where: { id: existing.id },
        data: {
          formData: formData as Prisma.InputJsonValue,
          uploadedDocuments: uploadedDocuments as Prisma.InputJsonValue,
          status: nextDossierStatus,
          submittedAt: now,
        },
      });
    } else {
      const config = await ensureOnboardingConfig();
      dossier = await prisma.candidateDossier.create({
        data: {
          employeeId,
          configId: config.id,
          configVersion: config.version,
          status: nextDossierStatus,
          formData: formData as Prisma.InputJsonValue,
          uploadedDocuments: uploadedDocuments as Prisma.InputJsonValue,
          submittedAt: now,
        },
      });
    }

    const updatedEmployee = await prisma.employee.update({
      where: { id: employeeId },
      data: {
        ...buildEmployeeOnboardingSyncData(formData),
        onboardingStatus: "SUBMITTED",
      },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        employeeCode: true,
      },
    });

    if (Array.isArray(uploadedDocuments) && uploadedDocuments.length > 0) {
      const existingDocs = await prisma.employeeDocument.findMany({
        where: { employeeId },
        select: { id: true, title: true },
      });
      const existingByTitle = new Map(existingDocs.map((d) => [d.title, d.id]));
      const allowedCategories = new Set<DocumentCategory>([
        "IDENTITY",
        "ACADEMIC",
        "EXPERIENCE",
        "PAYROLL",
        "COMPANY_POLICY",
        "OTHER",
      ]);

      const docsToCreate: Prisma.EmployeeDocumentCreateManyInput[] = [];
      for (const d of uploadedDocuments) {
        if (!d?.name) continue;
        const title = String(d.name);
        const category: DocumentCategory = allowedCategories.has(d.category)
          ? d.category
          : "IDENTITY";
        const fileSize = String(d.size || "120 KB");
        const fileType = String(d.type || "application/pdf");
        const r2Key = d.url ? String(d.url) : d.r2Key ? String(d.r2Key) : null;

        const existingDocId = existingByTitle.get(title);
        if (existingDocId) {
          await prisma.employeeDocument.update({
            where: { id: existingDocId },
            data: { category, fileSize, fileType, r2Key },
          });
        } else {
          docsToCreate.push({
            employeeId,
            title,
            category,
            fileSize,
            fileType,
            r2Key,
          });
        }
      }
      if (docsToCreate.length > 0) {
        await prisma.employeeDocument.createMany({ data: docsToCreate });
      }
    }

    const hrAdmins = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: ["HR_ADMIN", "SUPER_ADMIN"] },
      },
      select: { id: true, email: true, role: true },
    });

    const candidateName = `${updatedEmployee.firstName} ${updatedEmployee.lastName}`.trim();
    if (hrAdmins.length > 0) {
      await prisma.notificationItem.createMany({
        data: hrAdmins.map((hr) => ({
          userId: hr.id,
          title: isResubmission
            ? `Onboarding Resubmitted (${updatedEmployee.employeeCode})`
            : `Onboarding Dossier Submitted (${updatedEmployee.employeeCode})`,
          message: `${candidateName} ${isResubmission ? "resubmitted updated" : "submitted"} onboarding details & KYC documents for HR verification.`,
          type: "employee",
          link: "/people/employees",
        })),
      });
    }

    const primaryHrEmail =
      hrAdmins.find((u) => u.role === "HR_ADMIN")?.email || hrAdmins[0]?.email;

    const emailDelivery = await sendOnboardingSubmittedEmails({
      candidateEmail: updatedEmployee.personalEmail || updatedEmployee.email || "",
      candidateName,
      employeeCode: updatedEmployee.employeeCode,
      hrEmail: primaryHrEmail,
      portalBaseUrl: env.APP_URL,
      isResubmission,
    });

    await recordAuditLog({
      req,
      action: isResubmission ? "Onboarding Dossier Resubmitted" : "Onboarding Dossier Submitted",
      module: "Onboarding",
      recordId: dossier.id,
      details: `Employee ${employeeId} (${updatedEmployee.employeeCode}) ${isResubmission ? "resubmitted" : "submitted"} onboarding dossier`,
    });

    res.json({ success: true, data: { ...dossier, emailDelivery } });
  })
);

onboardingRouter.post(
  "/dossiers/:employeeId/review",
  requirePermission("employees:write"),
  validate({ body: reviewDossierSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    const { decision, reviewNotes } = req.body as {
      decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
      reviewNotes?: string;
    };

    const existing = await prisma.candidateDossier.findFirst({ where: { employeeId } });
    if (!existing) {
      throw new ApiError(404, "Onboarding dossier not found");
    }

    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.candidateDossier.update({
        where: { id: existing.id },
        data: {
          status: decision,
          reviewNotes: reviewNotes ?? null,
          reviewedAt: now,
          reviewedBy: req.user?.email || "HR Admin",
          approvedAt: decision === "APPROVED" ? now : null,
        },
      });

      const currentEmp = await tx.employee.findUnique({
        where: { id: employeeId },
        select: { employeeCode: true },
      });

      const promotedEmployeeCode =
        decision === "APPROVED" && isCandidateCode(currentEmp?.employeeCode)
          ? await generateNextOfficialCode(tx)
          : undefined;

      const syncedFormData = (existing.formData as Record<string, any>) || {};
      const updatedEmp = await tx.employee.update({
        where: { id: employeeId },
        data: {
          ...(decision === "APPROVED" ? buildEmployeeOnboardingSyncData(syncedFormData) : {}),
          ...(promotedEmployeeCode ? { employeeCode: promotedEmployeeCode } : {}),
          onboardingCompleted: decision === "APPROVED",
          onboardingStatus: decision === "APPROVED" ? "VERIFIED" : "IN_PROGRESS",
          ...(decision === "APPROVED" ? { status: "ACTIVE" } : {}),
          ...(decision === "REJECTED" ? { status: "TERMINATED" } : {}),
        },
        select: {
          employeeCode: true,
          firstName: true,
          lastName: true,
          email: true,
          personalEmail: true,
        },
      });

      if (decision === "REJECTED") {
        await tx.user.updateMany({
          where: { employeeId },
          data: { isActive: false, tokenVersion: { increment: 1 } },
        });
      }

      return { updated, updatedEmp, promotedEmployeeCode };
    });

    const candidateUser = await prisma.user.findFirst({
      where: { employeeId },
      select: { id: true },
    });
    if (candidateUser) {
      await prisma.notificationItem.create({
        data: {
          userId: candidateUser.id,
          title:
            decision === "APPROVED"
              ? `Onboarding Approved (${result.updatedEmp.employeeCode})`
              : decision === "CHANGES_REQUESTED"
              ? "Onboarding Changes Requested"
              : "Onboarding Application Closed",
          message:
            decision === "APPROVED"
              ? `Your onboarding dossier was approved! Official Employee ID: ${result.updatedEmp.employeeCode}. Full HRMS access is now unlocked.`
              : decision === "CHANGES_REQUESTED"
              ? `HR requested updates on your onboarding dossier${reviewNotes ? `: ${reviewNotes}` : "."}`
              : `Your onboarding dossier was marked as rejected${reviewNotes ? `: ${reviewNotes}` : "."}`,
          type: "employee",
          link: decision === "APPROVED" ? "/dashboard" : "/onboarding",
        },
      });
    }

    const emailDelivery = await sendOnboardingReviewEmail({
      to: result.updatedEmp.personalEmail || result.updatedEmp.email || "",
      candidateName: `${result.updatedEmp.firstName} ${result.updatedEmp.lastName}`.trim(),
      employeeCode: result.updatedEmp.employeeCode,
      workEmail: result.updatedEmp.email || "",
      decision,
      reviewNotes,
      portalBaseUrl: env.APP_URL,
    });

    await recordAuditLog({
      req,
      action: `Onboarding Dossier ${decision}`,
      module: "Onboarding",
      recordId: result.updated.id,
      details: result.promotedEmployeeCode
        ? `HR reviewed onboarding dossier for ${employeeId}: ${decision} (Assigned official ID ${result.promotedEmployeeCode})`
        : `HR reviewed onboarding dossier for ${employeeId}: ${decision}`,
    });

    res.json({
      success: true,
      data: {
        ...result.updated,
        employeeCode: result.updatedEmp.employeeCode,
        emailDelivery,
      },
    });
  })
);
