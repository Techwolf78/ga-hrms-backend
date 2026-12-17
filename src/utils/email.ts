import nodemailer, { Transporter } from "nodemailer";
import { env } from "../config/env";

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
  tempPassword?: string;
  portalUrl: string;
  designation?: string;
  department?: string;
  joiningDate?: string;
  isPreboardingInvite: boolean;
  inviteExpiresHours?: number;
  purpose?: "ONBOARDING_INVITE" | "PORTAL_ACTIVATION" | "PASSWORD_SETUP";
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

function wrapEmailShell(params: {
  eyebrow: string;
  heading: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  return `
    <div style="font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f7f8fa;color:#111312;">
      <div style="background:#ffffff;border:1px solid #e6e8ec;border-radius:16px;padding:28px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#1f8476;margin-bottom:8px;">
          ${escapeHtml(params.eyebrow)}
        </div>
        <h2 style="margin:0 0 12px;font-size:20px;color:#111312;">
          ${escapeHtml(params.heading)}
        </h2>
        ${params.bodyHtml}
        ${
          params.ctaLabel && params.ctaUrl
            ? `<div style="margin-top:20px;"><a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#111312;color:#a3e635;text-decoration:none;font-weight:700;font-size:13px;padding:12px 20px;border-radius:9999px;">${escapeHtml(params.ctaLabel)} →</a></div>`
            : ""
        }
        ${
          params.footerNote
            ? `<p style="margin:18px 0 0;font-size:12px;color:#697586;">${escapeHtml(params.footerNote)}</p>`
            : ""
        }
      </div>
    </div>
  `;
}

export async function deliverEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
}): Promise<EmailDeliveryResult> {
  const recipient = params.to.trim();
  if (!recipient) {
    return { sent: false, mode: "skipped", recipient, reason: "No recipient email provided" };
  }

  try {
    // Use Resend HTTPS API when configured (avoids outbound SMTP port 587 blocks on Render free tier)
    if (env.SMTP_HOST === "smtp.resend.com" && env.SMTP_PASS.startsWith("re_")) {
      const from = env.EMAIL_FROM || "GA-HRMS <hrms@gryphonacademy.co.in>";
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.SMTP_PASS}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          from,
          to: [recipient],
          subject: params.subject,
          html: params.html,
          text: params.text,
          ...(params.attachments && params.attachments.length > 0
            ? {
                attachments: params.attachments.map((att) => ({
                  filename: att.filename,
                  content: att.content.toString("base64"),
                })),
              }
            : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) {
        return {
          sent: false,
          mode: "smtp",
          recipient,
          sender: from,
          reason: json.message || `Resend API error (${res.status})`,
        };
      }
      return {
        sent: true,
        mode: "smtp",
        recipient,
        sender: from,
        messageId: json.id,
      };
    }

    // Send via configured SMTP or local Ethereal dev preview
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
      subject: params.subject,
      text: params.text,
      html: params.html,
      ...(params.attachments && params.attachments.length > 0
        ? {
            attachments: params.attachments.map((att) => ({
              filename: att.filename,
              content: att.content,
              contentType: att.contentType || "application/pdf",
            })),
          }
        : {}),
    });

    const previewUrl = mode === "ethereal" ? nodemailer.getTestMessageUrl(info) || undefined : undefined;
    if (previewUrl) {
      console.log(`[Email Dev Preview] Sent to ${recipient}: ${previewUrl}`);
    }

    return {
      sent: true,
      mode,
      recipient,
      sender: from,
      messageId: info.messageId,
      previewUrl,
    };
  } catch (err: any) {
    console.warn(`[Email] Failed to send to ${recipient}:`, err?.message || err);
    return {
      sent: false,
      mode: "error",
      recipient,
      reason: err?.message || "Email send failed",
    };
  }
}

export function extractSenderEmailAddress(): string {
  const raw = env.EMAIL_FROM || env.SMTP_USER || "";
  const match = /<([^>]+)>/.exec(raw);
  return (match ? match[1] : raw).trim();
}

export async function sendOnboardingInviteEmail(
  input: OnboardingInviteEmailInput
): Promise<EmailDeliveryResult> {
  const isPasswordlessInvite = !input.tempPassword;
  const expiryHours = input.inviteExpiresHours ?? 72;

  const actionLabel = isPasswordlessInvite
    ? input.purpose === "PASSWORD_SETUP"
      ? "Set Your New Password"
      : input.isPreboardingInvite
      ? "Set Password & Complete Onboarding"
      : "Set Password & Activate Account"
    : input.isPreboardingInvite
    ? "Complete Your Onboarding"
    : "Sign In to Employee Portal";
  const idLabel = input.isPreboardingInvite ? "Candidate ID" : "Employee ID";
  const subject =
    input.purpose === "PASSWORD_SETUP"
      ? `GA-HRMS — Reset Your Portal Password (${input.employeeCode})`
      : input.isPreboardingInvite
      ? `Welcome to GA-HRMS — Complete Your Onboarding (${input.employeeCode})`
      : `Welcome to GA-HRMS — Activate Your Employee Portal (${input.employeeCode})`;

  const text = [
    `Hello ${input.candidateName},`,
    "",
    input.purpose === "PASSWORD_SETUP"
      ? "HR Operations has issued a secure single-use link to set a new password for your GA-HRMS portal account."
      : input.isPreboardingInvite
      ? "Your pre-boarding account is ready on GA-HRMS. Use your personal activation link below to set your password, review your offer details, and upload your verification documents."
      : "Your official employee portal account has been created on GA-HRMS. Use your personal activation link below to set your password and sign in.",
    "",
    `${idLabel}: ${input.employeeCode}`,
    ...(input.designation ? [`Designation: ${input.designation}`] : []),
    ...(input.department ? [`Department: ${input.department}`] : []),
    ...(input.joiningDate ? [`Joining Date: ${input.joiningDate}`] : []),
    `Login Email: ${input.workEmail}`,
    ...(input.tempPassword ? [`Temporary Password: ${input.tempPassword}`] : []),
    `Personal Activation Link: ${input.portalUrl}`,
    "",
    isPasswordlessInvite
      ? `For your security, this personal link expires in ${expiryHours} hours and can only be used once.`
      : "Please change your password after your first sign-in.",
    "",
    "Regards,",
    "HR Operations • Gryphon Academy",
  ].join("\n");

  const bodyHtml = `
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#4b5d6b;">
      ${
        input.purpose === "PASSWORD_SETUP"
          ? "HR Operations has generated a secure, single-use link for you to set a new password and access your GA-HRMS account."
          : input.isPreboardingInvite
          ? "Your pre-boarding account is ready. Click the button below to create your personal password, review your offer details, and upload your KYC documents."
          : "Your official employee portal account is ready. Click the button below to create your password and access the portal."
      }
    </p>
    <div style="background:#f7f9fb;border:1px solid #dde3ea;border-radius:12px;padding:16px;font-size:13px;">
      <table style="width:100%;border-collapse:collapse;">
        <tr><td style="padding:4px 0;color:#697586;">${idLabel}</td><td style="padding:4px 0;font-weight:700;text-align:right;font-family:monospace;">${escapeHtml(input.employeeCode)}</td></tr>
        ${input.designation ? `<tr><td style="padding:4px 0;color:#697586;">Designation</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.designation)}</td></tr>` : ""}
        ${input.department ? `<tr><td style="padding:4px 0;color:#697586;">Department</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.department)}</td></tr>` : ""}
        ${input.joiningDate ? `<tr><td style="padding:4px 0;color:#697586;">Joining Date</td><td style="padding:4px 0;font-weight:600;text-align:right;">${escapeHtml(input.joiningDate)}</td></tr>` : ""}
        <tr><td style="padding:4px 0;color:#697586;">Login Email</td><td style="padding:4px 0;font-weight:600;text-align:right;font-family:monospace;">${escapeHtml(input.workEmail)}</td></tr>
        ${
          input.tempPassword
            ? `<tr><td style="padding:4px 0;color:#697586;">Temporary Password</td><td style="padding:4px 0;font-weight:700;text-align:right;font-family:monospace;">${escapeHtml(input.tempPassword)}</td></tr>`
            : `<tr><td style="padding:4px 0;color:#697586;">Access Security</td><td style="padding:4px 0;font-weight:600;text-align:right;color:#1f8476;">Single-use link (expires in ${expiryHours}h)</td></tr>`
        }
      </table>
    </div>
  `;

  return deliverEmail({
    to: input.to,
    subject,
    text,
    html: wrapEmailShell({
      eyebrow: "GA-HRMS • Onboarding Portal",
      heading: `Hello ${input.candidateName},`,
      bodyHtml,
      ctaLabel: actionLabel,
      ctaUrl: input.portalUrl,
      footerNote: isPasswordlessInvite
        ? `This encrypted activation link is unique to ${input.candidateName}, expires in ${expiryHours} hours, and becomes invalid immediately after use.`
        : "For security, please update your password after logging in.",
    }),
  });
}

export async function sendOnboardingSubmittedEmails(params: {
  candidateEmail: string;
  candidateName: string;
  employeeCode: string;
  hrEmail?: string;
  portalBaseUrl: string;
  isResubmission: boolean;
}): Promise<{ candidateResult: EmailDeliveryResult; hrResult?: EmailDeliveryResult }> {
  const base = params.portalBaseUrl.replace(/\/+$/, "");

  const candidateResult = await deliverEmail({
    to: params.candidateEmail,
    subject: params.isResubmission
      ? `GA-HRMS — Updated Onboarding Dossier Received (${params.employeeCode})`
      : `GA-HRMS — Onboarding Dossier Submitted (${params.employeeCode})`,
    text: [
      `Hello ${params.candidateName},`,
      "",
      params.isResubmission
        ? "Thank you for updating your onboarding dossier. HR Operations will re-verify your submitted details and documents shortly."
        : "Thank you for submitting your onboarding dossier and KYC documents. HR Operations is reviewing your profile and will notify you once verified.",
      "",
      `Candidate Reference: ${params.employeeCode}`,
      `Portal: ${base}/onboarding`,
      "",
      "Regards,",
      "HR Operations • Gryphon Academy",
    ].join("\n"),
    html: wrapEmailShell({
      eyebrow: "GA-HRMS • Onboarding Submission",
      heading: `Thank you, ${params.candidateName}!`,
      bodyHtml: `
        <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5d6b;">
          ${
            params.isResubmission
              ? "Your updated onboarding dossier has been resubmitted to HR Operations for verification."
              : "We have received your onboarding dossier and KYC documents. HR Operations is currently reviewing your details."
          }
        </p>
        <div style="background:#f7f9fb;border:1px solid #dde3ea;border-radius:12px;padding:14px;font-size:13px;">
          <strong>Reference ID:</strong> <span style="font-family:monospace;">${escapeHtml(params.employeeCode)}</span><br/>
          <strong>Status:</strong> Pending HR Verification
        </div>
      `,
      ctaLabel: "View Onboarding Status",
      ctaUrl: `${base}/onboarding`,
      footerNote: "You will receive another email once HR completes verification.",
    }),
  });

  let hrResult: EmailDeliveryResult | undefined;
  const hrTarget = (params.hrEmail || extractSenderEmailAddress()).trim();
  if (hrTarget) {
    hrResult = await deliverEmail({
      to: hrTarget,
      subject: `Action Needed: ${params.candidateName} (${params.employeeCode}) ${params.isResubmission ? "Resubmitted" : "Submitted"} Onboarding`,
      text: [
        `Candidate ${params.candidateName} (${params.employeeCode}) has ${params.isResubmission ? "resubmitted" : "submitted"} their onboarding dossier.`,
        "",
        `Review in Employee Directory: ${base}/people/employees`,
      ].join("\n"),
      html: wrapEmailShell({
        eyebrow: "GA-HRMS • HR Action Required",
        heading: `${params.candidateName} (${params.employeeCode})`,
        bodyHtml: `
          <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5d6b;">
            The candidate has ${params.isResubmission ? "resubmitted" : "submitted"} their onboarding details and verification documents. Open the Employee Directory to review and approve their dossier.
          </p>
        `,
        ctaLabel: "Review Candidate Dossier",
        ctaUrl: `${base}/people/employees`,
      }),
    });
  }

  return { candidateResult, hrResult };
}

export async function sendOnboardingReviewEmail(params: {
  to: string;
  candidateName: string;
  employeeCode: string;
  workEmail: string;
  decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
  reviewNotes?: string;
  portalBaseUrl: string;
}): Promise<EmailDeliveryResult> {
  const base = params.portalBaseUrl.replace(/\/+$/, "");

  if (params.decision === "APPROVED") {
    return deliverEmail({
      to: params.to,
      subject: `Welcome Aboard! Onboarding Approved — Employee ID ${params.employeeCode}`,
      text: [
        `Congratulations ${params.candidateName}!`,
        "",
        "Your onboarding dossier and KYC documents have been verified and approved by HR Operations.",
        `Your Official Employee ID: ${params.employeeCode}`,
        `Portal Login Email: ${params.workEmail}`,
        `Employee Portal: ${base}/dashboard`,
        "",
        "Welcome to Gryphon Academy!",
      ].join("\n"),
      html: wrapEmailShell({
        eyebrow: "GA-HRMS • Onboarding Approved",
        heading: `Welcome aboard, ${params.candidateName}!`,
        bodyHtml: `
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#4b5d6b;">
            Your onboarding dossier and documents have been verified by HR Operations. Your employee profile is now <strong>Active</strong>.
          </p>
          <div style="background:#ecfccb;border:1px solid #bef264;border-radius:12px;padding:16px;font-size:13px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr><td style="padding:4px 0;color:#3f6212;">Official Employee ID</td><td style="padding:4px 0;font-weight:800;text-align:right;font-family:monospace;color:#111312;">${escapeHtml(params.employeeCode)}</td></tr>
              <tr><td style="padding:4px 0;color:#3f6212;">Portal Email</td><td style="padding:4px 0;font-weight:600;text-align:right;font-family:monospace;color:#111312;">${escapeHtml(params.workEmail)}</td></tr>
            </table>
          </div>
        `,
        ctaLabel: "Open Employee Portal",
        ctaUrl: `${base}/dashboard`,
      }),
    });
  }

  if (params.decision === "CHANGES_REQUESTED") {
    const notes = params.reviewNotes?.trim() || "Please review and update your submitted onboarding details.";
    return deliverEmail({
      to: params.to,
      subject: `Action Required: Updates Requested on Your Onboarding (${params.employeeCode})`,
      text: [
        `Hello ${params.candidateName},`,
        "",
        "HR Operations reviewed your onboarding dossier and requested the following updates:",
        notes,
        "",
        `Please log in and update your dossier: ${base}/onboarding`,
      ].join("\n"),
      html: wrapEmailShell({
        eyebrow: "GA-HRMS • Revisions Requested",
        heading: `Updates needed, ${params.candidateName}`,
        bodyHtml: `
          <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5d6b;">
            HR Operations has reviewed your onboarding submission and asked for a quick update before final approval:
          </p>
          <div style="background:#fef7e0;border:1px solid #fde68a;border-radius:12px;padding:14px;font-size:13px;color:#78350f;">
            <strong>HR Feedback:</strong><br/>
            ${escapeHtml(notes)}
          </div>
        `,
        ctaLabel: "Update & Resubmit Onboarding",
        ctaUrl: `${base}/onboarding`,
      }),
    });
  }

  const notes = params.reviewNotes?.trim() || "Your onboarding application has been closed.";
  return deliverEmail({
    to: params.to,
    subject: `GA-HRMS — Onboarding Status Update (${params.employeeCode})`,
    text: [
      `Hello ${params.candidateName},`,
      "",
      "There has been an update regarding your onboarding with Gryphon Academy:",
      notes,
      "",
      "Please contact HR Operations if you have any questions.",
    ].join("\n"),
    html: wrapEmailShell({
      eyebrow: "GA-HRMS • Onboarding Update",
      heading: `Hello ${params.candidateName},`,
      bodyHtml: `
        <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4b5d6b;">
          There has been an update to your onboarding dossier (${escapeHtml(params.employeeCode)}):
        </p>
        <div style="background:#fce8e6;border:1px solid #fecdd3;border-radius:12px;padding:14px;font-size:13px;color:#881337;">
          ${escapeHtml(notes)}
        </div>
      `,
      footerNote: "If you believe this was an error, please reply to HR Operations.",
    }),
  });
}
