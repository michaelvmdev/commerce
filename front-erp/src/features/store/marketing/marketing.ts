import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import { type LabelMap, optionsOf } from '@/lib/labels';

// ─── Plantillas y envíos (notifications) ───────────────────────────────────────

export interface TemplateRow {
  readonly code: string;
  readonly name: string;
  readonly channel: string;
  readonly category: 'transactional' | 'marketing';
  readonly isActive: boolean;
  readonly mandatory: boolean;
  readonly activeVersionNumber: number | null;
  readonly contentSource: 'version' | 'builtin' | 'none';
  readonly versionsCount: number;
}

export interface TemplateContent {
  readonly subject: string;
  readonly bodyHtml: string;
  readonly bodyText: string;
}

export interface TemplateDetail extends TemplateRow {
  readonly description: string | null;
  readonly requiredVariables: readonly string[];
  readonly sampleVariables: Readonly<Record<string, unknown>>;
  readonly current: TemplateContent | null;
  readonly builtin: TemplateContent | null;
  readonly versions: readonly (TemplateContent & {
    readonly id: string;
    readonly versionNumber: number;
    readonly createdAt: string;
  })[];
}

export interface NotificationLog {
  readonly id: string;
  readonly template: string | null;
  readonly channel: string;
  readonly category: string;
  readonly recipient: string;
  readonly customerId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly status: string;
  readonly suppressedReason: string | null;
  readonly subject: string | null;
  readonly error: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: string | null;
  readonly resendable: boolean;
  readonly provider: string | null;
  readonly providerMessageId: string | null;
  readonly queuedAt: string;
  readonly sentAt: string | null;
  readonly deliveredAt: string | null;
  readonly openedAt: string | null;
  readonly clickedAt: string | null;
  readonly bouncedAt: string | null;
  readonly variables?: Readonly<Record<string, unknown>> | null;
}

export interface Suppression {
  readonly id: string;
  readonly channel: string;
  readonly address: string;
  readonly reason: string;
  readonly createdAt: string;
}

export const CATEGORY: LabelMap = {
  transactional: ['Transaccional', 'outline'],
  marketing: ['Marketing', 'secondary'],
};

export const CONTENT_SOURCE: LabelMap = {
  version: ['Versión propia', 'success'],
  builtin: ['De fábrica', 'outline'],
  none: ['Sin contenido', 'destructive'],
};

export const SEND_STATUS: LabelMap = {
  queued: ['En cola', 'warning'],
  suppressed: ['Suprimido', 'outline'],
  sent: ['Enviado', 'secondary'],
  delivered: ['Entregado', 'success'],
  opened: ['Abierto', 'success'],
  clicked: ['Clic', 'success'],
  bounced: ['Rebotado', 'destructive'],
  complained: ['Spam', 'destructive'],
  failed: ['Falló', 'destructive'],
};

export const SEND_STATUSES = Object.keys(SEND_STATUS);

export const SUPPRESSION_REASON: LabelMap = {
  hard_bounce: ['Rebote duro', 'destructive'],
  spam_complaint: ['Queja de spam', 'destructive'],
  unsubscribed: ['Baja', 'outline'],
  manual: ['Manual', 'outline'],
};

export const SUPPRESSION_REASONS = Object.keys(SUPPRESSION_REASON);

export function templateVersionFields(template: TemplateDetail): FieldSpec[] {
  const base = template.current ?? template.builtin;
  return [
    { name: 'subject', label: 'Asunto', required: true, maxLength: 200, defaultValue: base?.subject },
    {
      name: 'bodyHtml',
      label: 'HTML',
      kind: 'textarea',
      required: true,
      wide: true,
      defaultValue: base?.bodyHtml,
      help: variablesHelp(template.requiredVariables),
    },
    {
      name: 'bodyText',
      label: 'Texto plano',
      kind: 'textarea',
      required: true,
      wide: true,
      defaultValue: base?.bodyText,
    },
    { name: 'activate', label: 'Activarla al guardar', kind: 'checkbox', defaultValue: true },
  ];
}

export function variablesHelp(variables: readonly string[]): string {
  return variables.length === 0
    ? 'Variables con {{nombre}}'
    : `Debe usar ${variables.map((name) => `{{${name}}}`).join(', ')} en el HTML y en el texto`;
}

