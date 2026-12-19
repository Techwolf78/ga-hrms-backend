import { Request } from "express";
import { env } from "../config/env";
import { prisma } from "../config/prisma";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const OUTLOOK_SCOPES = "offline_access User.Read Mail.Send";

export function isOutlookConfigured(): boolean {
  return Boolean(env.AZURE_CLIENT_ID.trim() && env.AZURE_CLIENT_SECRET.trim());
}

function getTenantAuthority(): string {
  const tenant = env.AZURE_TENANT_ID.trim() || "common";
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
}

export function getOutlookRedirectUri(req: Request): string {
  if (env.AZURE_REDIRECT_URI.trim()) {
    return env.AZURE_REDIRECT_URI.trim();
  }
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol || "http";
  const host = req.get("x-forwarded-host")?.split(",")[0]?.trim() || req.get("host") || `localhost:${env.PORT}`;
  return `${proto}://${host}/api/integrations/outlook/callback`;
}

export function buildOutlookAuthUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: env.AZURE_CLIENT_ID.trim(),
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: OUTLOOK_SCOPES,
    state,
    prompt: "select_account",
  });
  return `${getTenantAuthority()}/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function requestMicrosoftToken(bodyParams: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${getTenantAuthority()}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      client_id: env.AZURE_CLIENT_ID.trim(),
      client_secret: env.AZURE_CLIENT_SECRET.trim(),
      ...bodyParams,
    }),
  });

  const data = (await res.json()) as TokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Microsoft OAuth failed (${res.status})`);
  }
  return data;
}

export async function exchangeOutlookCodeForTokens(code: string, redirectUri: string) {
  return requestMicrosoftToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    scope: OUTLOOK_SCOPES,
  });
}

export async function fetchOutlookProfile(accessToken: string): Promise<{
  email: string;
  displayName?: string;
}> {
  const res = await fetch(`${GRAPH_BASE}/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  });
  const data = (await res.json()) as {
    mail?: string;
    userPrincipalName?: string;
    displayName?: string;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data?.error?.message || `Failed to read Microsoft profile (${res.status})`);
  }
  const email = (data.mail || data.userPrincipalName || "").trim();
  if (!email) {
    throw new Error("Microsoft account did not return an email address");
  }
  return { email, displayName: data.displayName };
}

export async function getValidOutlookSender(): Promise<{
  email: string;
  displayName?: string | null;
  accessToken: string;
} | null> {
  const conn = await prisma.outlookConnection.findUnique({ where: { id: "default" } });
  if (!conn) return null;

  // Refresh 2 minutes before expiry
  const refreshThreshold = new Date(Date.now() + 2 * 60 * 1000);
  if (conn.expiresAt > refreshThreshold) {
    return {
      email: conn.email,
      displayName: conn.displayName,
      accessToken: conn.accessToken,
    };
  }

  if (!isOutlookConfigured() || !conn.refreshToken) {
    return null;
  }

  const refreshed = await requestMicrosoftToken({
    grant_type: "refresh_token",
    refresh_token: conn.refreshToken,
    scope: OUTLOOK_SCOPES,
  });

  const nextExpiresAt = new Date(Date.now() + (refreshed.expires_in || 3600) * 1000);
  const updated = await prisma.outlookConnection.update({
    where: { id: conn.id },
    data: {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || conn.refreshToken,
      expiresAt: nextExpiresAt,
      ...(refreshed.scope ? { scope: refreshed.scope } : {}),
    },
  });

  return {
    email: updated.email,
    displayName: updated.displayName,
    accessToken: updated.accessToken,
  };
}

export async function sendMailViaOutlook(params: {
  to: string;
  subject: string;
  html: string;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
}): Promise<{ senderEmail: string } | null> {
  const sender = await getValidOutlookSender();
  if (!sender) return null;

  const res = await fetch(`${GRAPH_BASE}/me/sendMail`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sender.accessToken}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      message: {
        subject: params.subject,
        body: {
          contentType: "HTML",
          content: params.html,
        },
        toRecipients: [
          {
            emailAddress: {
              address: params.to.trim(),
            },
          },
        ],
        ...(params.attachments && params.attachments.length > 0
          ? {
              attachments: params.attachments.map((att) => ({
                "@odata.type": "#microsoft.graph.fileAttachment",
                name: att.filename,
                contentType: att.contentType || "application/pdf",
                contentBytes: att.content.toString("base64"),
              })),
            }
          : {}),
      },
      saveToSentItems: true,
    }),
  });

  if (!res.ok) {
    let errText = `Microsoft Graph sendMail failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) errText = errBody.error.message;
    } catch {
      // ignore json parse failure
    }
    throw new Error(errText);
  }

  return { senderEmail: sender.email };
}

