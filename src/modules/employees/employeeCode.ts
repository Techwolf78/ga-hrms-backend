import { Prisma, PrismaClient } from "@prisma/client";

type CodeDbClient = PrismaClient | Prisma.TransactionClient;

export function isCandidateCode(code?: string | null): boolean {
  return /^CAND\d+$/i.test((code || "").trim());
}

/**
 * Generates the next temporary pre-boarding candidate code: CAND001, CAND002, ...
 * Used at invite time so official GA employee codes are never wasted if an invite is rejected.
 */
export async function generateNextCandidateCode(db: CodeDbClient): Promise<string> {
  const existing = await db.employee.findMany({
    where: { employeeCode: { startsWith: "CAND", mode: "insensitive" } },
    select: { employeeCode: true },
  });
  let maxNum = 0;
  for (const row of existing) {
    const match = /^CAND(\d+)$/i.exec(row.employeeCode.trim());
    if (match) {
      const n = Number(match[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return `CAND${String(maxNum + 1).padStart(3, "0")}`;
}

/**
 * Generates the next permanent official employee code: GA001 .. GA143, GA144, ...
 * Assigned only when onboarding is verified/approved (or created as an already-verified employee).
 */
export async function generateNextOfficialCode(db: CodeDbClient): Promise<string> {
  const existing = await db.employee.findMany({
    where: { employeeCode: { startsWith: "GA", mode: "insensitive" } },
    select: { employeeCode: true },
  });
  let maxNum = 0;
  for (const row of existing) {
    const match = /^GA(\d+)$/i.exec(row.employeeCode.trim());
    if (match) {
      const n = Number(match[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return `GA${String(maxNum + 1).padStart(3, "0")}`;
}