export const SUPPRESSION_FIELDS: FieldSpec[] = [
  { name: 'address', label: 'Correo', kind: 'email', required: true },
  {
    name: 'reason',
    label: 'Motivo',
    kind: 'select',
    options: [
      { value: 'manual', label: 'Manual' },
      { value: 'unsubscribed', label: 'Pidió la baja' },
    ],
    defaultValue: 'manual',
  },
];

// ─── Marketing ─────────────────────────────────────────────────────────────────

export interface FlowStep {
  readonly position: number;
  readonly delayMinutes: number;
  readonly templateCode: string;
  readonly couponPromotionId: string | null;
  readonly couponValidDays: number | null;
}

export interface SendStats {
  readonly sent: number;
  readonly delivered: number;
  readonly opened: number;
  readonly clicked: number;
  readonly bounced: number;
  readonly complained: number;
  readonly suppressed: number;
  readonly failed: number;
  readonly attributedOrders: number;
  readonly attributedRevenueCents: number;
}

export interface Flow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly trigger: string;
  readonly priority: number;
  readonly topic: string;
  readonly segmentId: string | null;
  readonly inactivityDays: number | null;
  readonly isActive: boolean;
  readonly activatedAt: string | null;
  readonly version: number;
  readonly steps: readonly FlowStep[];
  readonly enrollments: { readonly active: number; readonly completed: number; readonly exited: number };
  readonly updatedAt: string;
}

export interface FlowDetail extends Flow {
  readonly exitReasons: Readonly<Record<string, number>>;
  readonly stats: SendStats;
}

export interface CampaignRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly topic: string;
  readonly segmentId: string | null;
  readonly segmentName: string | null;
  readonly status: string;
  readonly scheduledAt: string | null;
  readonly startedAt: string | null;
  readonly sentAt: string | null;
  readonly cancelledAt: string | null;
  readonly recipientsCount: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface Campaign extends CampaignRow {
  readonly content: TemplateContent;
  readonly templateCode: string;
  readonly recipients: { readonly pending: number; readonly sent: number; readonly skipped: number };
  readonly skipReasons: Readonly<Record<string, number>>;
  readonly stats: SendStats;
}

export interface MarketingSettings {
  readonly weeklyCap: number;
  readonly version: number;
  readonly updatedAt: string;
}

export const TRIGGER: LabelMap = {
  welcome: ['Bienvenida'],
  cart_abandoned: ['Carrito abandonado'],
  win_back: ['Recuperar inactivos'],
  post_purchase: ['Poscompra'],
};

export const TOPIC: LabelMap = {
  offers: ['Ofertas'],
  news: ['Novedades'],
  recommendations: ['Recomendaciones'],
};

export const CAMPAIGN_STATUS: LabelMap = {
  draft: ['Borrador', 'outline'],
  scheduled: ['Programada', 'warning'],
  sending: ['Enviando', 'secondary'],
  sent: ['Enviada', 'success'],
  cancelled: ['Cancelada', 'outline'],
};

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] as const;

/** «2 días 3 h» para la espera de un paso (viene en minutos). */
export function delayText(minutes: number): string {
  if (minutes === 0) return 'Al instante';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days > 0 && `${days} d`, hours > 0 && `${hours} h`, rest > 0 && `${rest} min`]
    .filter(Boolean)
    .join(' ');
}

/** Tasa de apertura y de clics sobre lo entregado (o enviado, si el proveedor no informa entregas). */
export function engagement(stats: SendStats): {
  readonly openRate: number | null;
  readonly clickRate: number | null;
} {
  const base = stats.delivered > 0 ? stats.delivered : stats.sent;
  if (base === 0) return { openRate: null, clickRate: null };
  const percent = (value: number) => Math.round((value / base) * 1000) / 10;
  return { openRate: percent(stats.opened), clickRate: percent(stats.clicked) };
}

export interface MarketingOptions {
  readonly templates: readonly FieldOption[];
  readonly coupons: readonly FieldOption[];
  readonly segments: readonly FieldOption[];
}

