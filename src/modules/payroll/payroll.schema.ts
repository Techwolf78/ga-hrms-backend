import { z } from "zod";

export const upsertSalaryStructureSchema = z.object({
  monthlyCtc: z.number().nonnegative(),
  annualCtc: z.number().nonnegative(),
  basic: z.number().nonnegative(),
  hra: z.number().nonnegative(),
  specialAllowance: z.number().nonnegative(),
  conveyance: z.number().nonnegative(),
  medicalAllowance: z.number().nonnegative(),
  bonus: z.number().nonnegative().default(0),
  pfEmployee: z.number().nonnegative(),
  esicEmployee: z.number().nonnegative(),
  professionalTax: z.number().nonnegative(),
  tdsMonthly: z.number().nonnegative(),
  otherDeductions: z.number().nonnegative().default(0),
});

export const runPayrollSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM"),
  employeeIds: z.array(z.string().min(1)).min(1),
});

export const updatePayrollStatusSchema = z.object({
  status: z.enum(["DRAFT", "PROCESSED", "LOCKED"]),
  paymentMode: z.enum(["BANK_TRANSFER", "CHEQUE"]).optional(),
  transactionRef: z.string().optional(),
});

