
import { z } from "zod";

export const updateOnboardingConfigSchema = z.object({
  id: z.string().optional(),
  tenantId: z.string().default("ga-tenant"),
  title: z.string().min(1),
  version: z.number().int().positive().optional(),
  sections: z.array(z.any()),
});

export const saveDossierDraftSchema = z.object({
  currentSectionId: z.string().optional(),
  formData: z.record(z.string(), z.any()).default({}),
  uploadedDocuments: z.array(z.any()).optional(),
});

export const submitDossierSchema = z.object({
  formData: z.record(z.string(), z.any()).default({}),
  uploadedDocuments: z.array(z.any()).default([]),
});

export const reviewDossierSchema = z.object({
  decision: z.enum(["APPROVED", "CHANGES_REQUESTED", "REJECTED"]),
  reviewNotes: z.string().optional(),
});

export const uploadDocumentFileSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().positive().max(8 * 1024 * 1024).optional(),
  dataUrl: z.string().min(10),
});
