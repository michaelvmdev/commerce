import type { StaffAlertDto } from '@/generated/erp/model';

/** Avisos del ERP y de la tienda juntos (ADR 0005): más graves primero y, a igual gravedad, lo más antiguo. */
export interface StaffAlert {
  readonly code: string;
  readonly system: 'erp' | 'ecommerce';
  readonly severity: 'critical' | 'warning' | 'info';
  readonly title: string;
  readonly count: number;
  readonly oldestAt: string | null;
  readonly items: readonly { readonly id: string; readonly label: string; readonly at: string | null }[];
}

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;

function dateOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** El Swagger tipa las fechas nulas como objeto: aquí se normalizan a texto o null. */
export function toStaffAlert(alert: StaffAlertDto): StaffAlert {
  return {
    code: alert.code,
    system: alert.system,
    severity: alert.severity,
    title: alert.title,
    count: alert.count,
    oldestAt: dateOf(alert.oldestAt),
    items: alert.items.map((item) => ({ id: item.id, label: item.label, at: dateOf(item.at) })),
  };
}

export function mergeAlerts(...lists: readonly (readonly StaffAlert[])[]): StaffAlert[] {
  return lists.flat().sort((a, b) => {
    const bySeverity = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (bySeverity !== 0) return bySeverity;
    if (a.oldestAt === b.oldestAt) return a.code.localeCompare(b.code);
    if (a.oldestAt === null) return 1;
    if (b.oldestAt === null) return -1;
    return a.oldestAt.localeCompare(b.oldestAt);
  });
}

/** Pantalla donde se atiende el aviso, si ya existe en el backoffice. */
export function alertHref(alert: Pick<StaffAlert, 'code' | 'system'>): string | null {
  if (alert.system === 'erp' && alert.code === 'approvals.to_decide') return '/aprobaciones';
  return null;
}

export const SEVERITY_LABELS: Record<StaffAlert['severity'], string> = {
  critical: 'Crítico',
  warning: 'Atención',
  info: 'Informativo',
};

export const SYSTEM_LABELS: Record<StaffAlert['system'], string> = { erp: 'ERP', ecommerce: 'Tienda' };
