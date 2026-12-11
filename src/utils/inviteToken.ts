import crypto from "node:crypto";
import { Request } from "express";
import { env } from "../config/env";
import { prisma } from "../config/prisma";

export const DEFAULT_INVITE_TTL_HOURS = 72;

export type InvitePurpose = "ONBOARDING_INVITE" | "PORTAL_ACTIVATION" | "PASSWORD_SETUP";

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken.trim()).digest("hex");
}

export function maskEmailAddress(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 1) return trimmed;
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"*".repeat(Math.max(3, local.length - visible.length))}@${domain}`;
}

export function resolvePortalBaseOrigin(req?: Request): string {
  const raw =
    env.APP_URL ||
    req?.get("origin") ||
    env.CORS_ORIGIN.split(",")[0]?.trim() ||
    "http://localhost:5173";
  return raw.replace(/\/+$/, "");
}

export function buildInvitePortalUrl(baseOrigin: string, rawToken: string): string {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  return `${cleanOrigin}/onboarding/invite?token=${encodeURIComponent(rawToken)}`;
}

/**
 * Generates a single-use cryptographic invite token, revokes prior unused invites
 * for the employee, and stores only the SHA-256 token hash in the database.
 */
export async function createOnboardingInvite(params: {
  userId: string;
  employeeId: string;
  createdBy?: string;
  purpose?: InvitePurpose;
  ttlHours?: number;
}): Promise<{ id: string; rawToken: string; expiresAt: Date }> {
  const now = new Date();
  const ttlHours = params.ttlHours ?? DEFAULT_INVITE_TTL_HOURS;
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);

  const created = await prisma.$transaction(async (tx) => {
    await tx.onboardingInvite.updateMany({
      where: {
        employeeId: params.employeeId,
        usedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });

    return tx.onboardingInvite.create({
      data: {
        userId: params.userId,
        employeeId: params.employeeId,
        tokenHash,
        purpose: params.purpose ?? "ONBOARDING_INVITE",
        expiresAt,
        createdBy: params.createdBy ?? null,
      },
      select: { id: true, expiresAt: true },
    });
  });

  return {
    id: created.id,
    rawToken,
    expiresAt: created.expiresAt,
  };
}

