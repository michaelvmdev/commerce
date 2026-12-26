import { createHmac, timingSafeEqual } from 'node:crypto';

import { type ProviderEvent } from '../../domain/delivery';

/**
 * Webhook de Resend (https://resend.com/docs/webhooks/verify-webhooks-requests), firmado con
 * **Svix**: `svix-signature` lleva una o más firmas `v1,<base64>` (HMAC-SHA256 con el secreto
 * `whsec_…` decodificado en base64) sobre `${svix-id}.${svix-timestamp}.${cuerpo crudo}`. Se
 * rechazan marcas de tiempo a más de 5 minutos para que no se repita una entrega capturada.
 */
export interface SvixHeaders {
  readonly id: string | undefined;
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
}

const TOLERANCE_SECONDS = 5 * 60;

export function verifySvixSignature(secret: string, headers: SvixHeaders, body: Buffer, now: Date): boolean {
  const { id, timestamp, signature } = headers;
  if (id === undefined || timestamp === undefined || signature === undefined) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest();
  return signature
    .split(' ')
    .map((part) => part.split(','))
    .some(([version, value]) => {
      if (version !== 'v1' || value === undefined) return false;
      const received = Buffer.from(value, 'base64');
      return received.length === expected.length && timingSafeEqual(received, expected);
    });
}

/** Firma Svix (para pruebas y herramientas locales). */
export function signSvix(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

export interface ParsedResendEvent {
  readonly messageId: string;
  readonly recipients: readonly string[];
  readonly event: ProviderEvent;
}

const TYPES: Record<string, ProviderEvent['type']> = {
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delayed',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

/** Id del correo de un `email.received` (correo entrante; el cuerpo se pide aparte). */
export function receivedEmailId(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null;
  const { type, data } = payload as Record<string, unknown>;
  if (type !== 'email.received' || data === null || typeof data !== 'object') return null;
  const { email_id: emailId } = data as Record<string, unknown>;
  return typeof emailId === 'string' && emailId !== '' ? emailId : null;
}

/** Traduce el evento de Resend; `null` si no es de interés (p. ej. `email.sent`) o no se entiende. */
export function parseResendEvent(payload: unknown): ParsedResendEvent | null {
  if (payload === null || typeof payload !== 'object') return null;
  const { type, created_at: createdAt, data } = payload as Record<string, unknown>;
  const mapped = typeof type === 'string' ? TYPES[type] : undefined;
  if (mapped === undefined || data === null || typeof data !== 'object') return null;
  const { email_id: messageId, to, bounce, failed } = data as Record<string, unknown>;
  if (typeof messageId !== 'string' || messageId === '') return null;
  const occurredAt = typeof createdAt === 'string' ? new Date(createdAt) : new Date(Number.NaN);
  const bounceInfo = (bounce ?? {}) as Record<string, unknown>;
  const failedInfo = (failed ?? {}) as Record<string, unknown>;
  const detail =
    mapped === 'bounced'
      ? [bounceInfo.type, bounceInfo.subType, bounceInfo.message]
          .filter((x) => typeof x === 'string')
          .join(' · ')
      : typeof failedInfo.reason === 'string'
        ? failedInfo.reason
        : null;
  return {
    messageId,
    recipients: Array.isArray(to) ? to.filter((x): x is string => typeof x === 'string') : [],
    event: {
      type: mapped,
      ...(mapped === 'bounced' ? { permanent: bounceInfo.type === 'Permanent' } : {}),
      occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
      detail: detail === '' ? null : detail,
    },
  };
}
