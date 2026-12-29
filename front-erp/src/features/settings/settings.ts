import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import type { LabelMap } from '@/lib/labels';

// ─── Empresa y parámetros con vigencia ─────────────────────────────────────────

export interface Company {
  readonly ruc: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
}

export type SettingKind = 'tax_parameter' | 'business_policy';

export interface Setting {
  readonly kind: SettingKind;
  readonly key: string;
  readonly value: unknown;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly notes: string | null;
}

export const SETTING_KIND: LabelMap = {
  tax_parameter: ['Parámetro tributario'],
  business_policy: ['Política', 'secondary'],
};

/** Nombre de las claves conocidas; las demás se muestran con su clave. */
const SETTING_NAMES: Record<string, string> = {
  igv_rate: 'Tasa del IGV',
  uit_pen: 'UIT',
  bancarizacion_pen: 'Bancarización (soles)',
  bancarizacion_usd: 'Bancarización (dólares)',
  igv_withholding_rate: 'Tasa de retención del IGV',
  igv_withholding_min_amount: 'Monto mínimo para retener el IGV',
  boleta_identification_threshold_pen: 'Boleta: monto desde el que se identifica al comprador',
  return_window_days: 'Plazo de devolución (días)',
  complaint_response_business_days: 'Plazo de respuesta de reclamos (días hábiles)',
  dunning_default_policy: 'Secuencia de cobranza por defecto',
  nps_min_days_between_surveys: 'Días mínimos entre encuestas',
  purchase_order_admin_threshold: 'OC que aprueba el administrador desde',
  stock_reservation_minutes: 'Duración de la reserva de stock (minutos)',
  detraction_min_amount: 'Monto mínimo para la detracción',
  perception_general_rate: 'Tasa general de percepción',
  pending_payment_expiry_minutes: 'Vencimiento del pedido sin pagar (minutos)',
  support_business_hours: 'Horario de atención de la tienda',
  support_sla_targets: 'Plazos de atención (SLA)',
  invoice_match_tolerance: 'Tolerancia del match de facturas',
  detraction_deposit_business_days: 'Plazo para depositar la detracción (días hábiles)',
  credit_overdue_grace_days: 'Gracia de vencidos para el crédito (días)',
  psp_settlement_days: 'Plazo de liquidación de la pasarela (días)',
  psp_deposit_days: 'Plazo de depósito de la pasarela (días)',
  pos_max_discount_percent: 'Descuento máximo en caja (%)',
  pos_cash_difference_tolerance_cents: 'Tolerancia del arqueo de caja (céntimos)',
};

export function settingName(key: string): string {
  return SETTING_NAMES[key] ?? key;
}

/** Valor legible: números y textos tal cual; objetos en JSON compacto. */
export function settingValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return JSON.stringify(value);
}

/** Pasada, vigente o futura respecto de `today` (fechas de Lima, ambas inclusivas). */
export function versionState(setting: Pick<Setting, 'validFrom' | 'validTo'>, today: string) {
  if (setting.validFrom > today) return 'future';
  if (setting.validTo !== null && setting.validTo < today) return 'past';
  return 'current';
}

export const VERSION_STATE: LabelMap = {
  past: ['Pasada', 'outline'],
  current: ['Vigente', 'success'],
  future: ['Programada', 'warning'],
};

export function settingHref(setting: Pick<Setting, 'kind' | 'key'>): string {
  return `/configuracion/parametros/${setting.kind}/${setting.key}`;
}

export function companyFields(company: Company | null): FieldSpec[] {
  return [
    {
      name: 'ruc',
      label: 'RUC',
      required: true,
      minLength: 11,
      maxLength: 11,
      defaultValue: company?.ruc,
      help: 'Empieza con 10 o 20',
    },
    {
      name: 'legalName',
      label: 'Razón social',
      required: true,
      minLength: 3,
      maxLength: 200,
      defaultValue: company?.legalName,
    },
    {
      name: 'tradeName',
      label: 'Nombre comercial',
      maxLength: 200,
      emptyAs: 'null',
      defaultValue: company?.tradeName,
    },
    {
      name: 'fiscalAddress',
      label: 'Domicilio fiscal',
      required: true,
      minLength: 5,
      maxLength: 250,
      wide: true,
      defaultValue: company?.fiscalAddress,
    },
    {
      name: 'email',
      label: 'Correo',
      kind: 'email',
      maxLength: 254,
      emptyAs: 'null',
      defaultValue: company?.email,
    },
    { name: 'phone', label: 'Teléfono', maxLength: 20, emptyAs: 'null', defaultValue: company?.phone },
    {
      name: 'website',
      label: 'Sitio web',
      maxLength: 200,
      emptyAs: 'null',
      placeholder: 'https://',
      defaultValue: company?.website,
    },
  ];
}

