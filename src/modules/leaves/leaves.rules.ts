import { prisma } from "../../config/prisma";
import { isScheduledWeeklyOff } from "../attendance/attendance.rules";

export const GRYPHON_LEAVE_POLICY = {
  PROBATION_DAYS: 90,
  POST_PROBATION_CREDIT: {
    CL: 2,
    EL: 3,
    SL: 3.5,
  },
  ANNUAL_ENTITLEMENT: {
    CL: 8, // 1 day every 45 days
    EL: 12, // 1 day every month
    SL: 8, // 4 days on Jan 1, 4 days on Jul 1
  },
  EL_MAX_BALANCE: 12,
  EL_MAX_CARRY_FORWARD: 10,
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
        extraDays: 2, // 4th Saturday + Sunday
        note: "Sandwich Leave Policy applies: leave on Monday following 4th Saturday includes weekend off days.",
      };
    }
  }

  return { isSandwich: false, extraDays: 0 };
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