export function flowFields(options: MarketingOptions, flow?: Flow): FieldSpec[] {
  return [
    ...(flow
      ? []
      : ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 60,
            placeholder: 'bienvenida',
            help: 'Minúsculas, números y "_"; no cambia',
          },
          {
            name: 'trigger',
            label: 'Disparador',
            kind: 'select',
            required: true,
            options: optionsOf(TRIGGER),
            help: 'No cambia después',
          },
        ] satisfies FieldSpec[])),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: flow?.name },
    {
      name: 'topic',
      label: 'Tema',
      kind: 'select',
      options: optionsOf(TOPIC),
      defaultValue: flow?.topic ?? 'offers',
      help: 'El cliente elige los temas que recibe en su centro de preferencias',
    },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      defaultValue: flow?.priority ?? 0,
      help: 'Si dos flujos compiten por el mismo cliente, va el de mayor prioridad',
    },
    {
      name: 'segmentId',
      label: 'Solo un segmento',
      kind: 'select',
      options: options.segments,
      emptyAs: 'null',
      defaultValue: flow?.segmentId,
    },
    {
      name: 'inactivityDays',
      label: 'Días sin comprar (recuperar inactivos)',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: flow?.inactivityDays,
    },
    {
      name: 'steps',
      label: 'Pasos',
      kind: 'lines',
      required: true,
      minItems: 1,
      wide: true,
      defaultValue: flow?.steps.map((step) => ({ ...step })),
      fields: [
        {
          name: 'delayMinutes',
          label: 'Espera (min)',
          kind: 'integer',
          required: true,
          min: 0,
          help: 'Desde el paso anterior (1 día = 1440)',
        },
        {
          name: 'templateCode',
          label: 'Plantilla',
          kind: 'select',
          required: true,
          options: options.templates,
        },
        {
          name: 'couponPromotionId',
          label: 'Cupón personal de',
          kind: 'select',
          options: options.coupons,
          emptyAs: 'null',
        },
        { name: 'couponValidDays', label: 'Cupón vale (días)', kind: 'integer', min: 1, emptyAs: 'null' },
      ],
    },
    ...(flow
      ? ([
          {
            name: 'isActive',
            label: 'Activo',
            kind: 'checkbox',
            defaultValue: flow.isActive,
            help: 'Activar inscribe desde ahora; no toma a quienes llegaron antes',
          },
        ] satisfies FieldSpec[])
      : []),
  ];
}

export function campaignFields(options: MarketingOptions, campaign?: Campaign): FieldSpec[] {
  return [
    ...(campaign
      ? []
      : ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 60,
            placeholder: 'cyber_2027',
            help: 'Minúsculas, números y "_"; su plantilla será campaign_<código>',
          },
        ] satisfies FieldSpec[])),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: campaign?.name },
    {
      name: 'topic',
      label: 'Tema',
      kind: 'select',
      options: optionsOf(TOPIC),
      defaultValue: campaign?.topic ?? 'offers',
    },
    {
      name: 'segmentId',
      label: 'Segmento',
      kind: 'select',
      options: options.segments,
      emptyAs: 'null',
      defaultValue: campaign?.segmentId,
      help: 'Vacío: todos los suscritos al tema',
    },
    {
      name: 'content.subject',
      label: 'Asunto',
      required: true,
      maxLength: 200,
      defaultValue: campaign?.content.subject,
    },
    {
      name: 'content.bodyHtml',
      label: 'HTML',
      kind: 'textarea',
      required: true,
      wide: true,
      defaultValue: campaign?.content.bodyHtml,
      help: 'Debe incluir {{unsubscribeUrl}} (baja en un clic)',
    },
    {
      name: 'content.bodyText',
      label: 'Texto plano',
      kind: 'textarea',
      required: true,
      wide: true,
      defaultValue: campaign?.content.bodyText,
      help: 'También con {{unsubscribeUrl}}',
    },
  ];
}

export const SCHEDULE_FIELDS: FieldSpec[] = [
  {
    name: 'scheduledAt',
    label: 'Enviar el',
    kind: 'datetime',
    emptyAs: 'null',
    help: 'Vacío: en la próxima corrida (cada 15 min)',
  },
];

export function marketingTabs(
  active: 'flows' | 'campaigns' | 'templates' | 'log' | 'suppressions',
  permissions: readonly string[],
): Tab[] {
  const marketing = permissions.includes('ecommerce:marketing.write');
  const notifications = permissions.includes('ecommerce:notifications.manage');
  return [
    ...(marketing
      ? [
          { href: '/tienda/marketing', label: 'Flujos', active: active === 'flows' },
          { href: '/tienda/marketing/campanas', label: 'Campañas', active: active === 'campaigns' },
        ]
      : []),
    ...(notifications
      ? [
          { href: '/tienda/marketing/plantillas', label: 'Plantillas', active: active === 'templates' },
          { href: '/tienda/marketing/envios', label: 'Envíos', active: active === 'log' },
          { href: '/tienda/marketing/supresiones', label: 'Supresiones', active: active === 'suppressions' },
        ]
      : []),
  ];
}