/**
 * Nueva versión de un parámetro: un número (o texto decimal) va como número; un objeto, como
 * JSON. Nunca retroactiva: rige desde hoy o después.
 */
export function settingVersionFields(today: string, current: Setting | null): FieldSpec[] {
  const structured = current !== null && typeof current.value === 'object' && current.value !== null;
  return [
    structured
      ? {
          name: 'value',
          label: 'Valor (JSON)',
          kind: 'json',
          required: true,
          defaultValue: current.value as Readonly<Record<string, unknown>>,
        }
      : {
          name: 'value',
          label: 'Valor',
          kind: 'number',
          required: true,
          defaultValue: current === null ? undefined : Number(current.value),
        },
    {
      name: 'validFrom',
      label: 'Rige desde',
      kind: 'date',
      required: true,
      defaultValue: today,
      help: 'Hoy o después',
    },
    {
      name: 'validTo',
      label: 'Hasta (opcional)',
      kind: 'date',
      emptyAs: 'omit',
      help: 'Último día, inclusivo',
    },
    {
      name: 'notes',
      label: 'Motivo',
      kind: 'textarea',
      required: true,
      minLength: 3,
      maxLength: 500,
      help: 'Queda en la auditoría',
    },
  ];
}

// ─── Políticas de aprobación ───────────────────────────────────────────────────

export interface ApprovalPolicy {
  readonly id: string;
  readonly documentType: string;
  readonly name: string;
  readonly conditions: {
    readonly minAmountCents?: number;
    readonly maxAmountCents?: number;
    readonly minDiscountPercent?: number;
  };
  readonly levels: readonly { readonly level: number; readonly roles: readonly string[] }[];
  readonly requires2fa: boolean;
  readonly priority: number;
  readonly isActive: boolean;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly version: number;
}

export function policyFields(
  documentTypes: readonly FieldOption[],
  roles: readonly FieldOption[],
  policy?: ApprovalPolicy,
): FieldSpec[] {
  const roleCodes = roles.map((role) => role.value).join(', ');
  return [
    ...(policy
      ? []
      : [
          {
            name: 'documentType',
            label: 'Documento',
            kind: 'select',
            required: true,
            options: documentTypes,
            help: 'Fijo después de crearla',
          } satisfies FieldSpec,
        ]),
    { name: 'name', label: 'Nombre', required: true, maxLength: 160, wide: true, defaultValue: policy?.name },
    {
      name: 'conditions.minAmountCents',
      label: 'Monto desde (incluido)',
      kind: 'money',
      defaultValue: policy?.conditions.minAmountCents,
    },
    {
      name: 'conditions.maxAmountCents',
      label: 'Monto hasta (incluido)',
      kind: 'money',
      defaultValue: policy?.conditions.maxAmountCents,
    },
    {
      name: 'conditions.minDiscountPercent',
      label: 'Descuento desde (%)',
      kind: 'number',
      min: 0,
      max: 100,
      defaultValue: policy?.conditions.minDiscountPercent,
    },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      required: true,
      min: -1000,
      max: 1000,
      defaultValue: policy?.priority ?? 0,
      help: 'Gana la de mayor prioridad que se cumple',
    },
    {
      name: 'levels',
      label: 'Niveles',
      kind: 'lines',
      required: true,
      minItems: 1,
      help: `Un decisor por nivel con alguno de sus roles, separados por comas (${roleCodes}).`,
      defaultValue: policy?.levels.map((level) => ({ level: level.level, roles: level.roles })) ?? [
        { level: 1, roles: [] },
      ],
      fields: [
        { name: 'level', label: 'Nivel', kind: 'integer', required: true, min: 1, max: 5 },
        { name: 'roles', label: 'Roles', kind: 'list', required: true },
      ],
    },
    {
      name: 'requires2fa',
      label: 'Exige verificación en dos pasos al decidir',
      kind: 'checkbox',
      defaultValue: policy?.requires2fa ?? false,
    },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: policy?.isActive ?? true },
    {
      name: 'validFrom',
      label: 'Vigente desde',
      kind: 'date',
      emptyAs: 'null',
      defaultValue: policy?.validFrom,
    },
    { name: 'validTo', label: 'Vigente hasta', kind: 'date', emptyAs: 'null', defaultValue: policy?.validTo },
  ];
}

