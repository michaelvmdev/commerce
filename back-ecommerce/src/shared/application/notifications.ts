/**
 * Puerto para enviar comunicaciones al cliente (doc 09 §7). Lo implementa el módulo
 * `notifications`: busca la plantilla (versión activa o la de fábrica), revisa la lista de
 * supresión, renderiza, envía y registra cada envío en `notification_log` con una clave
 * idempotente. **Nunca lanza**: un correo que falla no deshace la operación de negocio; queda
 * para reintento automático (salvo que lleve variables secretas).
 */
export interface NotificationRequest {
  /** Código de la plantilla (`order_confirmation`, `complaint_acknowledgment`…). */
  readonly template: string;
  readonly to: string;
  readonly customerId?: string | null;
  /**
   * Evento + plantilla + destinatario: el mismo evento reprocesado no envía dos veces.
   * Para un reenvío manual, una clave nueva.
   */
  readonly idempotencyKey: string;
  /** Qué lo originó (`complaint.filed` + id de la hoja…): queda en el registro. */
  readonly source?: { readonly type: string; readonly id: string | null };
  readonly variables: Readonly<Record<string, unknown>>;
  /**
   * Variables secretas (enlaces con token): no se guardan en el registro, así que el envío no
   * se reintenta ni se reenvía después (el cliente pide otro enlace).
   */
  readonly sensitive?: readonly string[];
  /** Marketing: el flujo o la campaña que lo envía (métricas e ingresos atribuidos). */
  readonly attribution?: { readonly flowEnrollmentId?: string; readonly campaignId?: string };
}

export type NotificationOutcomeStatus =
  /** Enviado ahora. */
  | 'sent'
  /** Ya existía un envío con esa clave: no se repite. */
  | 'duplicate'
  /** No se envió: dirección en la lista de supresión o plantilla desactivada. */
  | 'suppressed'
  /** Falló (proveedor caído, plantilla inexistente…): si se puede, se reintenta solo. */
  | 'failed';

export interface NotificationOutcome {
  readonly status: NotificationOutcomeStatus;
  readonly logId: string | null;
}

export interface Notifier {
  notify(request: NotificationRequest): Promise<NotificationOutcome>;
}

export const NOTIFIER = Symbol('Notifier');

/**
 * Evento interno (EventBus de `@nestjs/cqrs`): un envío salió **fuera de la petición que lo
 * originó** (reintento automático o reenvío manual desde el registro). Quien necesita anotar la
 * fecha de envío (p. ej. la constancia del reclamo) lo escucha; los envíos inmediatos se
 * informan en el `NotificationOutcome`.
 */
export class NotificationSentLater {
  constructor(
    readonly logId: string,
    readonly template: string,
    readonly source: { readonly type: string; readonly id: string | null } | null,
    readonly sentAt: Date,
  ) {}
}
