import { AttendanceStatus } from "@prisma/client";
import { prisma } from "../../config/prisma";

export interface EvaluatedAttendance {
  status: AttendanceStatus;
  lateMinutes: number;
  isLateOccurrence: boolean;
  lateOccurrenceNumber: number | null;
  ruleNote: string;
}

/**
 * Returns true if the given YYYY-MM-DD date is a scheduled weekly off:
 * - Every Sunday
 * - Last Saturday of the calendar month
 */
export function isScheduledWeeklyOff(dateStr: string): boolean {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(y, m - 1, d);
  const day = dt.getDay(); // 0 = Sun, 6 = Sat
  if (day === 0) return true;
  if (day === 6) {
    const daysInMonth = new Date(y, m, 0).getDate();
    return d + 7 > daysInMonth;
  }
  return false;
}

/**
 * Parses "HH:mm" or "HH:mm:ss" into total seconds since midnight.
 */
function toSeconds(timeStr: string): number {
  const parts = timeStr.trim().split(":").map(Number);
  const hh = parts[0] || 0;
  const mm = parts[1] || 0;
  const ss = parts[2] || 0;
  return hh * 3600 + mm * 60 + ss;
}

const TEN_AM_SEC = 10 * 3600; // 10:00:00
const GRACE_END_SEC = 10 * 3600 + 5 * 60 + 59; // 10:05:59
const LATE_CUTOFF_SEC = 11 * 3600 + 59; // 11:00:59 (10:06 AM to 11:00 AM inclusive)

/**
 * Evaluates Gryphon Academy attendance rules for a single employee-day check-in.
 *
 * Critical Business Logic:
 * - Weekly Offs (Sunday, 4th Saturday) & Holidays: no late or absence deductions.
 * - <= 10:05:59 AM: Present – On Time (grace period, never affected by prior lates).
 * - 10:06:00 AM – 11:00:59 AM: Late + Monthly Late Rules:
 *     1st Late -> PRESENT (Warning)
 *     2nd Late -> PRESENT (Warning)
 *     3rd Late -> ABSENT (Full-Day Absent + Late)
 *     4th+ Late -> HALF_DAY (Half-Day Absent + Late)
 * - >= 11:01:00 AM: Direct First-Half Absent (HALF_DAY), NO Late mark, NO late-count increment.
 */
export async function evaluateGryphonAttendance(params: {
  employeeId: string;
  date: string; // YYYY-MM-DD
  firstIn: string; // HH:mm or HH:mm:ss
  priorLateCountOverride?: number;
}): Promise<EvaluatedAttendance> {
  const { employeeId, date, firstIn, priorLateCountOverride } = params;

  if (isScheduledWeeklyOff(date)) {
    return {
      status: "WEEK_OFF",
      lateMinutes: 0,
      isLateOccurrence: false,
      lateOccurrenceNumber: null,
      ruleNote: "Scheduled Weekly Off",
    };
  }

  const holiday = await prisma.holiday.findFirst({
    where: { date },
    select: { id: true, name: true },
  });
  if (holiday) {
    return {
      status: "HOLIDAY",
      lateMinutes: 0,
      isLateOccurrence: false,
      lateOccurrenceNumber: null,
      ruleNote: `Holiday: ${holiday.name}`,
    };
  }

  const inSec = toSeconds(firstIn);

  // 1. Grace Period (<= 10:05:59 AM)
  if (inSec <= GRACE_END_SEC) {
    return {
      status: "PRESENT",
      lateMinutes: 0,
      isLateOccurrence: false,
      lateOccurrenceNumber: null,
      ruleNote: "Present – On Time",
    };
  }

  // 2. Direct First-Half Absence (> 11:00 AM, i.e. >= 11:01:00 AM)
  if (inSec > LATE_CUTOFF_SEC) {
    return {
      status: "HALF_DAY",
      lateMinutes: 0,
      isLateOccurrence: false,
      lateOccurrenceNumber: null,
      ruleNote: "First-Half Absent – No Late",
    };
  }

  // 3. Qualifying Late Arrival (10:06 AM – 11:00 AM inclusive)
  const lateMinutes = Math.max(1, Math.floor((inSec - TEN_AM_SEC) / 60));

  let priorLateCount = priorLateCountOverride;
  if (priorLateCount === undefined) {
    const monthPrefix = date.slice(0, 7); // YYYY-MM
    priorLateCount = await prisma.attendanceRecord.count({
      where: {
        employeeId,
        date: {
          startsWith: monthPrefix,
          lt: date,
        },
        lateMinutes: { gt: 0 },
      },
    });
  }

  const occurrence = priorLateCount + 1;
  let status: AttendanceStatus = "PRESENT";
  let ruleNote = `${occurrence}th Late`;

  if (occurrence === 1) {
    status = "PRESENT";
    ruleNote = "1st Late + Warning";
  } else if (occurrence === 2) {
    status = "PRESENT";
    ruleNote = "2nd Late + Warning";
  } else if (occurrence === 3) {
    status = "ABSENT";
    ruleNote = "3rd Late + Full-Day Absent";
  } else {
    status = "HALF_DAY";
    ruleNote = `${occurrence}th Late + Half-Day Absent`;
  }

  return {
    status,
    lateMinutes,
    isLateOccurrence: true,
    lateOccurrenceNumber: occurrence,
    ruleNote,
  };
}
