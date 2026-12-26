import { Logger } from '@nestjs/common';
import { type EmailMessage, type EmailReceipt, type EmailSender } from '../../application/email';

/** Mailpit (local): API HTTP `POST /api/v1/send`; los correos se ven en http://localhost:8025. */
export class MailpitEmailSender implements EmailSender {
  readonly provider = 'mailpit';

  constructor(
    private readonly baseUrl: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage): Promise<EmailReceipt> {
    const from = parseAddress(this.from);
    const response = await fetch(new URL('/api/v1/send', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        From: { Email: from.email, Name: from.name },
        To: [{ Email: message.to }],
        Subject: message.subject,
        Text: message.text,
        HTML: message.html,
        ...(message.replyTo === undefined ? {} : { ReplyTo: [{ Email: message.replyTo }] }),
        ...(message.headers === undefined ? {} : { Headers: message.headers }),
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Mailpit respondió ${response.status}`);
    const body = (await response.json().catch(() => ({}))) as { ID?: unknown };
    return { messageId: typeof body.ID === 'string' ? body.ID : null };
  }
}

/** Resend (Vercel): https://resend.com/docs/api-reference/emails/send-email */
export class ResendEmailSender implements EmailSender {
  readonly provider = 'resend';

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage): Promise<EmailReceipt> {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
        ...(message.idempotencyKey === undefined ? {} : { 'idempotency-key': message.idempotencyKey }),
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.replyTo === undefined ? {} : { reply_to: [message.replyTo] }),
        ...(message.headers === undefined ? {} : { headers: message.headers }),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Resend respondió ${response.status}`);
    const body = (await response.json().catch(() => ({}))) as { id?: unknown };
    return { messageId: typeof body.id === 'string' ? body.id : null };
  }
}

/** No envía: registra el asunto y el destinatario (entornos sin proveedor). */
export class LogEmailSender implements EmailSender {
  readonly provider = 'log';
  private readonly logger = new Logger('Email');

  async send(message: EmailMessage): Promise<EmailReceipt> {
    this.logger.log({ to: message.to, subject: message.subject }, 'Correo no enviado (EMAIL_TRANSPORT=log)');
    return { messageId: null };
  }
}

/** `"Tienda <no-reply@x.pe>"` → nombre y correo; o solo el correo. */
export function parseAddress(value: string): { name: string; email: string } {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(value);
  return match === null
    ? { name: '', email: value.trim() }
    : { name: match[1]!.replace(/^"|"$/g, ''), email: match[2]! };
}
