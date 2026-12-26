import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';

import { AppConfig } from '../../../config/app-config';
import { type InboundEmailReader, type SupportLinks } from '../application/ports';
import { type InboundEmail } from '../domain/inbound-email';

/**
 * Enlaces del ticket firmados con HMAC-SHA256 y una clave derivada de `CUSTOMER_TOKEN_SECRET`
 * (propósito `support-links`), así no se guardan tokens (doc 21 §2, §4):
 * - acceso del invitado: `<número>.<32 hex>`;
 * - `Reply-To`: `t<número>-<20 hex>` (en minúsculas: hay servidores que cambian la parte local).
 */
@Injectable()
export class HmacSupportLinks implements SupportLinks {
  private readonly key: Buffer | null;

  constructor(config: AppConfig) {
    const secret = config.customerAuth.tokenSecret;
    this.key = secret === null ? null : createHmac('sha256', secret).update('support-links').digest();
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  accessToken(ticketNumber: number): string | null {
    return this.key === null ? null : `${ticketNumber}.${this.sign('access', ticketNumber, 32)}`;
  }

  verifyAccess(token: string): number | null {
    const match = /^(\d{1,12})\.([0-9a-f]{32})$/.exec(token);
    return match === null ? null : this.check('access', match[1]!, match[2]!, 32);
  }

  replyToken(ticketNumber: number): string | null {
    return this.key === null ? null : `t${ticketNumber}-${this.sign('reply', ticketNumber, 20)}`;
  }

  verifyReply(token: string): number | null {
    const match = /^t(\d{1,12})-([0-9a-f]{20})$/.exec(token.toLowerCase());
    return match === null ? null : this.check('reply', match[1]!, match[2]!, 20);
  }

  private check(purpose: string, digits: string, signature: string, length: number): number | null {
    if (this.key === null) return null;
    const number = Number(digits);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    const expected = Buffer.from(this.sign(purpose, number, length));
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected) ? number : null;
  }

  private sign(purpose: string, ticketNumber: number, length: number): string {
    return createHmac('sha256', this.key!)
      .update(`${purpose}:${ticketNumber}`)
      .digest('hex')
      .slice(0, length);
  }
}

const RESEND_API = 'https://api.resend.com';
const TIMEOUT_MS = 10_000;

/** `data:text/html;base64,…` → HTML (Resend puede entregar el HTML como data URI). */
export function decodeHtml(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^data:[^,]*?(;base64)?,(.*)$/s.exec(value);
  if (match === null) return value;
  try {
    return match[1] === undefined
      ? decodeURIComponent(match[2]!)
      : Buffer.from(match[2]!, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Traduce la respuesta de `GET /emails/receiving/{id}`; null si no tiene lo mínimo. */
export function parseReceivedEmail(id: string, payload: unknown): InboundEmail | null {
  if (payload === null || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  const headers = (body.headers ?? {}) as Record<string, unknown>;
  const from = text(headers.from) ?? text(body.from);
  if (from === null) return null;
  const auth = body.authentication;
  const authentication =
    auth !== null && typeof auth === 'object'
      ? {
          spf: text((auth as Record<string, unknown>).spf),
          dkim: text((auth as Record<string, unknown>).dkim),
          dmarc: text((auth as Record<string, unknown>).dmarc),
        }
      : null;
  const createdAt = text(body.created_at);
  const receivedAt = createdAt === null ? new Date() : new Date(createdAt);
  return {
    providerEmailId: id,
    from,
    to: [...new Set([...strings(body.to), ...strings(body.cc), ...strings(body.received_for)])],
    subject: text(body.subject),
    text: text(body.text),
    html: decodeHtml(body.html),
    authentication,
    attachments: Array.isArray(body.attachments)
      ? body.attachments.flatMap((file) => {
          if (file === null || typeof file !== 'object') return [];
          const { filename, size } = file as Record<string, unknown>;
          return [
            {
              filename: typeof filename === 'string' ? filename : 'adjunto',
              size: typeof size === 'number' ? size : null,
            },
          ];
        })
      : [],
    receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt,
  };
}

/** Pide el correo recibido a Resend con la llave de la API (el webhook solo trae metadatos). */
@Injectable()
export class ResendInboundEmailReader implements InboundEmailReader {
  private readonly logger = new Logger(ResendInboundEmailReader.name);
  private readonly apiKey: string | null;

  constructor(config: AppConfig) {
    this.apiKey = config.email.transport === 'resend' ? config.email.resendApiKey : null;
  }

  get enabled(): boolean {
    return this.apiKey !== null;
  }

  async read(providerEmailId: string): Promise<InboundEmail | null> {
    if (this.apiKey === null) return null;
    const response = await fetch(`${RESEND_API}/emails/receiving/${encodeURIComponent(providerEmailId)}`, {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      this.logger.warn({ status: response.status, providerEmailId }, 'Resend no entregó el correo recibido');
      throw new Error(`Resend respondió ${response.status} al pedir el correo recibido`);
    }
    return parseReceivedEmail(providerEmailId, await response.json());
  }
}
