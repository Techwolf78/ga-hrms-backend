import { Router, Request, Response } from "express";
import { PaymentMode, PayrollStatus } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import {
  runPayrollSchema,
  updatePayrollStatusSchema,
  upsertSalaryStructureSchema,
} from "./payroll.schema";

export const payrollRouter = Router();
payrollRouter.use(authenticate);

function formatMonthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, (m || 1) - 1, 1);
  return d.toLocaleString("en-US", { month: "long", year: "numeric" });
}

// Bootstrap salary structures, payroll records, and payslips
payrollRouter.get(
  "/bootstrap",
  asyncHandler(async (req: Request, res: Response) => {
    const isPayrollAdmin = req.user ? hasPermission(req.user.role, "payroll:run") : false;
    const empFilter = !isPayrollAdmin && req.user?.employeeId ? { employeeId: req.user.employeeId } : undefined;

    const [salaryStructures, payrollRecords, payslips] = await Promise.all([
      prisma.salaryStructure.findMany({ where: empFilter }),
      prisma.payrollRecord.findMany({
        where: empFilter,
        orderBy: { month: "desc" },
      }),
      prisma.payslip.findMany({
        where: empFilter,
        orderBy: { month: "desc" },
      }),
    ]);

    res.json({
      success: true,
      data: {
        salaryStructures,
        payrollRecords,
        payslips,
      },
    });
  })
);

// Update salary structure
payrollRouter.put(
  "/salary-structures/:employeeId",
  requirePermission("payroll:run"),
  validate({ body: upsertSalaryStructureSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const employeeId = String(req.params.employeeId);
    const structure = await prisma.salaryStructure.upsert({
      where: { employeeId },
      update: req.body,
      create: { employeeId, ...req.body },
    });

    await recordAuditLog({
      req,
      action: "Salary Structure Updated",
      module: "Payroll",
      recordId: employeeId,
      details: `Updated salary structure for ${employeeId} (Monthly CTC: ${structure.monthlyCtc})`,
    });

    res.json({ success: true, data: structure });
  })
);

// Process monthly payroll run
payrollRouter.post(
  "/run",
  requirePermission("payroll:run"),
  validate({ body: runPayrollSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { month, employeeIds } = req.body as { month: string; employeeIds: string[] };
    const monthName = formatMonthName(month);
    const workingDaysInMonth = 22;
    const processedDate = new Date().toISOString().split("T")[0];

    const results = await prisma.$transaction(async (tx) => {
      const createdRecords = [];
      const createdPayslips = [];

      for (const empId of employeeIds) {
        const [emp, structure, attRecords] = await Promise.all([
          tx.employee.findUnique({ where: { id: empId } }),
          tx.salaryStructure.findUnique({ where: { employeeId: empId } }),
          tx.attendanceRecord.findMany({
            where: { employeeId: empId, date: { startsWith: month } },
          }),
        ]);
        if (!emp || !structure) continue;

        let presentDays = 0;
        let paidLeaveDays = 0;
        let lopDays = 0;

        for (const a of attRecords) {
          if (a.status === "PRESENT" || a.status === "LATE") presentDays += 1;
          else if (a.status === "HALF_DAY") presentDays += 0.5;
          else if (a.status === "LEAVE") paidLeaveDays += 1;
          else if (a.status === "ABSENT") lopDays += 1;
        }

        if (attRecords.length === 0) {
          presentDays = workingDaysInMonth;
        }

        const grossSalary =
          structure.basic +
          structure.hra +
          structure.specialAllowance +
          structure.conveyance +
          structure.medicalAllowance +
          structure.bonus;

        const lopDeduction = Math.round((grossSalary / workingDaysInMonth) * lopDays);
        const totalDeductions =
          structure.pfEmployee +
          structure.esicEmployee +
          structure.professionalTax +
          structure.tdsMonthly +
          structure.otherDeductions +
          lopDeduction;
        const netSalary = Math.max(0, Math.round(grossSalary - totalDeductions));

        const payrollRecord = await tx.payrollRecord.upsert({
          where: { employeeId_month: { employeeId: empId, month } },
          update: {
            monthName,
            workingDaysInMonth,
            presentDays,
            paidLeaveDays,
            lopDays,
            grossSalary,
            totalDeductions,
            netSalary,
            pfDeduction: structure.pfEmployee,
            esicDeduction: structure.esicEmployee,
            ptDeduction: structure.professionalTax,
            tdsDeduction: structure.tdsMonthly,
            lopDeduction,
            status: "PROCESSED",
            processedDate,
          },
          create: {
            month,
            monthName,
            employeeId: empId,
            workingDaysInMonth,
            presentDays,
            paidLeaveDays,
            lopDays,
            grossSalary,
            totalDeductions,
            netSalary,
            pfDeduction: structure.pfEmployee,
            esicDeduction: structure.esicEmployee,
            ptDeduction: structure.professionalTax,
            tdsDeduction: structure.tdsMonthly,
            lopDeduction,
            status: "PROCESSED",
            processedDate,
            paymentMode: "BANK_TRANSFER",
          },
        });

        const [yearNum] = month.split("-").map(Number);
        const payslip = await tx.payslip.upsert({
          where: { payrollRecordId: payrollRecord.id },
          update: {
            month: monthName.split(" ")[0],
            year: yearNum || 2026,
            issueDate: processedDate,
          },
          create: {
            payrollRecordId: payrollRecord.id,
            employeeId: empId,
            month: monthName.split(" ")[0],
            year: yearNum || 2026,
            issueDate: processedDate,
          },
        });

        createdRecords.push(payrollRecord);
        createdPayslips.push(payslip);
      }

      return { payrollRecords: createdRecords, payslips: createdPayslips };
    });

    await recordAuditLog({
      req,
      action: "Payroll Run Processed",
      module: "Payroll",
      details: `Processed payroll for ${results.payrollRecords.length} employees (${monthName})`,
    });

    res.status(201).json({ success: true, data: results });
  })
);

// Update payroll record status
payrollRouter.patch(
  "/records/:id/status",
  requirePermission("payroll:run"),
  validate({ body: updatePayrollStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { status, paymentMode, transactionRef } = req.body as {
      status: PayrollStatus;
      paymentMode?: PaymentMode;
      transactionRef?: string;
    };

    const existing = await prisma.payrollRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Payroll record not found");
    }

    const updated = await prisma.payrollRecord.update({
      where: { id },
      data: {
        status,
        ...(paymentMode ? { paymentMode } : {}),
        ...(transactionRef !== undefined ? { transactionRef } : {}),
      },
    });

    res.json({ success: true, data: updated });
  })
);

