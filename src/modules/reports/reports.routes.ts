import { Router, Request, Response } from "express";
import { EmploymentStatus } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission } from "../../middleware/auth";
import { asyncHandler } from "../../utils/asyncHandler";

export const reportsRouter = Router();
reportsRouter.use(authenticate, requirePermission("audit:read"));

// Executive Overview
reportsRouter.get(
  "/overview",
  asyncHandler(async (_req: Request, res: Response) => {
    const [
      totalEmployees,
      activeEmployees,
      probationEmployees,
      pendingLeaves,
      pendingRegularizations,
      latestPayroll,
      appraisalRecords,
    ] = await Promise.all([
      prisma.employee.count(),
      prisma.employee.count({ where: { status: "ACTIVE" } }),
      prisma.employee.count({ where: { status: "PROBATION" } }),
      prisma.leaveRequest.count({ where: { status: "PENDING" } }),
      prisma.attendanceRegularization.count({ where: { status: "PENDING" } }),
      prisma.payrollRecord.findMany({ orderBy: { month: "desc" }, take: 50 }),
      prisma.employeeAppraisalRecord.findMany({ select: { status: true } }),
    ]);

    const appraisalByStatus = appraisalRecords.reduce<Record<string, number>>((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    res.json({
      success: true,
      data: {
        employees: {
          total: totalEmployees,
          active: activeEmployees,
          probation: probationEmployees,
        },
        pendingApprovals: {
          leaves: pendingLeaves,
          regularizations: pendingRegularizations,
        },
        payrollSummary: {
          recordsCount: latestPayroll.length,
          totalNetPay: latestPayroll.reduce((s, p) => s + p.netSalary, 0),
        },
        appraisals: appraisalByStatus,
      },
    });
  })
);

// Employee Roster Report
reportsRouter.get(
  "/employees",
  asyncHandler(async (req: Request, res: Response) => {
    const { departmentId, branchId, status } = req.query as Record<string, string | undefined>;
    const rows = await prisma.employee.findMany({
      where: {
        ...(departmentId ? { departmentId } : {}),
        ...(branchId ? { branchId } : {}),
        ...(status ? { status: status as EmploymentStatus } : {}),
      },
      include: {
        department: { select: { name: true } },
        designation: { select: { title: true } },
        branch: { select: { name: true } },
      },
      orderBy: { employeeCode: "asc" },
    });
    res.json({ success: true, data: rows });
  })
);

// Monthly Attendance Report
reportsRouter.get(
  "/attendance",
  asyncHandler(async (req: Request, res: Response) => {
    const month = typeof req.query.month === "string" ? req.query.month : "2026-11";
    const records = await prisma.attendanceRecord.findMany({
      where: { date: { startsWith: month } },
    });

    const summaryByEmployee: Record<
      string,
      { employeeId: string; present: number; late: number; halfDay: number; absent: number; leave: number }
    > = {};

    for (const r of records) {
      if (!summaryByEmployee[r.employeeId]) {
        summaryByEmployee[r.employeeId] = {
          employeeId: r.employeeId,
          present: 0,
          late: 0,
          halfDay: 0,
          absent: 0,
          leave: 0,
        };
      }
      const s = summaryByEmployee[r.employeeId];
      if (r.status === "PRESENT") s.present += 1;
      else if (r.status === "LATE") s.late += 1;
      else if (r.status === "HALF_DAY") s.halfDay += 1;
      else if (r.status === "ABSENT") s.absent += 1;
      else if (r.status === "LEAVE") s.leave += 1;
    }

    res.json({ success: true, data: Object.values(summaryByEmployee) });
  })
);

// Monthly Payroll Report
reportsRouter.get(
  "/payroll",
  asyncHandler(async (req: Request, res: Response) => {
    const month = typeof req.query.month === "string" ? req.query.month : undefined;
    const records = await prisma.payrollRecord.findMany({
      where: month ? { month } : undefined,
      orderBy: { month: "desc" },
    });

    const totals = records.reduce(
      (acc, r) => {
        acc.gross += r.grossSalary;
        acc.deductions += r.totalDeductions;
        acc.net += r.netSalary;
        acc.pf += r.pfDeduction;
        acc.esic += r.esicDeduction;
        acc.pt += r.ptDeduction;
        acc.tds += r.tdsDeduction;
        return acc;
      },
      { gross: 0, deductions: 0, net: 0, pf: 0, esic: 0, pt: 0, tds: 0 }
    );

    res.json({ success: true, data: { totals, records } });
  })
);

// Appraisal Pipeline Report
reportsRouter.get(
  "/appraisals",
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const records = await prisma.employeeAppraisalRecord.findMany({
      where: cycleId ? { cycleId } : undefined,
    });
    res.json({ success: true, data: records });
  })
);

