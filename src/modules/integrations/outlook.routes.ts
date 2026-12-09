import { Router, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission } from "../../middleware/auth";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import {
  buildOutlookAuthUrl,
  exchangeOutlookCodeForTokens,
  fetchOutlookProfile,
  getOutlookRedirectUri,
  isOutlookConfigured,
  sendMailViaOutlook,
} from "../../utils/outlookClient";

export const outlookRouter = Router();

interface OAuthStatePayload {
  userId: string;
  returnOrigin: string;
  purpose: "outlook_oauth";
}

function renderPopupResultHtml(params: {
  ok: boolean;
  email?: string;
  displayName?: string;
  message?: string;
  fallbackUrl: string;
}): string {
  const payload = JSON.stringify({
    type: params.ok ? "OUTLOOK_CONNECTED" : "OUTLOOK_ERROR",
    email: params.email || "",
    displayName: params.displayName || "",
    message: params.message || "",
  });

  const safeTitle = params.ok ? "Outlook Connected" : "Outlook Connection Failed";
  const safeBody = params.ok
    ? `Connected mailbox: <strong>${(params.email || "").replace(/</g, "&lt;")}</strong>. You can close this window.`
    : `${(params.message || "Authentication failed.").replace(/</g, "&lt;")}`;

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${safeTitle}</title></head>
<body style="font-family:Inter,system-ui,sans-serif;background:#0d0f0e;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <div style="background:#161a1d;border:1px solid #2a3138;border-radius:16px;padding:28px;max-width:420px;text-align:center;">
    <h2 style="margin:0 0 10px;font-size:18px;">${safeTitle}</h2>
    <p style="margin:0 0 18px;font-size:13px;color:#94a3b8;line-height:1.5;">${safeBody}</p>
    <a href="${params.fallbackUrl.replace(/"/g, "&quot;")}" style="display:inline-block;padding:8px 16px;border-radius:9999px;background:#a3e635;color:#111312;font-weight:700;font-size:12px;text-decoration:none;">Return to GA-HRMS</a>
  </div>
  <script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${payload}, "*");
        setTimeout(function() { window.close(); }, 600);
      }
    } catch (e) {}
  </script>
