/**
 * Entrega de eventos de integración entre sistemas por HTTP firmado (ADR 0003).
 *
 * Formato inspirado en Standard Webhooks: el productor firma `"{id}.{timestamp}.{cuerpo}"`
 * con HMAC-SHA256 y un secreto compartido, y envía la firma en `webhook-signature` como
 * `v1,<base64>`. El consumidor rechaza firmas inválidas y marcas de tiempo fuera de la
 * tolerancia (evita repeticiones). Usa Web Crypto: funciona en Node y en el navegador.
 */
export const INTEGRATION_WEBHOOK_HEADERS = {
  id: 'webhook-id',
  timestamp: 'webhook-timestamp',
  signature: 'webhook-signature',
} as const;

/** Diferencia máxima aceptada entre el reloj del productor y el del consumidor. */
export const INTEGRATION_WEBHOOK_TOLERANCE_SECONDS = 300;

/** Largo mínimo del secreto compartido (≥ 256 bits si es aleatorio en base64/hex). */
export const INTEGRATION_WEBHOOK_MIN_SECRET_LENGTH = 32;

const SIGNATURE_VERSION = 'v1';
const encoder = new TextEncoder();

export interface SignIntegrationWebhookInput {
  /** Id del mensaje: el `eventId` del sobre. */
  readonly id: string;
  /** Segundos desde epoch del momento del envío. */
  readonly timestamp: number;
  /** Cuerpo EXACTO que se envía (la firma cubre los bytes, no el JSON reinterpretado). */
  readonly body: string;
  readonly secret: string;
}

/** Firma un envío y devuelve el valor de la cabecera `webhook-signature`. */
export async function signIntegrationWebhook(input: SignIntegrationWebhookInput): Promise<string> {
  const key = await hmacKey(input.secret, 'sign');
  const mac = await crypto.subtle.sign('HMAC', key, signedContent(input.id, input.timestamp, input.body));
  return `${SIGNATURE_VERSION},${toBase64(new Uint8Array(mac))}`;
}

/** Cabeceras completas para un envío firmado. */
export async function integrationWebhookHeaders(
  input: SignIntegrationWebhookInput,
): Promise<Record<string, string>> {
  return {
    [INTEGRATION_WEBHOOK_HEADERS.id]: input.id,
    [INTEGRATION_WEBHOOK_HEADERS.timestamp]: String(input.timestamp),
    [INTEGRATION_WEBHOOK_HEADERS.signature]: await signIntegrationWebhook(input),
  };
}

export interface VerifyIntegrationWebhookInput {
  readonly id: string | undefined;
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
  readonly body: string | Uint8Array;
  /** Secreto vigente y, durante una rotación, el anterior. */
  readonly secrets: readonly string[];
  readonly now: Date;
  readonly toleranceSeconds?: number;
}

export type VerifyIntegrationWebhookResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'missing_headers' | 'stale_timestamp' | 'invalid_signature' };

/**
 * Verifica un envío. La comparación la hace `crypto.subtle.verify` (tiempo constante).
 * La cabecera puede traer varias firmas separadas por espacio (rotación del lado del productor).
 */
export async function verifyIntegrationWebhook(
  input: VerifyIntegrationWebhookInput,
): Promise<VerifyIntegrationWebhookResult> {
  const { id, timestamp, signature } = input;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) {
    return { ok: false, reason: 'missing_headers' };
  }
  const tolerance = input.toleranceSeconds ?? INTEGRATION_WEBHOOK_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > tolerance) {
    return { ok: false, reason: 'stale_timestamp' };
  }

  const body = typeof input.body === 'string' ? input.body : new TextDecoder().decode(input.body);
  const content = signedContent(id, Number(timestamp), body);
  const candidates = signature
    .split(' ')
    .map((part) => part.split(','))
    .filter(([version, value]) => version === SIGNATURE_VERSION && value !== undefined)
    .map(([, value]) => fromBase64(value!))
    .filter((bytes): bytes is Uint8Array<ArrayBuffer> => bytes !== null);

  for (const secret of input.secrets.filter(Boolean)) {
    const key = await hmacKey(secret, 'verify');
    for (const candidate of candidates) {
      if (await crypto.subtle.verify('HMAC', key, candidate, content)) return { ok: true };
    }
  }
  return { ok: false, reason: 'invalid_signature' };
}

function signedContent(id: string, timestamp: number, body: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`${id}.${timestamp}.${body}`);
}

function hmacKey(secret: string, usage: 'sign' | 'verify'): ReturnType<typeof crypto.subtle.importKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    usage,
  ]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}
