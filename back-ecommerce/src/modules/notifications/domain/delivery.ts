/**
 * Reglas de entrega (doc 09 §6–7): supresión, reintentos con backoff y estados que informan los
 * webhooks del proveedor.
 */

export type NotificationChannel = 'email' | 'whatsapp' | 'sms' | 'push' | 'in_app';
export type NotificationCategory = 'transactional' | 'marketing';
export type NotificationStatus =
  'queued' | 'suppressed' | 'sent' | 'delivered' | 'opened' | 'clicked' | 'bounced' | 'complained' | 'failed';

export const NOTIFICATION_STATUSES: readonly NotificationStatus[] = [
  'queued',
  'suppressed',
  'sent',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'failed',
];

export type SuppressionReason = 'hard_bounce' | 'spam_complaint' | 'unsubscribed' | 'manual';
export const SUPPRESSION_REASONS: readonly SuppressionReason[] = [
  'hard_bounce',
  'spam_complaint',
  'unsubscribed',
  'manual',
];

/** Motivos de `notification_log.suppressed_reason` además de la lista de supresión. */
export type SkipReason = SuppressionReason | 'template_disabled';

/**
 * ¿La supresión impide este envío? El marketing nunca sale a una dirección suprimida. Lo
 * transaccional (pedido, constancia de reclamo, enlaces de la cuenta) **sí sale**, salvo un
 * rebote duro: la casilla no existe y reintentar solo daña la reputación del dominio.
 */
export function suppressionBlocks(category: NotificationCategory, reason: SuppressionReason | null): boolean {
  if (reason === null) return false;
  return category === 'marketing' || reason === 'hard_bounce';
}

/** Un rebote duro reemplaza a otro motivo (bloquea también lo transaccional); el resto no. */
export function strongerSuppression(current: SuppressionReason | null, next: SuppressionReason): boolean {
  return current === null || (next === 'hard_bounce' && current !== 'hard_bounce');
}

/** Esperas tras cada intento fallido: 1 min, 5 min, 30 min, 2 h y 12 h; después se abandona. */
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

/** Cuándo reintentar tras `attempts` intentos fallidos; `null` = no más. */
export function nextRetryAt(attempts: number, now: Date): Date | null {
  const delay = RETRY_DELAYS_MS[attempts - 1];
  return attempts < 1 || delay === undefined ? null : new Date(now.getTime() + delay);
}

/**
 * Plazo de un envío **en curso**: si el proceso muere entre registrar y enviar, el reintento lo
 * retoma pasado este tiempo (el proveedor descarta el duplicado por la clave idempotente).
 */
export const SEND_LEASE_MS = 10 * 60_000;

// ─── Webhooks del proveedor ───────────────────────────────────────────────────

export type ProviderEventType =
  'delivered' | 'delayed' | 'opened' | 'clicked' | 'bounced' | 'complained' | 'failed';

export interface ProviderEvent {
  readonly type: ProviderEventType;
  /** Solo para `bounced`: rebote duro (la casilla no existe) o temporal. */
  readonly permanent?: boolean;
  readonly occurredAt: Date;
  readonly detail?: string | null;
}

export interface ProviderEventEffect {
  /** Nuevo estado del envío, o `null` si no cambia. */
  readonly status: NotificationStatus | null;
  /** Qué columna de fecha anotar. */
  readonly timestamp: 'deliveredAt' | 'openedAt' | 'clickedAt' | 'bouncedAt' | null;
  readonly suppress: SuppressionReason | null;
}

const PROGRESS: Partial<Record<NotificationStatus, number>> = {
  queued: 0,
  failed: 0,
  sent: 1,
  delivered: 2,
  opened: 3,
  clicked: 4,
};

const NO_CHANGE: ProviderEventEffect = { status: null, timestamp: null, suppress: null };

/**
 * Aplica un evento del proveedor al estado del envío. Los eventos pueden llegar repetidos o
 * desordenados: el estado solo **avanza** (entregado → abierto → clic) y un rebote o una queja
 * de spam son finales. La queja y el rebote duro alimentan la lista de supresión.
 */
export function applyProviderEvent(current: NotificationStatus, event: ProviderEvent): ProviderEventEffect {
  switch (event.type) {
    case 'complained':
      return { status: 'complained', timestamp: null, suppress: 'spam_complaint' };
    case 'bounced':
      if (event.permanent !== true) return NO_CHANGE;
      return {
        status: current === 'complained' ? null : 'bounced',
        timestamp: 'bouncedAt',
        suppress: 'hard_bounce',
      };
    case 'delayed':
      return NO_CHANGE;
    case 'failed':
      return current === 'sent' ? { status: 'failed', timestamp: null, suppress: null } : NO_CHANGE;
    case 'delivered':
    case 'opened':
    case 'clicked': {
      const rank = PROGRESS[current];
      const target = PROGRESS[event.type]!;
      const timestamp = `${event.type}At` as 'deliveredAt' | 'openedAt' | 'clickedAt';
      if (rank === undefined) return NO_CHANGE;
      return rank < target ? { status: event.type, timestamp, suppress: null } : NO_CHANGE;
    }
  }
}
