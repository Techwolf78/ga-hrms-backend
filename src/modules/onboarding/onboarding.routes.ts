import { Router, Request, Response } from "express";
import { DocumentCategory, Gender, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { generateNextOfficialCode, isCandidateCode } from "../employees/employeeCode";
import {
  reviewDossierSchema,
  saveDossierDraftSchema,
  submitDossierSchema,
  updateOnboardingConfigSchema,
} from "./onboarding.schema";

export const onboardingRouter = Router();
onboardingRouter.use(authenticate);

function buildEmployeeOnboardingSyncData(formData: Record<string, any>): Prisma.EmployeeUpdateInput {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const genderVal = str(formData.gender);
  const validGender: Gender | undefined =
    genderVal === "MALE" || genderVal === "FEMALE" || genderVal === "OTHER" ? genderVal : undefined;

  return {
    ...(str(formData.firstName) ? { firstName: str(formData.firstName) } : {}),
    ...(str(formData.middleName) ? { middleName: str(formData.middleName) } : {}),
    ...(str(formData.lastName) ? { lastName: str(formData.lastName) } : {}),
    ...(str(formData.dob) ? { dob: str(formData.dob) } : {}),
    ...(validGender ? { gender: validGender } : {}),
    ...(str(formData.bloodGroup) ? { bloodGroup: str(formData.bloodGroup) } : {}),
    ...(str(formData.maritalStatus) ? { maritalStatus: str(formData.maritalStatus) } : {}),
    ...(str(formData.personalEmail) ? { personalEmail: str(formData.personalEmail) } : {}),
    ...(str(formData.personalMobile) ? { phone: str(formData.personalMobile) } : {}),
    ...(str(formData.presentAddress) ? { presentAddress: str(formData.presentAddress) } : {}),
    ...(str(formData.permanentAddress) ? { permanentAddress: str(formData.permanentAddress) } : {}),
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
    ...(formData.fathersName || formData.mothersName || formData.spouseName
      ? {
          familyDetails: {
            fathersName: formData.fathersName ?? "",
            mothersName: formData.mothersName ?? "",
            spouseName: formData.spouseName ?? "",
          } as Prisma.InputJsonValue,
        }
      : {}),
    ...(formData.education ? { educationDetails: formData.education as Prisma.InputJsonValue } : {}),
    ...(formData.experience ? { workExperienceDetails: formData.experience as Prisma.InputJsonValue } : {}),
    ...(formData.acceptOffer !== undefined ? { offerLetterAccepted: Boolean(formData.acceptOffer) } : {}),
    ...(formData.acceptPolicies !== undefined ? { policiesAccepted: Boolean(formData.acceptPolicies) } : {}),
  };
}

function ensureSelfOrHr(req: Request, employeeId: string): void {
  const isHr = req.user ? hasPermission(req.user.role, "employees:write") : false;
  if (!isHr && req.user?.employeeId !== employeeId) {
    throw new ApiError(403, "Insufficient permissions to access this onboarding dossier.");
  }
}

// --- CONFIG ---
onboardingRouter.get(
  "/config",
  asyncHandler(async (_req: Request, res: Response) => {
    const config = await prisma.onboardingConfig.findFirst({
      orderBy: { version: "desc" },
    });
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
  asyncHandler(async (_req: Request, res: Response) => {
    const dossiers = await prisma.candidateDossier.findMany({
      orderBy: { lastSavedAt: "desc" },
    });
    res.json({ success: true, data: dossiers });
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
    res.json({ success: true, data: dossier });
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
      const config = await prisma.onboardingConfig.findFirst({ orderBy: { version: "desc" } });
      if (!config) {
        throw new ApiError(400, "No onboarding configuration available.");
      }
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
  "/dossiers/:employeeId/submit",
  validate({ body: submitDossierSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    ensureSelfOrHr(req, employeeId);

    const { formData, uploadedDocuments } = req.body;
    const now = new Date();
    const existing = await prisma.candidateDossier.findFirst({ where: { employeeId } });

    let dossier;
    if (existing) {
      dossier = await prisma.candidateDossier.update({
        where: { id: existing.id },
        data: {
          formData: formData as Prisma.InputJsonValue,
          uploadedDocuments: uploadedDocuments as Prisma.InputJsonValue,
          status: "SUBMITTED",
          submittedAt: now,
        },
      });
    } else {
      const config = await prisma.onboardingConfig.findFirst({ orderBy: { version: "desc" } });
      if (!config) {
        throw new ApiError(400, "No onboarding configuration available.");
      }
      dossier = await prisma.candidateDossier.create({
        data: {
          employeeId,
          configId: config.id,
          configVersion: config.version,
          status: "SUBMITTED",
          formData: formData as Prisma.InputJsonValue,
          uploadedDocuments: uploadedDocuments as Prisma.InputJsonValue,
          submittedAt: now,
        },
      });
    }

    await prisma.employee.update({
      where: { id: employeeId },
      data: {
        ...buildEmployeeOnboardingSyncData(formData),
        onboardingStatus: "SUBMITTED",
      },
    });

    if (Array.isArray(uploadedDocuments) && uploadedDocuments.length > 0) {
      const existingDocs = await prisma.employeeDocument.findMany({
        where: { employeeId },
        select: { title: true },
      });
      const existingTitles = new Set(existingDocs.map((d) => d.title));
      const newDocs = uploadedDocuments
        .filter((d: any) => d?.name && !existingTitles.has(d.name))
        .map((d: any) => ({
          employeeId,
          title: String(d.name),
          category: "IDENTITY" as DocumentCategory,
          fileSize: String(d.size || "120 KB"),
          fileType: String(d.type || "application/pdf"),
        }));
      if (newDocs.length > 0) {
        await prisma.employeeDocument.createMany({ data: newDocs });
      }
    }

    await recordAuditLog({
      req,
      action: "Onboarding Dossier Submitted",
      module: "Onboarding",
      recordId: dossier.id,
      details: `Employee ${employeeId} submitted onboarding dossier`,
    });

    res.json({ success: true, data: dossier });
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
        select: { employeeCode: true },
      });

      if (decision === "REJECTED") {
        await tx.user.updateMany({
          where: { employeeId },
          data: { isActive: false },
        });
      }

      return { updated, employeeCode: updatedEmp.employeeCode, promotedEmployeeCode };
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
        employeeCode: result.employeeCode,
      },
    });
  })
);
