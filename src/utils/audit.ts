import { Request } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../config/prisma";

interface AuditLogInput {
  req?: Request;
  userId?: string;
  userName?: string;
  userRole?: UserRole;
  action: string;
  module: string;
  recordId?: string;
  details: string;
  status?: "SUCCESS" | "FAILURE";
}

export async function recordAuditLog(input: AuditLogInput): Promise<void> {
  try {
    const userId = input.userId ?? input.req?.user?.userId;
    const userRole = input.userRole ?? input.req?.user?.role ?? "EMPLOYEE";
    const userName = input.userName ?? input.req?.user?.email ?? "System";
    const ipAddress =
      (input.req?.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ||
      input.req?.ip ||
      "unknown";

    await prisma.auditLog.create({
      data: {
        userId,
        userName,
        userRole,
        action: input.action,
        module: input.module,
        recordId: input.recordId,
        details: input.details,
        ipAddress,
        status: input.status ?? "SUCCESS",
      },
    });
  } catch {
    // Non-blocking audit logging
  }
}