// ─── Usuarios y roles ──────────────────────────────────────────────────────────

export type UserStatus = 'invited' | 'active' | 'suspended' | 'deactivated';

export interface StaffUserRow {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly status: UserStatus;
  readonly roles: readonly string[];
  readonly totpEnabled: boolean;
  readonly mustChangePassword: boolean;
  readonly lockedUntil: string | null;
  readonly lastLoginAt: string | null;
  readonly createdAt: string;
}

export interface StaffUserDetail extends StaffUserRow {
  readonly permissions: readonly string[];
  readonly activeSessions: number;
  readonly recentLogins: readonly {
    readonly at: string;
    readonly succeeded: boolean;
    readonly reason: string | null;
    readonly ip: string | null;
  }[];
}

export interface Role {
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly isSystem: boolean;
  readonly permissions: readonly { readonly code: string; readonly description: string | null }[];
  readonly userCount: number;
}

export const USER_STATUS: LabelMap = {
  invited: ['Invitado', 'warning'],
  active: ['Activo', 'success'],
  suspended: ['Suspendido', 'destructive'],
  deactivated: ['Dado de baja', 'outline'],
};

/** Motivos de `user_login_attempts`. */
export const LOGIN_REASON: Record<string, string> = {
  invalid_password: 'Contraseña incorrecta',
  totp_required: 'Pidió el código',
  invalid_totp: 'Código incorrecto',
  'iam.account_locked': 'Cuenta bloqueada',
  'iam.account_disabled': 'Cuenta deshabilitada',
};

export function roleOptions(roles: readonly Role[]): FieldOption[] {
  return roles.map((role) => ({ value: role.code, label: role.name }));
}

export function newUserFields(roles: readonly Role[]): FieldSpec[] {
  return [
    { name: 'fullName', label: 'Nombre completo', required: true, minLength: 2, maxLength: 160 },
    { name: 'email', label: 'Correo', kind: 'email', required: true, maxLength: 254 },
    {
      name: 'roles',
      label: 'Roles',
      kind: 'multiselect',
      options: roleOptions(roles),
      help: 'Los permisos son la unión de sus roles',
    },
  ];
}

export function assignRolesFields(roles: readonly Role[], current: readonly string[]): FieldSpec[] {
  return [
    {
      name: 'roles',
      label: 'Roles',
      kind: 'multiselect',
      options: roleOptions(roles),
      defaultValue: current,
    },
  ];
}

export const TEMPORARY_PASSWORD = {
  field: 'temporaryPassword',
  title: 'Contraseña temporal',
  description:
    'Entrégasela a la persona por un medio seguro: no se vuelve a mostrar. Al entrar deberá cambiarla (y activar la verificación en dos pasos si es administradora).',
} as const;

export function settingsTabs(active: 'company' | 'parameters' | 'policies'): Tab[] {
  return [
    { href: '/configuracion', label: 'Empresa', active: active === 'company' },
    { href: '/configuracion/parametros', label: 'Parámetros y políticas', active: active === 'parameters' },
    { href: '/configuracion/aprobaciones', label: 'Aprobaciones', active: active === 'policies' },
  ];
}

export function accessTabs(active: 'users' | 'roles'): Tab[] {
  return [
    { href: '/configuracion/usuarios', label: 'Usuarios', active: active === 'users' },
    { href: '/configuracion/usuarios/roles', label: 'Roles', active: active === 'roles' },
  ];
}
