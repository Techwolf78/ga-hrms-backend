import { z } from "zod";

export const updateCompanySchema = z.object({
  name: z.string().min(1).optional(),
  tagline: z.string().nullable().optional(),
  cin: z.string().nullable().optional(),
  gstin: z.string().nullable().optional(),
  pan: z.string().nullable().optional(),
  logo: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  headquarters: z.string().nullable().optional(),
});

export const updateSettingsSchema = z.object({
  companyName: z.string().min(1).optional(),
  legalEntityName: z.string().min(1).optional(),
  cin: z.string().nullable().optional(),
  gstin: z.string().nullable().optional(),
  pan: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  contactEmail: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  workingDaysPerWeek: z.number().int().min(1).max(7).optional(),
  dailyStandardHours: z.number().min(1).max(24).optional(),
  gracePeriodMinutes: z.number().int().min(0).max(180).optional(),
  attendancePolicy: z.record(z.string(), z.unknown()).optional(),
  payrollCycleDay: z.number().int().min(1).max(31).optional(),
  epfEnabled: z.boolean().optional(),
  esicEnabled: z.boolean().optional(),
  ptEnabled: z.boolean().optional(),
  theme: z.enum(["light", "dark", "system"]).optional(),
  compactMode: z.boolean().optional(),
});

export const createBranchSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  city: z.string().min(1),
  state: z.string().min(1),
  address: z.string().min(1),
});

export const updateBranchSchema = createBranchSchema.partial();

export const transferBranchSchema = z.object({
  targetBranchId: z.string().min(1),
});

export const createDepartmentSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  headEmployeeId: z.string().nullable().optional(),
  budget: z.number().nonnegative().optional(),
  openPositions: z.number().int().nonnegative().optional(),
  description: z.string().nullable().optional(),
});

export const updateDepartmentSchema = createDepartmentSchema.partial();

export const createDesignationSchema = z.object({
  title: z.string().min(1),
  code: z.string().min(1),
  departmentId: z.string().min(1),
  level: z.string().min(1),
  minCtc: z.number().nonnegative(),
  maxCtc: z.number().nonnegative(),
});

export const updateDesignationSchema = createDesignationSchema.partial();

