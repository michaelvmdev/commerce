import { z } from 'zod';

/**
 * Avisos al personal (ADR 0005): cada backend los calcula sobre su estado actual; la bandeja del
 * backoffice une los de ambos y el ERP manda un resumen diario por correo. Esta es la forma común.
 */
export const STAFF_ALERT_SEVERITIES = ['critical', 'warning', 'info'] as const;
export type StaffAlertSeverity = (typeof STAFF_ALERT_SEVERITIES)[number];

/** Ejemplos que trae cada aviso (el resto se ve en la bandeja del módulo). */
export const STAFF_ALERT_ITEMS_LIMIT = 5;

export const staffAlertItemSchema = z.object({
  /** Id del documento (para el enlace en el backoffice). */
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  /** Fecha que importa: vencimiento o desde cuándo espera. */
  at: z.iso.datetime({ offset: true }).nullable(),
});

export const staffAlertSchema = z.object({
  code: z.string().regex(/^[a-z_]+\.[a-z_]+$/),
  system: z.enum(['erp', 'ecommerce']),
  severity: z.enum(STAFF_ALERT_SEVERITIES),
  /** Quién lo ve: el permiso con el que se atiende. */
  permission: z.string().regex(/^(erp|ecommerce):[a-z_]+\.[a-z_]+$/),
  title: z.string().min(1).max(160),
  count: z.int().positive(),
  /** La fecha más antigua entre todos (no solo los ejemplos). */
  oldestAt: z.iso.datetime({ offset: true }).nullable(),
  items: z.array(staffAlertItemSchema).max(STAFF_ALERT_ITEMS_LIMIT),
});

export type StaffAlertItem = z.infer<typeof staffAlertItemSchema>;
export type StaffAlert = z.infer<typeof staffAlertSchema>;

/**
 * Regla de un aviso: cada backend declara las suyas en su dominio y su consulta en el adaptador.
 * `personal` = depende de quién consulta (p. ej. las aprobaciones que le tocan por sus roles).
 */
export interface StaffAlertRule<Code extends string = string> {
  readonly code: Code;
  readonly severity: StaffAlertSeverity;
  readonly permission: string;
  readonly scope: 'shared' | 'personal';
  /** Título sin la cantidad, en singular y en plural: «3 » + plural. */
  readonly one: string;
  readonly many: string;
}

/** Lo que encontró la consulta de una regla. */
export interface StaffAlertFinding {
  readonly count: number;
  /** Fecha más antigua entre todos los casos (no solo los ejemplos). */
  readonly oldestAt: Date | null;
  readonly items: readonly { readonly id: string; readonly label: string; readonly at: Date | null }[];
}

export const NO_STAFF_ALERT_FINDING: StaffAlertFinding = { count: 0, oldestAt: null, items: [] };

export function staffAlertTitle(rule: Pick<StaffAlertRule, 'one' | 'many'>, count: number): string {
  return `${count} ${count === 1 ? rule.one : rule.many}`;
}

/** Arma el aviso (null si no hay nada que avisar). Los ejemplos se cortan a 5 y las etiquetas a 200. */
export function buildStaffAlert(
  system: StaffAlert['system'],
  rule: StaffAlertRule,
  finding: StaffAlertFinding,
): StaffAlert | null {
  if (finding.count <= 0) return null;
  return {
    code: rule.code,
    system,
    severity: rule.severity,
    permission: rule.permission,
    title: staffAlertTitle(rule, finding.count),
    count: finding.count,
    oldestAt: finding.oldestAt?.toISOString() ?? null,
    items: finding.items.slice(0, STAFF_ALERT_ITEMS_LIMIT).map((item) => ({
      id: item.id,
      label: item.label.slice(0, 200),
      at: item.at?.toISOString() ?? null,
    })),
  };
}

const SEVERITY_ORDER: Record<StaffAlertSeverity, number> = { critical: 0, warning: 1, info: 2 };

/** Más grave primero; a igual gravedad, lo más antiguo (sin fecha al final) y luego el código. */
export function sortStaffAlerts(alerts: readonly StaffAlert[]): StaffAlert[] {
  return [...alerts].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      compareDates(a.oldestAt, b.oldestAt) ||
      a.code.localeCompare(b.code),
  );
}

/** Los avisos que puede atender quien tiene estos permisos, ordenados. */
export function staffAlertsFor(alerts: readonly StaffAlert[], permissions: Iterable<string>): StaffAlert[] {
  const granted = new Set(permissions);
  return sortStaffAlerts(alerts.filter((alert) => granted.has(alert.permission)));
}

/** ¿Merece un correo? Solo lo crítico o lo que pide acción (`info` queda en la bandeja). */
export function staffAlertsNeedAttention(alerts: readonly StaffAlert[]): boolean {
  return alerts.some((alert) => alert.severity !== 'info');
}

function compareDates(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return Date.parse(a) - Date.parse(b);
}
