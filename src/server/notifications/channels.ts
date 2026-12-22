/**
 * External delivery channels: email (Resend's HTTPS API, or any SMTP server) and standard VAPID Web
 * Push. Resend is used when RESEND_API_KEY and EMAIL_FROM are set; it works on hosts that block SMTP.
 */
import nodemailer, { type Transporter } from "nodemailer";
import * as webpush from "web-push";

let transport: Transporter | null | undefined;

function smtpConfigured(): boolean {
  return !!(process.env.SMTP_URL || process.env.SMTP_HOST) && !!process.env.SMTP_FROM;
}

function resendConfigured(): boolean {
  return !!process.env.RESEND_API_KEY && !!(process.env.EMAIL_FROM || process.env.SMTP_FROM);
}

export function emailConfigured(): boolean {
  return resendConfigured() || smtpConfigured();
}

/** A delivery failure. The message never carries the recipient, the provider's reply or credentials. */
export class EmailDeliveryError extends Error {
  constructor(public readonly status: number | null) {
    super(status ? `Email delivery failed (provider status ${status}).` : "Email delivery failed.");
    this.name = "EmailDeliveryError";
  }
}

async function sendWithResend(msg: { to: string; subject: string; text: string; html: string }): Promise<{ messageId: string }> {
  const base = (process.env.RESEND_API_URL ?? "https://api.resend.com").replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/emails`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM || process.env.SMTP_FROM, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new EmailDeliveryError(null);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new EmailDeliveryError(res.status);
  }
  const data = (await res.json().catch(() => ({}))) as { id?: string };
  return { messageId: data.id ?? "resend" };
}

function getTransport(): Transporter | null {
  if (transport !== undefined) return transport;
  if (!smtpConfigured()) return (transport = null);
  transport = process.env.SMTP_URL
    ? nodemailer.createTransport(process.env.SMTP_URL)
    : nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: process.env.SMTP_SECURE === "true",
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
        // Local dev sinks use self-signed or no TLS.
        tls: process.env.SMTP_ALLOW_INSECURE === "true" ? { rejectUnauthorized: false } : undefined,
        ignoreTLS: process.env.SMTP_IGNORE_TLS === "true",
      });
  return transport;
}

/** For tests: reset cached transport after changing env. */
export function resetEmailTransport() {
  transport = undefined;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  link?: string | null,
  opts: { button?: string | false; footer?: string } = {},
): Promise<{ messageId: string }> {
  if (!emailConfigured()) throw new Error("Email isn't available.");
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const href = link ? (link.startsWith("http") ? link : `${appUrl}${link}`) : appUrl;
  const footer = opts.footer ?? "You receive this because email reminders are on in Due Reminder → Settings → Notifications.";
  // A code is entered on the original signup screen. A new browser tab loses that context.
  const action = opts.button === false ? "" : `<a href="${escapeHtml(href)}" style="display:inline-block;background:#1A6B52;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:500">${escapeHtml(opts.button ?? "Open Due Reminder")}</a>`;
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:auto;color:#1D1C1A;background:#FCFBF9;padding:24px">
  <p style="font-family:Georgia,'Times New Roman',serif;font-size:15px;margin:0 0 20px;color:#57534E">Due Reminder</p>
  <h2 style="font-size:18px;font-weight:600;margin:0 0 12px">${escapeHtml(subject)}</h2>
  <p style="white-space:pre-line;line-height:1.55;margin:0 0 20px;font-size:15px">${escapeHtml(text)}</p>
  ${action}
  <p style="color:#78716C;font-size:12px;margin-top:28px;border-top:1px solid #E7E4DF;padding-top:12px">${escapeHtml(footer)}</p></div>`;
  const plain = opts.button === false ? `${text}\n\n${footer}` : `${text}\n\n${href}`;
  if (resendConfigured()) return sendWithResend({ to, subject, text: plain, html });
  const info = await getTransport()!.sendMail({ from: process.env.SMTP_FROM, to, subject, text: plain, html });
  return { messageId: info.messageId };
}

export function pushConfigured(): boolean {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function supportedPushEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    const supported = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      (supported.includes(u.hostname) || u.hostname.endsWith(".notify.windows.com") || u.hostname.endsWith(".push.apple.com"));
  } catch {
    return false;
  }
}

let vapidSet = false;
export async function sendPush(sub: { id: string; endpoint: string; p256dh: string; auth: string }, payload: { title: string; body: string; url?: string | null; tag?: string }): Promise<"sent" | "gone"> {
  if (!supportedPushEndpoint(sub.endpoint)) throw new Error("Unsupported browser push service.");
  if (!pushConfigured()) throw new Error("Browser notifications aren't available.");
  if (!vapidSet) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@localhost", process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
    vapidSet = true;
  }
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ ...payload, subscriptionId: sub.id }), { TTL: 3600 });
    return "sent";
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return "gone";
    throw e;
  }
}
