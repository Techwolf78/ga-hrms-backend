import { z } from "zod";

export const updateLeaveTypeSchema = z.object({
  name: z.string().min(1).optional(),
  annualQuota: z.number().nonnegative().optional(),
  monthlyAccrual: z.number().nonnegative().optional(),
  carryForwardMax: z.number().nonnegative().optional(),
  isEncashable: z.boolean().optional(),
  isPaid: z.boolean().optional(),
  color: z.string().optional(),
  description: z.string().nullable().optional(),
});

export const createHolidaySchema = z.object({
  name: z.string().min(1),
  date: z.string().min(8),
  day: z.string().min(1).optional(),
  year: z.number().int().optional(),
  isOptional: z.boolean().default(false),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("PUBLISHED"),
  branchIds: z.array(z.string()).optional(),
  applicableBranchIds: z.array(z.string()).optional(),
});

export const updateHolidaySchema = createHolidaySchema.partial();

export const createLeaveRequestSchema = z.object({
  employeeId: z.string().min(1).optional(),
  leaveTypeId: z.string().min(1),
  fromDate: z.string().min(8),
  toDate: z.string().min(8),
  days: z.number().positive(),
  isHalfDay: z.boolean().default(false),
  halfDaySession: z.enum(["MORNING", "AFTERNOON"]).nullable().optional(),
  reason: z.string().min(3),
});

export const reviewLeaveRequestSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  rejectionReason: z.string().optional(),
});

