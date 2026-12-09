import nodemailer, { Transporter } from "nodemailer";
import { env } from "../config/env";
import { sendMailViaOutlook } from "./outlookClient";

export interface EmailDeliveryResult {
  sent: boolean;
  mode: "outlook" | "smtp" | "ethereal" | "skipped" | "error";
  recipient: string;
  sender?: string;
  messageId?: string;
  previewUrl?: string;
  reason?: string;
}

export interface OnboardingInviteEmailInput {
  to: string;
  candidateName: string;
  employeeCode: string;
  workEmail: string;
  tempPassword: string;
  portalUrl: string;
  designation?: string;
  department?: string;
  joiningDate?: string;
  isPreboardingInvite: boolean;
}

let cachedEtherealTransporter: Transporter | null = null;
let cachedEtherealUser: string | null = null;

async function getTransporter(): Promise<{
  transporter: Transporter;
  mode: "smtp" | "ethereal";
  from: string;
} | null> {
  if (env.SMTP_USER && env.SMTP_PASS) {
    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
    return {
      transporter,
      mode: "smtp",
      from: env.EMAIL_FROM || `GA-HRMS <${env.SMTP_USER}>`,
    };
  }

  // In local dev (or when EMAIL_DEV_PREVIEW=true), fall back to Nodemailer's Ethereal test inbox
  if (env.NODE_ENV !== "production" || env.EMAIL_DEV_PREVIEW === "true") {
    if (!cachedEtherealTransporter) {
      const testAccount = await nodemailer.createTestAccount();
      cachedEtherealUser = testAccount.user;
      cachedEtherealTransporter = nodemailer.createTransport({
        host: testAccount.smtp.host,
        port: testAccount.smtp.port,
        secure: testAccount.smtp.secure,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
      });
    }
    return {
      transporter: cachedEtherealTransporter,
      mode: "ethereal",
      from: `GA-HRMS Dev <${cachedEtherealUser}>`,
    };
  }

  return null;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function sendOnboardingInviteEmail(
  input: OnboardingInviteEmailInput
): Promise<EmailDeliveryResult> {
  const recipient = input.to.trim();
  if (!recipient) {
    return { sent: false, mode: "skipped", recipient, reason: "No recipient email provided" };
  }

  try {
    const actionLabel = input.isPreboardingInvite
      ? "Complete Your Onboarding"
      : "Sign In to Employee Portal";
    const idLabel = input.isPreboardingInvite ? "Candidate ID" : "Employee ID";
    const subject = input.isPreboardingInvite
      ? `Welcome to GA-HRMS — Complete Your Onboarding (${input.employeeCode})`
      : `Welcome to GA-HRMS — Your Employee Portal Credentials (${input.employeeCode})`;

    const text = [
      `Hello ${input.candidateName},`,
      "",
      input.isPreboardingInvite
        ? "Your onboarding portal account has been created on GA-HRMS. Please log in to review your offer details, fill out your profile, and upload your verification documents."
        : "Your employee portal account has been activated on GA-HRMS.",
      "",
      `${idLabel}: ${input.employeeCode}`,
      ...(input.designation ? [`Designation: ${input.designation}`] : []),
      ...(input.department ? [`Department: ${input.department}`] : []),
      ...(input.joiningDate ? [`Joining Date: ${input.joiningDate}`] : []),
      `Portal URL: ${input.portalUrl}`,
      `Login Email: ${input.workEmail}`,
      `Temporary Password: ${input.tempPassword}`,
      "",
      "Please change your password after your first sign-in.",
      "",
      "Regards,",
      "HR Operations • Gryphon Academy",
    ].join("\n");

    const html = `
      <div style="font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f7f8fa;color:#111312;">
        <div style="background:#ffffff;border:1px solid #e6e8ec;border-radius:16px;padding:28px;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#1f8476;margin-bottom:8px;">
            GA-HRMS • Onboarding Portal
          </div>
          <h2 style="margin:0 0 12px;font-size:20px;color:#111312;">
            Hello ${escapeHtml(input.candidateName)},
          </h2>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#4b5d6b;">
            ${
              input.isPreboardingInvite
                ? "Your pre-boarding account is ready. Please sign in to complete your onboarding profile and upload your KYC documents."
                : "Your official employee portal account has been created and activated."
            }
          </p>
          <div style="background:#f7f9fb;border:1px solid #dde3ea;border-radius:12px;padding:16px;margin-bottom:20px;font-size:13px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr><td style="padding:4px 0;color:#697586;">${idLabel}</td><td style="padding:4px 0;font-weight:700;text-align:right;font-family:monospace;">${escapeHtml(input.employeeCode)}</td></tr>
              ${input.designation ? `<tr><td style="padding:4px 0;color:#697586;">Designation</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.designation)}</td></tr>` : ""}
              ${input.department ? `<tr><td style="padding:4px 0;color:#697586;">Department</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.department)}</td></tr>` : ""}
              ${input.joiningDate ? `<tr><td style="padding:4px 0;color:#697586;">Joining Date</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.joiningDate)}</td></tr>` : ""}
              <tr><td style="padding:4px 0;color:#697586;">Login Email</td><td style="padding:4px 0;font-weight:600;text-align:right;font-family:monospace;">${escapeHtml(input.workEmail)}</td></tr>
              <tr><td style="padding:4px 0;color:#697586;">Temporary Password</td><td style="padding:4px 0;font-weight:700;text-align:right;font-family:monospace;">${escapeHtml(input.tempPassword)}</td></tr>
            </table>
          </div>
          <a href="${escapeHtml(input.portalUrl)}" style="display:inline-block;background:#111312;color:#a3e635;text-decoration:none;font-weight:700;font-size:13px;padding:12px 20px;border-radius:9999px;">
            ${actionLabel} →
          </a>
          <p style="margin:18px 0 0;font-size:12px;color:#697586;">
            For security, please update your password after logging in.
          </p>
        </div>
      </div>
    `;

    // 1. Prefer connected Outlook (Microsoft Graph Mail.Send) if linked
    try {
      const outlookResult = await sendMailViaOutlook({
        to: recipient,
        subject,
        html,
      });
      if (outlookResult) {
        return {
          sent: true,
          mode: "outlook",
          recipient,
          sender: outlookResult.senderEmail,
        };
      }
    } catch (outlookErr: any) {
      console.warn("[Email] Connected Outlook send failed, falling back:", outlookErr?.message || outlookErr);
      if (!env.SMTP_USER && env.NODE_ENV === "production" && env.EMAIL_DEV_PREVIEW !== "true") {
        return {
          sent: false,
          mode: "error",
          recipient,
          reason: outlookErr?.message || "Outlook send failed",
        };
      }
    }

    // 2. Fall back to SMTP or local Ethereal preview
    const transportInfo = await getTransporter();
    if (!transportInfo) {
      return {
        sent: false,
        mode: "skipped",
        recipient,
        reason: "No Outlook connection or SMTP credentials configured",
      };
    }

    const { transporter, mode, from } = transportInfo;

    const info = await transporter.sendMail({
      from,
      to: recipient,
      subject,
      text,
      html,
    });

    const previewUrl = mode === "ethereal" ? nodemailer.getTestMessageUrl(info) || undefined : undefined;
    if (previewUrl) {
      console.log(`[Email Dev Preview] Invite sent to ${recipient}: ${previewUrl}`);
    }

    return {
      sent: true,
      mode,
      recipient,
      messageId: info.messageId,
      previewUrl,
    };
  } catch (err: any) {
    console.warn(`[Email] Failed to send invite to ${recipient}:`, err?.message || err);
    return {
      sent: false,
      mode: "error",
      recipient,
      reason: err?.message || "Email send failed",
    };
  }
}
