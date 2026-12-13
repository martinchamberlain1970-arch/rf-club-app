function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing email configuration: ${name}`);
  return value;
}

export function hasMailerConfig() {
  return Boolean(process.env.EMAIL_FROM_ADDRESS && process.env.RESEND_API_KEY);
}

type SendEmailInput = {
  to: string;
  bcc?: string;
  subject: string;
  text: string;
  html: string;
  fromAddress?: string;
  fromName?: string;
  replyTo?: string | null;
  idempotencyKey?: string;
  retryRateLimit?: boolean;
};

export async function sendEmail(input: SendEmailInput) {
  if (!hasMailerConfig()) throw new Error("Email configuration is missing.");
  const address = input.fromAddress?.trim() || requiredEnv("EMAIL_FROM_ADDRESS");
  const name = input.fromName?.trim() || "Rack & Frame Information";
  const from = `"${name.replaceAll('"', "")}" <${address}>`;
  const replyTo = input.replyTo === null
    ? undefined
    : input.replyTo?.trim() || process.env.EMAIL_REPLY_TO?.trim() || undefined;
  const request = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requiredEnv("RESEND_API_KEY")}`,
      "Content-Type": "application/json",
      "User-Agent": "rack-and-frame-club/1.0",
      ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      ...(input.bcc ? { bcc: [input.bcc] } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject: input.subject,
      text: input.text,
      html: input.html,
    }),
  };
  let response = await fetch("https://api.resend.com/emails", request);
  for (let attempt = 0; input.retryRateLimit && response.status === 429 && attempt < 3; attempt++) {
    const header = response.headers.get("retry-after");
    const seconds = header ? Number(header) : 1;
    if (Number.isFinite(seconds) && seconds > 10) break;
    await response.body?.cancel();
    const delay = Number.isFinite(seconds) ? Math.max(1000, seconds * 1000) : 1000;
    await new Promise((resolve) => setTimeout(resolve, delay + Math.floor(Math.random() * 400)));
    response = await fetch("https://api.resend.com/emails", request);
  }
  const result = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
  if (!response.ok || !result.id) throw new Error(result.message || result.name || `Resend returned ${response.status}.`);
  return { messageId: result.id, provider: "Resend" as const };
}

export async function getEmailDeliveryStatus(messageId: string) {
  if (!process.env.RESEND_API_KEY) return null;
  const response = await fetch(`https://api.resend.com/emails/${encodeURIComponent(messageId)}`, {
    headers: { Authorization: `Bearer ${requiredEnv("RESEND_API_KEY")}`, "User-Agent": "rack-and-frame-club/1.0" },
    cache: "no-store",
  });
  const result = await response.json().catch(() => ({})) as { last_event?: string; created_at?: string; error?: { message?: string } };
  if (!response.ok) return { status: "unknown", checkedAt: new Date().toISOString(), error: result.error?.message ?? `Resend returned ${response.status}.` };
  return { status: result.last_event ?? "sent", checkedAt: new Date().toISOString(), error: null };
}
