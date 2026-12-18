/**
 * Retención y purga de datos (doc 17 §3.10, Ley 29733: no guardar datos personales más de lo
 * necesario). Cada regla dice qué se hace con los registros más antiguos que su plazo: `delete`
 * los borra; `scrub` borra solo los datos personales y conserva el registro.
 * ⚠️ Plazos a validar con el abogado y el contador.
 *
 * Fuera de estas reglas, lo que se conserva por obligación legal o tributaria: pedidos de venta,
 * comprobantes, ledger de inventario, cuentas por cobrar, casos del Libro de Reclamaciones,
 * aprobaciones y la auditoría. Los datos de clientes se anonimizan con `CustomerAnonymized`.
 */

export type RetentionAction = 'delete' | 'scrub';

export interface RetentionRule<Code extends string = string> {
  readonly code: Code;
  readonly action: RetentionAction;
  /** Días que se conserva desde la fecha de referencia de la regla. */
  readonly keepDays: number;
  readonly description: string;
}

export const ERP_RETENTION_RULES = [
  {
    code: 'outbox_published',
    action: 'delete',
    keepDays: 30,
    description: 'Eventos de integración ya entregados a la tienda (sus datos llevan datos personales)',
  },
  {
    code: 'processed_events',
    action: 'delete',
    keepDays: 90,
    description: 'Ids de eventos recibidos de la tienda (deduplicación; la tienda no reintenta tanto tiempo)',
  },
  {
    code: 'user_login_attempts',
    action: 'delete',
    keepDays: 365,
    description: 'Intentos de inicio de sesión del personal (correo, IP y navegador)',
  },
  {
    code: 'user_refresh_tokens',
    action: 'delete',
    keepDays: 30,
    description: 'Sesiones del personal vencidas (desde su vencimiento)',
  },
  {
    code: 'idempotency_keys',
    action: 'delete',
    keepDays: 0,
    description: 'Claves de idempotencia vencidas',
  },
  {
    code: 'staff_alert_digests',
    action: 'delete',
    keepDays: 365,
    description: 'Registro de los resúmenes diarios de avisos enviados al personal',
  },
] as const satisfies readonly RetentionRule[];

export type ErpRetentionCode = (typeof ERP_RETENTION_RULES)[number]['code'];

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
