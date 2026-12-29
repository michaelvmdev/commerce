import type { FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import { type LabelMap, optionsOf } from '@/lib/labels';

// ─── Derechos ARCO (Ley 29733) ─────────────────────────────────────────────────

export interface DataRequestRow {
  readonly id: string;
  readonly customerId: string | null;
  readonly email: string;
  readonly type: string;
  readonly channel: string;
  readonly status: string;
  readonly dueOn: string;
  readonly overdue: boolean;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface DataRequest extends DataRequestRow {
  readonly details: string | null;
  readonly response: string | null;
  readonly handledByStaffId: string | null;
  readonly version: number;
}

export const DATA_REQUEST_TYPE: LabelMap = {
  access: ['Acceso'],
  rectification: ['Rectificación'],
  cancellation: ['Cancelación', 'destructive'],
  opposition: ['Oposición', 'warning'],
};

export const DATA_REQUEST_TYPES = ['access', 'rectification', 'cancellation', 'opposition'] as const;

export const DATA_REQUEST_STATUS: LabelMap = {
  received: ['Recibida', 'warning'],
  in_progress: ['En atención', 'secondary'],
  completed: ['Atendida', 'success'],
  rejected: ['Denegada', 'outline'],
};

export const DATA_REQUEST_STATUSES = ['received', 'in_progress', 'completed', 'rejected'] as const;

export const CHANNEL: LabelMap = {
  self_service: ['Desde su cuenta'],
  staff: ['Registrada por el personal'],
};

export const NEW_DATA_REQUEST_FIELDS: FieldSpec[] = [
  {
    name: 'type',
    label: 'Derecho',
    kind: 'select',
    required: true,
    options: optionsOf(DATA_REQUEST_TYPE),
  },
  { name: 'email', label: 'Correo del titular', kind: 'email', required: true },
  {
    name: 'details',
    label: 'Detalle',
    kind: 'textarea',
    maxLength: 2000,
    help: 'Canal por el que llegó y lo que pide; el plazo legal corre desde hoy',
  },
];

export function closeDataRequestFields(type: string, outcome: 'complete' | 'reject'): FieldSpec[] {
  return [
    {
      name: 'response',
      label: outcome === 'complete' ? 'Respuesta al titular' : 'Motivo',
      kind: 'textarea',
      required: true,
      maxLength: 4000,
      help:
        outcome === 'reject'
          ? 'Por ejemplo, identidad no verificada'
          : type === 'cancellation'
            ? 'Al atenderla se anonimiza al titular (se conserva lo fiscal)'
            : undefined,
    },
  ];
}

// ─── Segmentos ─────────────────────────────────────────────────────────────────

export interface SegmentRules {
  readonly match: 'all' | 'any';
  readonly conditions: readonly { readonly field: string; readonly op: string; readonly value: unknown }[];
}

export interface Segment {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly type: 'static' | 'dynamic';
  readonly rules: SegmentRules | null;
  readonly isActive: boolean;
  readonly membersCount: number;
  readonly lastComputedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}

export interface SegmentMember {
  readonly customerId: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly addedAt: string;
  readonly addedBy: string | null;
  readonly rfmSegment: string | null;
  readonly ordersCount: number;
  readonly totalSpentCents: number;
  readonly lastOrderAt: string | null;
}

export interface RfmOverview {
  readonly computedAt: string | null;
  readonly ranked: number;
  readonly segments: readonly {
    readonly segment: string;
    readonly name: string;
    readonly action: string;
    readonly customers: number;
    readonly totalSpentCents: number;
  }[];
}

export const SEGMENT_TYPE: LabelMap = {
  static: ['Estático', 'outline'],
  dynamic: ['Dinámico', 'secondary'],
};

/** Campos de las reglas (`segments/domain/segment.ts`). */
export const SEGMENT_FIELD: Record<string, string> = {
  orders_count: 'Pedidos pagados',
  orders_last_365_days: 'Pedidos de los últimos 365 días',
  total_spent_cents: 'Gasto total',
  spent_last_365_days_cents: 'Gasto de los últimos 365 días',
  average_order_value_cents: 'Ticket promedio',
  returns_count: 'Devoluciones',
  days_since_last_order: 'Días desde la última compra',
  days_since_first_order: 'Días desde la primera compra',
  days_since_registration: 'Días desde el registro',
  nps_last_score: 'Último puntaje NPS',
  loyalty_points: 'Saldo de puntos',
  rfm_segment: 'Segmento RFM',
  customer_type: 'Tipo de cliente',
  marketing_email_consent: 'Acepta correos de marketing',
};

const OPERATOR: Record<string, string> = {
  gte: '≥',
  lte: '≤',
  eq: '=',
  in: 'es',
  not_in: 'no es',
};

/** «Gasto total ≥ S/ 500.00»: los campos en céntimos se muestran en soles. */
export function describeCondition(
  condition: SegmentRules['conditions'][number],
  money: (cents: number) => string,
  rfmNames: ReadonlyMap<string, string> = new Map(),
): string {
  const field = SEGMENT_FIELD[condition.field] ?? condition.field;
  const operator = OPERATOR[condition.op] ?? condition.op;
  const { value } = condition;
  let shown: string;
  if (Array.isArray(value))
    shown = value.map((item) => rfmNames.get(String(item)) ?? String(item)).join(' o ');
  else if (typeof value === 'boolean') shown = value ? 'sí' : 'no';
  else if (typeof value === 'number' && condition.field.endsWith('_cents')) shown = money(value);
  else shown = String(value);
  return `${field} ${operator} ${shown}`;
}

export function describeRules(
  rules: SegmentRules | null,
  money: (cents: number) => string,
  rfmNames?: ReadonlyMap<string, string>,
): string {
  if (rules === null || rules.conditions.length === 0) return 'Sin reglas';
  return rules.conditions
    .map((condition) => describeCondition(condition, money, rfmNames))
    .join(rules.match === 'all' ? ' y ' : ' o ');
}

const RULES_EXAMPLE: SegmentRules = {
  match: 'all',
  conditions: [
    { field: 'orders_count', op: 'gte', value: 2 },
    { field: 'days_since_last_order', op: 'lte', value: 90 },
  ],
};

const RULES_HELP =
  'match `all` o `any`; cada condición con field, op (gte, lte, eq para números; in o not_in con una lista para ' +
  '`rfm_segment` y `customer_type` —person, company—; eq true/false para `marketing_email_consent`). ' +
  'Los montos van en céntimos. Solo entran clientes con el consentimiento de perfilamiento.';

export function segmentFields(segment?: Segment): FieldSpec[] {
  const creating = segment === undefined;
  return [
    ...(creating
      ? ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 60,
            placeholder: 'compradores_frecuentes',
            help: 'Minúsculas, números y "_"; no cambia',
          },
          {
            name: 'type',
            label: 'Tipo',
            kind: 'select',
            required: true,
            options: [
              { value: 'dynamic', label: 'Dinámico (por reglas, se recalcula cada noche)' },
              { value: 'static', label: 'Estático (lista de correos)' },
            ],
            defaultValue: 'dynamic',
          },
        ] satisfies FieldSpec[])
      : []),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: segment?.name },
    {
      name: 'description',
      label: 'Descripción',
      kind: 'textarea',
      maxLength: 500,
      emptyAs: 'null',
      defaultValue: segment?.description,
    },
    ...(creating || segment.type === 'dynamic'
      ? ([
          {
            name: 'rules',
            label: 'Reglas (JSON, solo dinámicos)',
            kind: 'json',
            wide: true,
            emptyAs: 'null',
            defaultValue: (segment?.rules ?? RULES_EXAMPLE) as unknown as Readonly<Record<string, unknown>>,
            help: RULES_HELP,
          },
        ] satisfies FieldSpec[])
      : []),
    ...(creating
      ? []
      : ([
          { name: 'isActive', label: 'Activo', kind: 'checkbox', defaultValue: segment.isActive },
        ] satisfies FieldSpec[])),
  ];
}