</body>
</html>`;
}

outlookRouter.get(
  "/status",
  authenticate,
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const conn = await prisma.outlookConnection.findUnique({
      where: { id: "default" },
      select: {
        email: true,
        displayName: true,
        connectedAt: true,
        updatedAt: true,
        expiresAt: true,
      },
    });

    res.json({
      success: true,
      data: {
        configured: isOutlookConfigured(),
        connected: Boolean(conn),
        email: conn?.email ?? null,
        displayName: conn?.displayName ?? null,
        connectedAt: conn?.connectedAt ?? null,
        updatedAt: conn?.updatedAt ?? null,
        redirectUri: getOutlookRedirectUri(req),
      },
    });
  })
);

outlookRouter.get(
  "/auth-url",
  authenticate,
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    if (!isOutlookConfigured()) {
      throw new ApiError(
        400,
        "Outlook OAuth is not configured on the server yet. Set AZURE_CLIENT_ID and AZURE_CLIENT_SECRET first."
      );
    }

    const redirectUri = getOutlookRedirectUri(req);
    const returnOrigin =
      env.APP_URL ||
      req.get("origin") ||
      env.CORS_ORIGIN.split(",")[0]?.trim() ||
      "http://localhost:5173";

    const state = jwt.sign(
      {
        userId: req.user!.userId,
        returnOrigin,
        purpose: "outlook_oauth",
      } satisfies OAuthStatePayload,
      env.JWT_SECRET,
      { expiresIn: "10m" }
    );

    const url = buildOutlookAuthUrl(state, redirectUri);
    res.json({ success: true, data: { url, redirectUri } });
  })
);

outlookRouter.get(
  "/callback",
  asyncHandler(async (req: Request, res: Response) => {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const errorDesc =
      typeof req.query.error_description === "string"
        ? req.query.error_description
        : typeof req.query.error === "string"
          ? req.query.error
          : "";

    const defaultFrontend =
      env.APP_URL || env.CORS_ORIGIN.split(",")[0]?.trim() || "http://localhost:5173";

    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'");

    if (!state) {
      res.status(400).send(
        renderPopupResultHtml({
          ok: false,
          message: errorDesc || "Missing OAuth state.",
          fallbackUrl: `${defaultFrontend}/admin/settings`,
        })
      );
      return;
    }

    let decoded: OAuthStatePayload;
    try {
      decoded = jwt.verify(state, env.JWT_SECRET) as OAuthStatePayload;
      if (decoded.purpose !== "outlook_oauth") throw new Error("Invalid OAuth state");
    } catch {
      res.status(400).send(
        renderPopupResultHtml({
          ok: false,
          message: "OAuth session expired. Please click Connect Outlook again.",
          fallbackUrl: `${defaultFrontend}/admin/settings`,
        })
      );
      return;
    }

    const fallbackUrl = `${decoded.returnOrigin.replace(/\/+$/, "")}/admin/settings`;

    if (errorDesc || !code) {
      res.status(400).send(
        renderPopupResultHtml({
          ok: false,
          message: errorDesc || "Authorization code was not returned by Microsoft.",
          fallbackUrl,
        })
      );
      return;
    }

    try {
      const redirectUri = getOutlookRedirectUri(req);
      const tokenData = await exchangeOutlookCodeForTokens(code, redirectUri);
      if (!tokenData.refresh_token) {
        throw new Error(
          "Microsoft did not return a refresh token. Ensure 'offline_access' permission is granted."
        );
      }

      const profile = await fetchOutlookProfile(tokenData.access_token);
      const expiresAt = new Date(Date.now() + (tokenData.expires_in || 3600) * 1000);

      await prisma.outlookConnection.upsert({
        where: { id: "default" },
        update: {
          userId: decoded.userId,
          email: profile.email,
          displayName: profile.displayName ?? null,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt,
          scope: tokenData.scope ?? null,
        },
        create: {
          id: "default",
          userId: decoded.userId,
          email: profile.email,
          displayName: profile.displayName ?? null,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt,
          scope: tokenData.scope ?? null,
        },
      });

      await prisma.auditLog.create({
        data: {
          userId: decoded.userId,
          userName: profile.displayName || profile.email,
          userRole: "SUPER_ADMIN",
          action: "Outlook Mailbox Connected",
          module: "Integrations",
          recordId: "default",
          details: `Connected Outlook sender mailbox: ${profile.email}`,
          ipAddress: req.ip || "unknown",
          status: "SUCCESS",
        },
      }).catch(() => {});

      res.status(200).send(
        renderPopupResultHtml({
          ok: true,
          email: profile.email,
          displayName: profile.displayName,
          fallbackUrl,
        })
      );
    } catch (err: any) {
      res.status(500).send(
        renderPopupResultHtml({
          ok: false,
          message: err?.message || "Failed to connect Outlook mailbox.",
          fallbackUrl,
        })
      );
    }
  })
);

outlookRouter.post(
  "/disconnect",
  authenticate,
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const existing = await prisma.outlookConnection.findUnique({ where: { id: "default" } });
    if (existing) {
      await prisma.outlookConnection.delete({ where: { id: "default" } });
      await recordAuditLog({
        req,
        action: "Outlook Mailbox Disconnected",
        module: "Integrations",
        recordId: "default",
        details: `Disconnected Outlook sender mailbox (${existing.email})`,
      });
    }
    res.json({ success: true, data: { disconnected: true } });
  })
);

outlookRouter.post(
  "/test",
  authenticate,
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const conn = await prisma.outlookConnection.findUnique({ where: { id: "default" } });
    if (!conn) {
      throw new ApiError(400, "No Outlook mailbox is connected yet.");
    }
    const targetTo =
      typeof req.body?.to === "string" && req.body.to.trim() ? req.body.to.trim() : conn.email;

    const sent = await sendMailViaOutlook({
      to: targetTo,
      subject: "GA-HRMS Outlook Integration Test",
      html: `<div style="font-family:Inter,sans-serif;padding:20px;"><h3>Outlook Connected Successfully</h3><p>Emails from GA-HRMS will now be sent directly from <strong>${conn.email}</strong>.</p></div>`,
    });

    if (!sent) {
      throw new ApiError(400, "Outlook session expired or unavailable. Please reconnect Outlook.");
    }

    res.json({
      success: true,
      data: {
        sent: true,
        senderEmail: sent.senderEmail,
        recipient: targetTo,
      },
    });
  })
);
