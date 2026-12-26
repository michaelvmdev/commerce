/**
 * Retención y purga de datos (doc 17 §3.10, Ley 29733: no guardar datos personales más de lo
 * necesario). Cada regla dice qué se hace con los registros más antiguos que su plazo: `delete`
 * los borra; `scrub` borra solo los datos personales y conserva el registro.
 * ⚠️ Plazos a validar con el abogado y el contador.
 *
 * Fuera de estas reglas: los carritos de invitados (Cron de `cart`), las claves de idempotencia
 * (Cron de `orders`), y lo que se conserva por obligación legal o como evidencia: pedidos,
 * comprobantes, hojas del Libro de Reclamaciones y sus correos, consentimientos, solicitudes ARCO
 * y la auditoría.
 */

export type RetentionAction = 'delete' | 'scrub';

export interface RetentionRule<Code extends string = string> {
  readonly code: Code;
  readonly action: RetentionAction;
  /** Días que se conserva desde la fecha de referencia de la regla. */
  readonly keepDays: number;
  readonly description: string;
}

export const ECOMMERCE_RETENTION_RULES = [
  {
    code: 'outbox_published',
    action: 'delete',
    keepDays: 30,
    description: 'Eventos de integración ya entregados al ERP (sus datos llevan datos personales)',
  },
  {
    code: 'processed_events',
    action: 'delete',
    keepDays: 90,
    description: 'Ids de eventos recibidos del ERP (deduplicación; el ERP no reintenta tanto tiempo)',
  },
  {
    code: 'payment_webhook_events',
    action: 'delete',
    keepDays: 90,
    description: 'Webhooks de Culqi recibidos (cuerpo con datos del cargo y del cliente)',
  },
  {
    code: 'customer_login_attempts',
    action: 'delete',
    keepDays: 365,
    description: 'Intentos de inicio de sesión de clientes (correo, IP y navegador)',
  },
  {
    code: 'customer_refresh_tokens',
    action: 'delete',
    keepDays: 30,
    description: 'Sesiones de clientes vencidas (desde su vencimiento)',
  },
  {
    code: 'email_verifications',
    action: 'delete',
    keepDays: 30,
    description: 'Enlaces de verificación de correo vencidos (desde su vencimiento)',
  },
  {
    code: 'password_resets',
    action: 'delete',
    keepDays: 30,
    description: 'Enlaces de cambio de contraseña vencidos (desde su vencimiento)',
  },
  {
    code: 'payment_attempt_network',
    action: 'scrub',
    keepDays: 365,
    description: 'IP y navegador de los intentos de pago (el intento se conserva)',
  },
  {
    code: 'order_network',
    action: 'scrub',
    keepDays: 365,
    description: 'IP y navegador de los pedidos (el pedido se conserva)',
  },
  {
    code: 'notification_variables',
    action: 'scrub',
    keepDays: 90,
    description: 'Variables de los correos enviados (ya no se reenvían); salvo el Libro de Reclamaciones',
  },
  {
    code: 'notification_log',
    action: 'delete',
    keepDays: 730,
    description: 'Registro de correos enviados; salvo los del Libro de Reclamaciones',
  },
  {
    code: 'support_inbound_emails',
    action: 'delete',
    keepDays: 365,
    description: 'Correos recibidos por el buzón de soporte (el mensaje queda en el ticket)',
  },
] as const satisfies readonly RetentionRule[];

export type EcommerceRetentionCode = (typeof ECOMMERCE_RETENTION_RULES)[number]['code'];

/** Filas por sentencia y sentencias por regla en cada corrida (corridas cortas en Vercel). */
export const RETENTION_LIMITS = { batchSize: 1_000, maxBatchesPerRule: 20 } as const;

const DAY_MS = 86_400_000;

export function retentionCutoff(rule: Pick<RetentionRule, 'keepDays'>, now: Date): Date {
  return new Date(now.getTime() - rule.keepDays * DAY_MS);
}

export interface RetentionRuleOutcome {
  readonly code: string;
  readonly action: RetentionAction;
  readonly cutoff: string;
  readonly affected: number;
  /** false si se llegó al tope de la corrida y quedan registros para la siguiente. */
  readonly complete: boolean;
}

export interface RetentionRun {
  readonly id: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly affected: number;
  readonly complete: boolean;
  readonly rules: readonly RetentionRuleOutcome[];
}