export function previewFields(rules: SegmentRules | null): FieldSpec[] {
  return [
    {
      name: 'rules',
      label: 'Reglas (JSON)',
      kind: 'json',
      required: true,
      wide: true,
      defaultValue: (rules ?? RULES_EXAMPLE) as unknown as Readonly<Record<string, unknown>>,
      help: RULES_HELP,
    },
  ];
}

export const ADD_MEMBERS_FIELDS: FieldSpec[] = [
  {
    name: 'emails',
    label: 'Correos',
    kind: 'list',
    required: true,
    wide: true,
    help: 'Uno por línea o separados por comas; solo clientes con cuenta activa',
  },
];

// ─── Puntos ────────────────────────────────────────────────────────────────────

export interface LoyaltyProgram {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly pointsPerSol: string;
  readonly centsPerHundredPoints: number;
  readonly minRedeemPoints: number;
  readonly maxRedeemPercent: number;
  readonly expirationMonths: number | null;
  readonly redemptionPoints: readonly number[];
  readonly couponValidDays: number;
  readonly startedAt: string | null;
  readonly version: number;
  readonly options: readonly {
    readonly points: number;
    readonly valueCents: number;
    readonly minimumSubtotalCents: number;
  }[];
}

export interface LoyaltyAccountRow {
  readonly customerId: string;
  readonly email: string;
  readonly name: string;
  readonly balance: number;
  readonly status: string;
  readonly updatedAt: string;
}

export interface LoyaltyAccount {
  readonly customer: { readonly customerId: string; readonly email: string; readonly name: string };
  readonly status: string;
  readonly balance: number;
  readonly spendable: number;
  readonly pending: {
    readonly points: number;
    readonly orders: readonly {
      readonly orderId: string;
      readonly orderNumber: string;
      readonly points: number;
      readonly paidAt: string;
    }[];
  };
  readonly expiringSoon: readonly { readonly points: number; readonly expiresAt: string }[];
  readonly coupons: readonly {
    readonly id: string;
    readonly code: string;
    readonly points: number;
    readonly valueCents: number;
    readonly status: string;
    readonly createdAt: string;
    readonly expiresAt: string;
  }[];
}

