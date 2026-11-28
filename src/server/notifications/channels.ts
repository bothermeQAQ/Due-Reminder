/** External delivery channels: SMTP email (any provider) and standard VAPID Web Push. */
import nodemailer, { type Transporter } from "nodemailer";
import * as webpush from "web-push";

let transport: Transporter | null | undefined;

export function emailConfigured(): boolean {
  return !!(process.env.SMTP_URL || process.env.SMTP_HOST) && !!process.env.SMTP_FROM;
}

function getTransport(): Transporter | null {
  if (transport !== undefined) return transport;
  if (!emailConfigured()) return (transport = null);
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
  opts: { button?: string; footer?: string } = {},
): Promise<{ messageId: string }> {
  const t = getTransport();
  if (!t) throw new Error("Email is not configured on this server (SMTP_* variables).");
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const href = link ? (link.startsWith("http") ? link : `${appUrl}${link}`) : appUrl;
  const footer = opts.footer ?? "You receive this because email reminders are on in Due Reminder → Settings → Notifications.";
  // Plain, readable email in the app's paper-and-ink style; one ink-green link.
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:auto;color:#1D1C1A;background:#FCFBF9;padding:24px">
  <p style="font-family:Georgia,'Times New Roman',serif;font-size:15px;margin:0 0 20px;color:#57534E">Due Reminder</p>
  <h2 style="font-size:18px;font-weight:600;margin:0 0 12px">${escapeHtml(subject)}</h2>
  <p style="white-space:pre-line;line-height:1.55;margin:0 0 20px;font-size:15px">${escapeHtml(text)}</p>
  <a href="${escapeHtml(href)}" style="display:inline-block;background:#1A6B52;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:500">${escapeHtml(opts.button ?? "Open Due Reminder")}</a>
  <p style="color:#78716C;font-size:12px;margin-top:28px;border-top:1px solid #E7E4DF;padding-top:12px">${escapeHtml(footer)}</p></div>`;
  const info = await t.sendMail({ from: process.env.SMTP_FROM, to, subject, text: `${text}\n\n${href}`, html });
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
export async function sendPush(sub: { endpoint: string; p256dh: string; auth: string }, payload: { title: string; body: string; url?: string | null; tag?: string }): Promise<"sent" | "gone"> {
  if (!supportedPushEndpoint(sub.endpoint)) throw new Error("Unsupported browser push service.");
  if (!pushConfigured()) throw new Error("Web Push is not configured (VAPID keys).");
  if (!vapidSet) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@localhost", process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
    vapidSet = true;
  }
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 3600 });
    return "sent";
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return "gone";
    throw e;
  }
}
