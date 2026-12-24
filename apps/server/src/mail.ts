// Outgoing email (forgot-password codes). Sends through Resend's HTTP API when
// RESEND_API_KEY is set. Without it, outside production, the message is printed to the
// server log instead, so the flow can be tried locally; in production nothing is sent
// and a warning is logged (never the code).

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type Transport = (message: MailMessage) => Promise<void>;

let override: Transport | null = null;

/** Tests swap the transport to read what would have been sent. Pass null to restore. */
export function setMailTransport(transport: Transport | null): void {
  override = transport;
}

const RESEND_URL = 'https://api.resend.com/emails';
/** Resend's shared test sender; set MAIL_FROM once a domain is verified. */
const DEFAULT_FROM = 'Twiggy Genie <onboarding@resend.dev>';

export async function sendMail(message: MailMessage): Promise<void> {
  if (override) return override(message);

  const key = process.env.RESEND_API_KEY?.trim();
  if (key) {
    const res = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.MAIL_FROM?.trim() || DEFAULT_FROM, ...message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Resend refused the email (HTTP ${res.status}): ${detail.slice(0, 200)}`);
    }
    return;
  }

  if (process.env.VERCEL_ENV === 'production') {
    console.warn('[mail] RESEND_API_KEY is not set; an email was not sent.');
    return;
  }
  console.log(
    `[mail] RESEND_API_KEY is not set, so this email was not sent:\n  to: ${message.to}\n  subject: ${message.subject}\n${message.text}`,
  );
}

/** The forgot-password email. `code` is six digits, so nothing here needs escaping. */
export function resetCodeMail(to: string, code: string, minutes: number): MailMessage {
  const text = [
    `Your Twiggy Genie code is ${code}.`,
    '',
    `Enter it on the "Forgot password" page to choose a new password. It works once and expires in ${minutes} minutes.`,
    '',
    "If you didn't ask for this, you can ignore this email. Your password stays the same.",
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#1c1917">
<p>Your Twiggy Genie code is:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:8px 0">${code}</p>
<p>Enter it on the "Forgot password" page to choose a new password. It works once and expires in ${minutes} minutes.</p>
<p style="color:#78716c">If you didn't ask for this, you can ignore this email. Your password stays the same.</p>
</body></html>`;
  return { to, subject: `${code} is your Twiggy Genie code`, text, html };
}
