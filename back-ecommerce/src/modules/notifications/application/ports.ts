import {
  type NotificationCategory,
  type NotificationChannel,
  type NotificationStatus,
  type SkipReason,
  type SuppressionReason,
} from '../domain/delivery';
import { type NotificationTemplate } from '../domain/notification-template';

// ─── Plantillas ───────────────────────────────────────────────────────────────

export interface NotificationTemplateRepository {
  findByCode(code: string): Promise<NotificationTemplate | null>;
  list(): Promise<NotificationTemplate[]>;
  /**
   * Inserta las versiones nuevas y actualiza el puntero activo y el estado, en una transacción.
   * Lanza `ConcurrencyConflictError` si otra persona creó la misma versión a la vez.
   */
  save(template: NotificationTemplate): Promise<void>;
}

// ─── Registro de envíos ───────────────────────────────────────────────────────

export interface NotificationLogRecord {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly templateId: string | null;
  readonly templateCode: string | null;
  readonly templateVersionId: string | null;
  readonly channel: NotificationChannel;
  readonly category: NotificationCategory;
  readonly recipient: string;
  readonly customerId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly status: NotificationStatus;
  readonly suppressedReason: string | null;
  readonly provider: string | null;
  readonly providerMessageId: string | null;
  readonly subject: string | null;
  /** `null` si llevaba variables secretas: no se puede reintentar ni reenviar. */
  readonly variables: Record<string, unknown> | null;
  readonly error: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  readonly queuedAt: Date;
  readonly sentAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly openedAt: Date | null;
  readonly clickedAt: Date | null;
  readonly bouncedAt: Date | null;
}

export interface NewLogEntry {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly templateId: string;
  readonly channel: NotificationChannel;
  readonly category: NotificationCategory;
  readonly recipient: string;
  readonly customerId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly flowEnrollmentId: string | null;
  readonly campaignId: string | null;
  readonly variables: Record<string, unknown> | null;
  readonly queuedAt: Date;
  /** Plazo del envío en curso (o `null` si no se podrá retomar). */
  readonly nextAttemptAt: Date | null;
}

export type LogPatch =
  | {
      readonly kind: 'sent';
      readonly templateVersionId: string | null;
      readonly subject: string;
      readonly provider: string;
      readonly providerMessageId: string | null;
      readonly attempts: number;
      readonly at: Date;
    }
  | {
      readonly kind: 'failed';
      readonly templateVersionId: string | null;
      readonly subject: string | null;
      readonly error: string;
      readonly attempts: number;
      readonly nextAttemptAt: Date | null;
    }
  | { readonly kind: 'suppressed'; readonly reason: SkipReason };

export interface ProviderUpdate {
  readonly status: NotificationStatus | null;
  readonly timestamp: 'deliveredAt' | 'openedAt' | 'clickedAt' | 'bouncedAt' | null;
  readonly at: Date;
  readonly error: string | null;
}

export interface LogFilter {
  readonly recipient: string | null;
  readonly status: NotificationStatus | null;
  readonly templateCode: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface NotificationLogStore {
  /** Registra el envío; si la clave ya existía devuelve el registro existente sin tocarlo. */
  claim(entry: NewLogEntry): Promise<{ readonly created: boolean; readonly record: NotificationLogRecord }>;
  update(id: string, patch: LogPatch): Promise<void>;
  /**
   * Toma un envío pendiente para reintentarlo: solo si `next_attempt_at` sigue igual al leído
   * (dos barridos a la vez no envían dos veces). Lo corre hasta `leaseUntil`.
   */
  lease(id: string, expected: Date, leaseUntil: Date): Promise<boolean>;
  /** Pendientes (`queued`/`failed`) con `next_attempt_at <= now`. */
  due(now: Date, limit: number): Promise<NotificationLogRecord[]>;
  findById(id: string): Promise<NotificationLogRecord | null>;
  findByProviderMessage(provider: string, messageId: string): Promise<NotificationLogRecord | null>;
  applyProviderUpdate(id: string, update: ProviderUpdate): Promise<void>;
  list(filter: LogFilter): Promise<{ readonly items: NotificationLogRecord[]; readonly total: number }>;
}

// ─── Lista de supresión ───────────────────────────────────────────────────────

export interface SuppressionEntry {
  readonly id: string;
  readonly channel: NotificationChannel;
  readonly address: string;
  readonly reason: SuppressionReason;
  readonly createdAt: Date;
}

export interface SuppressionFilter {
  readonly q: string | null;
  readonly reason: SuppressionReason | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface SuppressionList {
  reasonFor(channel: NotificationChannel, address: string): Promise<SuppressionReason | null>;
  /** Agrega o, si el motivo nuevo es más fuerte (rebote duro), lo reemplaza. */
  upsert(entry: SuppressionEntry): Promise<SuppressionEntry>;
  remove(id: string): Promise<boolean>;
  list(filter: SuppressionFilter): Promise<{ readonly items: SuppressionEntry[]; readonly total: number }>;
}

export const NOTIFICATION_TEMPLATE_REPOSITORY = Symbol('NotificationTemplateRepository');
export const NOTIFICATION_LOG_STORE = Symbol('NotificationLogStore');
export const SUPPRESSION_LIST = Symbol('SuppressionList');
