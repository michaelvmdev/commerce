import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import { type LabelMap, labelOf } from '@/lib/labels';

export type SlaState = 'on_time' | 'due_soon' | 'overdue' | 'met' | 'missed' | 'paused';

export interface Sla {
  readonly dueAt: string;
  readonly state: SlaState;
}

export interface TicketRow {
  readonly id: string;
  readonly code: string;
  readonly channel: string;
  readonly status: string;
  readonly category: string;
  readonly priority: string;
  readonly subject: string;
  readonly requesterName: string;
  readonly requesterEmail: string;
  readonly customerId: string | null;
  readonly orderNumber: number | null;
  readonly assigneeName: string | null;
  readonly assigneeStaffId: string | null;
  readonly firstResponse: Sla;
  readonly resolution: Sla;
  readonly lastCustomerMessageAt: string | null;
  readonly lastStaffMessageAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TicketEvent {
  readonly type: 'status' | 'priority' | 'category' | 'assignee';
  readonly from: string | null;
  readonly to: string | null;
}

export interface TicketMessage {
  readonly id: string;
  readonly kind: 'message' | 'note' | 'event';
  readonly authorKind: 'customer' | 'staff' | 'system';
  readonly authorName: string;
  readonly staffId: string | null;
  readonly channel: string;
  readonly body: string;
  readonly event: TicketEvent | null;
  readonly emailStatus: 'sent' | 'duplicate' | 'suppressed' | 'failed' | null;
  readonly redacted: boolean;
  readonly createdAt: string;
}

export interface Ticket {
  readonly id: string;
  readonly code: string;
  readonly channel: string;
  readonly status: string;
  readonly category: string;
  readonly priority: string;
  readonly subject: string;
  readonly requester: { readonly customerId: string | null; readonly name: string; readonly email: string };
  readonly assigneeStaffId: string | null;
  readonly assigneeName: string | null;
  readonly createdByStaffId: string | null;
  readonly previousTicketId: string | null;
  readonly firstResponse: Sla;
  readonly resolution: Sla;
  readonly firstRespondedAt: string | null;
  readonly pausedMinutes: number;
  readonly solvedAt: string | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
  readonly version: number;
  readonly messages: readonly TicketMessage[];
  readonly order: {
    readonly id: string;
    readonly number: number;
    readonly status: string;
    readonly paymentStatus: string;
    readonly fulfillmentStatus: string;
    readonly totalCents: number;
    readonly placedAt: string;
  } | null;
  readonly related: readonly {
    readonly id: string;
    readonly code: string;
    readonly subject: string;
    readonly status: string;
    readonly createdAt: string;
  }[];
}

export interface SupportMetrics {
  readonly month: string;
  readonly created: number;
  readonly solved: number;
  readonly firstResponded: number;
  readonly firstResponseOnTimePercent: number | null;
  readonly resolutionOnTimePercent: number | null;
  readonly medianFirstResponseMinutes: number | null;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly byChannel: Readonly<Record<string, number>>;
}

export const TICKET_STATUS: LabelMap = {
  open: ['Abierto', 'warning'],
  pending: ['Esperando al cliente', 'secondary'],
  solved: ['Resuelto', 'success'],
  closed: ['Cerrado', 'outline'],
};

export const PRIORITY: LabelMap = {
  low: ['Baja', 'outline'],
  normal: ['Normal', 'secondary'],
  high: ['Alta', 'warning'],
  urgent: ['Urgente', 'destructive'],
};

export const CATEGORY: LabelMap = {
  order_status: ['Estado del pedido'],
  shipping: ['Envío'],
  returns: ['Devoluciones'],
  payments: ['Pagos'],
  product: ['Producto'],
  invoice: ['Comprobante'],
  account: ['Cuenta'],
  other: ['Otro'],
};

export const CHANNEL: LabelMap = {
  web: ['Web'],
  email: ['Correo'],
  whatsapp: ['WhatsApp'],
  phone: ['Teléfono'],
  backoffice: ['Backoffice'],
  system: ['Sistema'],
};

export const SLA_STATE: LabelMap = {
  on_time: ['En plazo', 'success'],
  due_soon: ['Por vencer', 'warning'],
  overdue: ['Vencido', 'destructive'],
  met: ['Cumplido', 'success'],
  missed: ['Incumplido', 'destructive'],
  paused: ['En pausa', 'outline'],
};

export const EMAIL_STATUS: LabelMap = {
  sent: ['Correo enviado', 'success'],
  duplicate: ['Correo ya enviado', 'outline'],
  suppressed: ['Correo suprimido', 'warning'],
  failed: ['Correo fallido', 'destructive'],
};

const optionsOf = (map: LabelMap, values: readonly string[]): FieldOption[] =>
  values.map((value) => ({ value, label: labelOf(map, value) }));

export const CATEGORIES = Object.keys(CATEGORY);
export const PRIORITIES = Object.keys(PRIORITY);

const EVENT_FIELD: Record<TicketEvent['type'], [string, LabelMap | null]> = {
  status: ['Estado', TICKET_STATUS],
  priority: ['Prioridad', PRIORITY],
  category: ['Tema', CATEGORY],
  assignee: ['Responsable', null],
};

/** «Estado: Abierto → Resuelto» de un cambio en la conversación. */
export function eventText(event: TicketEvent): string {
  const [label, map] = EVENT_FIELD[event.type] ?? [event.type, null];
  const show = (value: string | null) => (value === null ? 'nadie' : map ? labelOf(map, value) : value);
  return `${label}: ${show(event.from)} → ${show(event.to)}`;
}

/** Minutos → «1 h 25 min». */
export function minutesText(minutes: number | null): string {
  if (minutes === null) return '—';
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export const REGISTER_FIELDS: FieldSpec[] = [
  {
    name: 'channel',
    label: 'Llegó por',
    kind: 'select',
    required: true,
    options: optionsOf(CHANNEL, ['whatsapp', 'phone']),
    defaultValue: 'whatsapp',
  },
  {
    name: 'category',
    label: 'Tema',
    kind: 'select',
    required: true,
    options: optionsOf(CATEGORY, CATEGORIES),
  },
  {
    name: 'priority',
    label: 'Prioridad',
    kind: 'select',
    options: optionsOf(PRIORITY, PRIORITIES),
    help: 'Vacío: la del tema',
  },
  { name: 'name', label: 'Nombre del cliente', required: true, maxLength: 120 },
  {
    name: 'email',
    label: 'Correo del cliente',
    kind: 'email',
    required: true,
    help: 'Las respuestas le llegan por correo',
  },
  { name: 'subject', label: 'Asunto', required: true, minLength: 3, maxLength: 150, wide: true },
  {
    name: 'body',
    label: 'Lo que pidió',
    kind: 'textarea',
    required: true,
    minLength: 1,
    maxLength: 5000,
    wide: true,
  },
];

export const REPLY_FIELDS: FieldSpec[] = [
  { name: 'body', label: 'Respuesta', kind: 'textarea', required: true, maxLength: 5000, wide: true },
  {
    name: 'status',
    label: 'Después de responder',
    kind: 'select',
    required: true,
    options: [
      { value: 'pending', label: 'Esperar al cliente (pausa el plazo)' },
      { value: 'open', label: 'Dejar abierto' },
      { value: 'solved', label: 'Marcar resuelto' },
    ],
    defaultValue: 'pending',
  },
];

export const NOTE_FIELDS: FieldSpec[] = [
  { name: 'body', label: 'Nota interna', kind: 'textarea', required: true, maxLength: 5000, wide: true },
];

export const CUSTOMER_MESSAGE_FIELDS: FieldSpec[] = [
  {
    name: 'channel',
    label: 'Canal',
    kind: 'select',
    required: true,
    options: optionsOf(CHANNEL, ['whatsapp', 'phone']),
    defaultValue: 'whatsapp',
  },
  {
    name: 'body',
    label: 'Lo que dijo el cliente',
    kind: 'textarea',
    required: true,
    maxLength: 5000,
    wide: true,
  },
];

export function classifyFields(ticket: Pick<Ticket, 'priority' | 'category'>): FieldSpec[] {
  return [
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'select',
      required: true,
      options: optionsOf(PRIORITY, PRIORITIES),
      defaultValue: ticket.priority,
      help: 'Cambiarla recalcula los plazos',
    },
    {
      name: 'category',
      label: 'Tema',
      kind: 'select',
      required: true,
      options: optionsOf(CATEGORY, CATEGORIES),
      defaultValue: ticket.category,
    },
  ];
}

export function supportTabs(active: 'tickets' | 'metrics'): Tab[] {
  return [
    { href: '/tienda/atencion', label: 'Tickets', active: active === 'tickets' },
    { href: '/tienda/atencion/metricas', label: 'Métricas', active: active === 'metrics' },
  ];
}