export interface LoyaltyTransaction {
  readonly id: string;
  readonly type: string;
  readonly points: number;
  readonly balanceAfter: number;
  readonly reason: string | null;
  readonly orderNumber: string | null;
  readonly couponCode: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly createdByType: string;
}

export interface LoyaltyLiability {
  readonly byType: Readonly<Record<string, number>>;
  readonly outstandingPoints: number;
  readonly outstandingCents: number;
  readonly debtPoints: number;
  readonly accounts: number;
  readonly openCouponPoints: number;
  readonly openCouponCents: number;
  readonly centsPerHundredPoints: number;
}

export const ACCOUNT_STATUS: LabelMap = {
  active: ['Activa', 'success'],
  frozen: ['Congelada', 'warning'],
  closed: ['Cerrada', 'outline'],
  expired: ['Vencida', 'outline'],
};

export const TRANSACTION_TYPE: LabelMap = {
  earn: ['Ganados', 'success'],
  bonus: ['Bono', 'success'],
  redeem: ['Canje', 'secondary'],
  refund: ['Devueltos', 'secondary'],
  revert: ['Revertidos', 'warning'],
  expire: ['Vencidos', 'outline'],
  adjust: ['Ajuste', 'outline'],
};

export const TRANSACTION_TYPES = Object.keys(TRANSACTION_TYPE);

export const COUPON_STATUS: LabelMap = {
  available: ['Disponible', 'success'],
  reserved: ['Reservado', 'warning'],
  used: ['Usado', 'secondary'],
  expired: ['Vencido', 'outline'],
  cancelled: ['Anulado', 'outline'],
};

export function programFields(program: LoyaltyProgram): FieldSpec[] {
  return [
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: program.name },
    {
      name: 'isActive',
      label: 'Activo',
      kind: 'checkbox',
      defaultValue: program.isActive,
      help:
        program.startedAt === null
          ? 'Activarlo por primera vez fija desde cuándo se ganan puntos'
          : undefined,
    },
    {
      name: 'pointsPerSol',
      label: 'Puntos por S/ 1 pagado',
      required: true,
      defaultValue: program.pointsPerSol,
      help: 'Decimal con punto (p. ej. 1 o 0.5); solo productos, sin envío',
    },
    {
      name: 'centsPerHundredPoints',
      label: 'Valor de 100 puntos (céntimos)',
      kind: 'integer',
      required: true,
      min: 1,
      defaultValue: program.centsPerHundredPoints,
    },
    {
      name: 'minRedeemPoints',
      label: 'Canje mínimo (puntos)',
      kind: 'integer',
      required: true,
      min: 1,
      defaultValue: program.minRedeemPoints,
    },
    {
      name: 'maxRedeemPercent',
      label: 'Tope del cupón (% del pedido)',
      kind: 'integer',
      required: true,
      min: 1,
      max: 100,
      defaultValue: program.maxRedeemPercent,
    },
    {
      name: 'expirationMonths',
      label: 'Vencen a los (meses)',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: program.expirationMonths,
      help: 'Vacío: no vencen',
    },
    {
      name: 'redemptionPoints',
      label: 'Opciones de canje (puntos)',
      kind: 'list',
      listOf: 'integer',
      required: true,
      defaultValue: program.redemptionPoints.map(String),
      help: 'Una por línea o separadas por comas',
    },
    {
      name: 'couponValidDays',
      label: 'Días de validez del cupón',
      kind: 'integer',
      required: true,
      min: 1,
      defaultValue: program.couponValidDays,
    },
  ];
}

export const ADJUST_FIELDS: FieldSpec[] = [
  {
    name: 'points',
    label: 'Puntos',
    kind: 'integer',
    required: true,
    help: 'Negativo para restar; nunca deja la cuenta debajo de cero',
  },
  { name: 'reason', label: 'Motivo', kind: 'textarea', required: true, maxLength: 500 },
];

export function customersTabs(
  active: 'requests' | 'segments' | 'rfm' | 'loyalty' | 'accounts',
  permissions: readonly string[],
): Tab[] {
  const tabs: (Tab & { readonly permission: string })[] = [
    {
      href: '/tienda/clientes/solicitudes',
      label: 'Solicitudes ARCO',
      active: active === 'requests',
      permission: 'ecommerce:customers.data_requests',
    },
    {
      href: '/tienda/clientes/segmentos',
      label: 'Segmentos',
      active: active === 'segments',
      permission: 'ecommerce:customers.read',
    },
    {
      href: '/tienda/clientes/rfm',
      label: 'RFM',
      active: active === 'rfm',
      permission: 'ecommerce:customers.read',
    },
    {
      href: '/tienda/clientes/puntos',
      label: 'Programa de puntos',
      active: active === 'loyalty',
      permission: 'ecommerce:loyalty.manage',
    },
    {
      href: '/tienda/clientes/puntos/cuentas',
      label: 'Cuentas de puntos',
      active: active === 'accounts',
      permission: 'ecommerce:loyalty.manage',
    },
  ];
  return tabs
    .filter((tab) => permissions.includes(tab.permission))
    .map(({ href, label, active: isActive }) => ({ href, label, active: isActive }));
}
