import { prisma } from "../../config/prisma";
import { isScheduledWeeklyOff } from "../attendance/attendance.rules";

export const GRYPHON_LEAVE_POLICY = {
  PROBATION_DAYS: 90,
  POST_PROBATION_CREDIT: {
    CL: 2,
    EL: 3,
    SL: 4,
  },
  ANNUAL_ENTITLEMENT: {
    CL: 8, // 1 day every 45 days
    EL: 12, // 1 day every month
    SL: 8, // 4 days on Jan 1, 4 days on Jul 1
  },
  EL_MAX_BALANCE: 12,
  EL_MAX_CARRY_FORWARD: 9,
  EL_MAX_INSTANCES_PER_YEAR: 2,
  SL_MEDICAL_CERT_THRESHOLD_DAYS: 2,
} as const;

/**
 * Checks whether an employee is still in their 90-day probation period.
 */
export function isEmployeeInProbation(joiningDate: string, asOfDate: string): boolean {
  const join = new Date(joiningDate);
  const asOf = new Date(asOfDate);
  if (Number.isNaN(join.getTime()) || Number.isNaN(asOf.getTime())) return false;
  const diffDays = Math.floor((asOf.getTime() - join.getTime()) / (1000 * 60 * 60 * 24));
  return diffDays < GRYPHON_LEAVE_POLICY.PROBATION_DAYS;
}

/**
 * Checks if a leave range triggers the Sandwich Leave Policy
 * (e.g. taking leave on the Monday immediately following a 4th Saturday).
 */
export function checkSandwichLeave(fromDate: string, toDate: string): {
  isSandwich: boolean;
  extraDays: number;
  note?: string;
} {
  const from = new Date(fromDate);
  const to = new Date(toDate);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return { isSandwich: false, extraDays: 0 };
  }

  // If leave starts on Monday (day === 1), check if the preceding Saturday (from - 2 days) was a 4th Saturday
  if (from.getDay() === 1) {
    const sat = new Date(from);
    sat.setDate(sat.getDate() - 2);
    const satStr = sat.toISOString().slice(0, 10);
    if (isScheduledWeeklyOff(satStr)) {
      return {
        isSandwich: true,
        extraDays: 2, // Last Saturday + Sunday
        note: "Sandwich Leave Policy applies: leave on Monday following Last Saturday Off includes weekend off days.",
      };
    }
  }

  return { isSandwich: false, extraDays: 0 };
}

/**
 * Calculates accrued CL, SL, and EL for an employee as of a given date:
 * - CL: 1 CL deposited after every 45 days (i.e. on day 46, 91, ...), max 8/year
 * - SL: 4 on Jan 1 + 4 on Jul 1 (if joined on/after Jul 1, only 4 for H2)
 * - EL: 1 EL on the 1st of every month, max 12/year
 */
export function calculateEmployeeLeaveAccrual(
  joiningDate: string,
  asOfDate: Date = new Date()
): { CL: number; SL: number; EL: number } {
  const join = new Date(joiningDate);
  if (Number.isNaN(join.getTime())) {
    return { CL: 0, SL: 0, EL: 0 };
  }

  const year = asOfDate.getFullYear();
  const month = asOfDate.getMonth() + 1; // 1..12

  // 1. CL: 1 CL after every 45 days (46th day = 1 CL)
  const diffDays = Math.floor((asOfDate.getTime() - join.getTime()) / (1000 * 60 * 60 * 24));
  const cl = diffDays >= 45 ? Math.min(GRYPHON_LEAVE_POLICY.ANNUAL_ENTITLEMENT.CL, Math.floor(diffDays / 45)) : 0;

  // 2. SL: 4 in Jan (H1) + 4 after Jul 1 (H2)
  const jul1 = new Date(year, 6, 1); // July 1 of current year
  let sl = 0;
  if (join < jul1) {
    sl = month >= 7 ? 8 : 4;
  } else if (join <= asOfDate && month >= 7) {
    sl = 4;
  }

  // 3. EL: 1 EL on the 1st of every month in the current year
  let el = 0;
  for (let m = 1; m <= month; m++) {
    const firstOfMonth = new Date(year, m - 1, 1);
    if (join <= firstOfMonth && firstOfMonth <= asOfDate) {
      el += 1;
    }
  }
  el = Math.min(GRYPHON_LEAVE_POLICY.ANNUAL_ENTITLEMENT.EL, el);

  return { CL: cl, SL: sl, EL: el };
}

/**
 * Syncs CL, SL, and EL LeaveBalance records for an employee based on accrual rules.
 */
export async function syncEmployeeLeaveBalances(employeeId: string, asOfDate: Date = new Date()) {
  const employee = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { id: true, joiningDate: true },
  });
  if (!employee?.joiningDate) return null;

  const accrued = calculateEmployeeLeaveAccrual(employee.joiningDate, asOfDate);
  const leaveTypes = await prisma.leaveType.findMany({
    where: { code: { in: ["CL", "SL", "EL"] } },
  });

  for (const lt of leaveTypes) {
    const code = lt.code.toUpperCase() as "CL" | "SL" | "EL";
    const allocated = accrued[code] ?? 0;

    const existing = await prisma.leaveBalance.findUnique({
      where: { employeeId_leaveTypeId: { employeeId, leaveTypeId: lt.id } },
    });

    if (existing) {
      const available = Math.max(
        0,
        (existing.accumulated ?? 0) + allocated - existing.used - existing.pending
      );
      await prisma.leaveBalance.update({
        where: { id: existing.id },
        data: { allocated, available },
      });
    } else {
      await prisma.leaveBalance.create({
        data: {
          employeeId,
          leaveTypeId: lt.id,
          allocated,
          accumulated: 0,
          used: 0,
          pending: 0,
          available: allocated,
        },
      });
    }
  }

  return accrued;
}

/**
 * Syncs CL, SL, and EL balances for all active/probation/notice-period employees.
 */
export async function syncAllEmployeesLeaveBalances(asOfDate: Date = new Date()): Promise<number> {
  const employees = await prisma.employee.findMany({
    where: { status: { in: ["ACTIVE", "PROBATION", "NOTICE_PERIOD"] } },
    select: { id: true },
  });

  let syncedCount = 0;
  for (const emp of employees) {
    const result = await syncEmployeeLeaveBalances(emp.id, asOfDate);
    if (result) syncedCount++;
  }
  return syncedCount;
}

/**
 * On Jan 1st, automatically carries forward up to 9 unused EL into `accumulated`
 * and lapses unused CL/SL by resetting `used` and `pending` for the new year.
 */
export async function processYearEndCarryForwardIfJanFirst(asOfDate: Date = new Date()): Promise<boolean> {
  if (asOfDate.getMonth() !== 0 || asOfDate.getDate() !== 1) {
    return false;
  }

  const leaveTypes = await prisma.leaveType.findMany({
    where: { code: { in: ["CL", "SL", "EL"] } },
  });
  const elType = leaveTypes.find((lt) => lt.code === "EL");
  const clSlIds = leaveTypes.filter((lt) => lt.code === "CL" || lt.code === "SL").map((lt) => lt.id);

  if (elType) {
    const elBalances = await prisma.leaveBalance.findMany({
      where: { leaveTypeId: elType.id },
    });
    for (const bal of elBalances) {
      const carried = Math.min(bal.available, GRYPHON_LEAVE_POLICY.EL_MAX_CARRY_FORWARD);
      await prisma.leaveBalance.update({
        where: { id: bal.id },
        data: {
          accumulated: carried,
          allocated: 0,
          used: 0,
          pending: 0,
          available: carried,
        },
      });
    }
  }

  if (clSlIds.length > 0) {
    await prisma.leaveBalance.updateMany({
      where: { leaveTypeId: { in: clSlIds } },
      data: { used: 0, pending: 0 },
    });
  }

  return true;
}

/**
 * Validates a leave application against Gryphon Academy Leave Rules.
 */
export async function validateGryphonLeaveApplication(params: {
  employeeId: string;
  leaveTypeId: string;
  fromDate: string;
  toDate: string;
  daysCount: number;
  reason?: string;
  attachmentUrl?: string;
}): Promise<{ valid: boolean; error?: string; warnings: string[] }> {
  const { employeeId, leaveTypeId, fromDate, toDate, daysCount, attachmentUrl } = params;
  const warnings: string[] = [];

  const [employee, leaveType] = await Promise.all([
    prisma.employee.findUnique({ where: { id: employeeId } }),
    prisma.leaveType.findUnique({ where: { id: leaveTypeId } }),
  ]);

  if (!employee) {
    return { valid: false, error: "Employee not found", warnings };
  }
  if (!leaveType) {
    return { valid: false, error: "Leave type not found", warnings };
  }

  const code = leaveType.code.toUpperCase();
  const isPaidCompanyLeave = code === "CL" || code === "EL" || code === "SL";

  // 1. Probation check (90 days)
  if (isPaidCompanyLeave && employee.joiningDate && isEmployeeInProbation(employee.joiningDate, fromDate)) {
    return {
      valid: false,
      error: "Employees in 90-day probation are not eligible for CL/EL/SL. You may apply for LWP.",
      warnings,
    };
  }

  // 2. Earned Leave (EL) rules: max 2 instances per calendar year, max 12 days
  if (code === "EL") {
    if (daysCount > GRYPHON_LEAVE_POLICY.EL_MAX_BALANCE) {
      return {
        valid: false,
        error: `Earned Leave cannot exceed ${GRYPHON_LEAVE_POLICY.EL_MAX_BALANCE} days in one instance.`,
        warnings,
      };
    }

    const yearPrefix = fromDate.slice(0, 4);
    const elInstancesThisYear = await prisma.leaveRequest.count({
      where: {
        employeeId,
        leaveTypeId,
        status: { in: ["APPROVED", "PENDING"] },
        fromDate: { startsWith: yearPrefix },
      },
    });

    if (elInstancesThisYear >= GRYPHON_LEAVE_POLICY.EL_MAX_INSTANCES_PER_YEAR) {
      return {
        valid: false,
        error: `Earned Leave can only be availed in ${GRYPHON_LEAVE_POLICY.EL_MAX_INSTANCES_PER_YEAR} instances per calendar year.`,
        warnings,
      };
    }
  }

  // 3. Sick Leave (SL) rule: medical certificate mandatory if > 2 consecutive days
  if (code === "SL" && daysCount > GRYPHON_LEAVE_POLICY.SL_MEDICAL_CERT_THRESHOLD_DAYS && !attachmentUrl) {
    warnings.push("Medical certificate is mandatory for Sick Leave exceeding 2 consecutive days.");
  }

  // 4. Sandwich Leave check
  const sandwich = checkSandwichLeave(fromDate, toDate);
  if (sandwich.isSandwich && sandwich.note) {
    warnings.push(sandwich.note);
  }

  return { valid: true, warnings };
}

