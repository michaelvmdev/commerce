import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export type PromotionClass = 'product' | 'order' | 'shipping';
export type PromotionTrigger = 'automatic' | 'coupon';
export type ActionType =
  | 'percentage_off'
  | 'amount_off_each'
  | 'fixed_price'
  | 'buy_x_get_y'
  | 'percentage_off_order'
  | 'amount_off_order'
  | 'tiered_order'
  | 'free_shipping'
  | 'amount_off_shipping';

export interface PromotionAction {
  readonly type: ActionType;
  readonly percent?: number;
  readonly amountCents?: number;
  readonly priceCents?: number;
  readonly buy?: number;
  readonly get?: number;
  readonly getPercent?: number;
  readonly tiers?: readonly {
    readonly minSubtotalCents: number;
    readonly amountCents: number | null;
    readonly percent: number | null;
  }[];
  readonly methodCodes?: readonly string[];
}

export interface PromotionCondition {
  readonly type: 'min_subtotal' | 'min_quantity';
  readonly amountCents?: number;
  readonly quantity?: number;
}

export interface PromotionTarget {
  readonly role: 'apply' | 'buy' | 'get';
  readonly kind: 'product' | 'variant' | 'category' | 'brand' | 'tag';
  readonly refId: string;
  readonly exclude: boolean;
}

export interface PromotionRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly promotionClass: PromotionClass;
  readonly trigger: PromotionTrigger;
  readonly status: string;
  readonly priority: number;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly usedCount: number;
  readonly version: number;
}

export interface CouponCode {
  readonly id: string;
  readonly code: string;
  readonly kind: string;
  readonly customerId: string | null;
  readonly usageLimitPerCode: number | null;
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly isActive: boolean;
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

export interface Promotion {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly publicName: string;
  readonly description: string | null;
  readonly promotionClass: PromotionClass;
  readonly trigger: PromotionTrigger;
  readonly priority: number;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly exclusive: boolean;
  readonly stopFurtherRules: boolean;
  readonly combinesWithProduct: boolean;
  readonly combinesWithOrder: boolean;
  readonly usageLimitTotal: number | null;
  readonly usageLimitPerCustomer: number | null;
  readonly maxApplicationsPerOrder: number | null;
  readonly maxDiscountCents: number | null;
  readonly budgetCents: number | null;
  readonly minimumUnitsAvailable: number | null;
  readonly termsVersionId: string | null;
  readonly excludeDiscountedItems: boolean;
  readonly conditionLogic: 'all' | 'any';
  readonly conditions: readonly PromotionCondition[];
  readonly action: PromotionAction;
  readonly targets: readonly PromotionTarget[];
  readonly eligibility: {
    readonly requiresAccount: boolean;
    readonly firstOrderOnly: boolean;
    readonly customerIds: readonly string[];
    readonly ubigeoPrefixes: readonly string[];
    readonly segmentIds?: readonly string[];
  };
  readonly status: string;
  readonly effectiveStatus: string;
  readonly approval: {
    readonly requestId: string;
    readonly status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
    readonly comment: string | null;
    readonly decidedBy: string | null;
    readonly decidedAt: string | null;
  } | null;
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly budgetUsedCents: number;
  readonly couponCodes: readonly CouponCode[];
  readonly version: number;
}

export const PROMOTION_STATUS: LabelMap = {
  draft: ['Borrador', 'outline'],
  pending_approval: ['Por aprobar', 'warning'],
  scheduled: ['Programada', 'secondary'],
  active: ['Activa', 'success'],
  paused: ['Pausada', 'warning'],
  expired: ['Vencida', 'outline'],
  archived: ['Archivada', 'outline'],
};

/** Estados guardados por los que se filtra la lista. */
export const STORED_STATUSES = ['draft', 'pending_approval', 'active', 'paused', 'archived'] as const;

export const PROMOTION_CLASS: LabelMap = {
  product: ['Producto'],
  order: ['Pedido', 'secondary'],
  shipping: ['Envío', 'secondary'],
};

export const TRIGGER: LabelMap = {
  automatic: ['Automática'],
  coupon: ['Con cupón', 'secondary'],
};

export const APPROVAL_STATUS: LabelMap = {
  pending: ['Esperando aprobación', 'warning'],
  approved: ['Aprobada', 'success'],
  rejected: ['Rechazada', 'destructive'],
  withdrawn: ['Retirada', 'outline'],
};

const ACTION_LABELS: Record<ActionType, [string, PromotionClass]> = {
  percentage_off: ['% de descuento en los productos', 'product'],
  amount_off_each: ['Monto de descuento por unidad', 'product'],
  fixed_price: ['Precio fijo por unidad', 'product'],
  buy_x_get_y: ['Compra X y lleva Y (2x1, 3x2, 2.ª al 50 %)', 'product'],
  percentage_off_order: ['% de descuento en el pedido', 'order'],
  amount_off_order: ['Monto de descuento en el pedido', 'order'],
  tiered_order: ['Escalonada por monto del pedido', 'order'],
  free_shipping: ['Envío gratis', 'shipping'],
  amount_off_shipping: ['Descuento en el envío', 'shipping'],
};

const CLASS_NAMES: Record<PromotionClass, string> = {
  product: 'Producto',
  order: 'Pedido',
  shipping: 'Envío',
};

const TARGET_KIND: Record<PromotionTarget['kind'], string> = {
  product: 'Producto',
  variant: 'Variante',
  category: 'Categoría',
  brand: 'Marca',
  tag: 'Etiqueta',
};

const TARGET_ROLE: Record<PromotionTarget['role'], string> = {
  apply: 'Aplica a',
  buy: 'Compra',
  get: 'Lleva',
};

const pct = (value: number | undefined | null) => `${Number(value ?? 0).toLocaleString('es-PE')} %`;

/** «20 % de descuento», «3x2», «Envío gratis (standard)»… */
export function describeAction(action: PromotionAction, money: (cents: number) => string): string {
  switch (action.type) {
    case 'percentage_off':
      return `${pct(action.percent)} de descuento`;
    case 'amount_off_each':
      return `${money(action.amountCents ?? 0)} menos por unidad`;
    case 'fixed_price':
      return `A ${money(action.priceCents ?? 0)} la unidad`;
    case 'buy_x_get_y': {
      const buy = action.buy ?? 0;
      const get = action.get ?? 0;
      return action.getPercent === 100
        ? `${buy + get}x${buy}`
        : `Compra ${buy} y lleva ${get} con ${pct(action.getPercent)} de descuento`;
    }
    case 'percentage_off_order':
      return `${pct(action.percent)} de descuento en el pedido`;
    case 'amount_off_order':
      return `${money(action.amountCents ?? 0)} de descuento en el pedido`;
    case 'tiered_order':
      return (action.tiers ?? [])
        .map(
          (tier) =>
            `desde ${money(tier.minSubtotalCents)}: ${tier.amountCents !== null ? money(tier.amountCents) : pct(tier.percent)}`,
        )
        .join(' · ');
    case 'free_shipping':
      return `Envío gratis${action.methodCodes?.length ? ` (${action.methodCodes.join(', ')})` : ''}`;
    case 'amount_off_shipping':
      return `${money(action.amountCents ?? 0)} menos en el envío${action.methodCodes?.length ? ` (${action.methodCodes.join(', ')})` : ''}`;
  }
}

export function describeCondition(condition: PromotionCondition, money: (cents: number) => string): string {
  return condition.type === 'min_subtotal'
    ? `Compra desde ${money(condition.amountCents ?? 0)}`
    : `Desde ${condition.quantity ?? 0} unidades`;
}

export function describeTarget(target: PromotionTarget, names: ReadonlyMap<string, string>): string {
  const name = target.kind === 'tag' ? target.refId : (names.get(target.refId) ?? target.refId);
  return `${target.exclude ? 'Excepto' : TARGET_ROLE[target.role]} ${TARGET_KIND[target.kind].toLowerCase()}: ${name}`;
}

export interface PromotionFormOptions {
  /** Versiones publicadas de textos legales (T&C de la promoción). */
  readonly terms: readonly FieldOption[];
  /** Categorías y marcas por id, como sugerencias del filtro de productos. */
  readonly targets: readonly FieldOption[];
  readonly segments: readonly FieldOption[];
  readonly shippingMethods: readonly FieldOption[];
}

/**
 * Definición completa de una promoción. La acción va en campos planos (`action.percent`…): el
 * backend toma solo los del tipo elegido, así que los demás pueden quedar vacíos.
 */
export function promotionFields(options: PromotionFormOptions, promotion?: Promotion): FieldSpec[] {
  const action = promotion?.action;
  const editing = promotion !== undefined;
  return [
    {
      name: 'code',
      label: 'Código interno',
      required: true,
      maxLength: 60,
      defaultValue: promotion?.code,
      placeholder: 'CYBER-POLOS-2026',
      help: 'MAYÚSCULAS, números, - y _',
    },
    { name: 'name', label: 'Nombre interno', required: true, maxLength: 160, defaultValue: promotion?.name },
    {
      name: 'publicName',
      label: 'Nombre para el cliente',
      required: true,
      maxLength: 160,
      defaultValue: promotion?.publicName,
      help: 'Se ve en el carrito',
    },
    {
      name: 'trigger',
      label: 'Se aplica',
      kind: 'select',
      required: true,
      options: [
        { value: 'automatic', label: 'Automáticamente' },
        { value: 'coupon', label: 'Con un cupón' },
      ],
      defaultValue: promotion?.trigger ?? 'automatic',
      readOnly: editing,
      help: 'No cambia después',
    },
    {
      name: 'promotionClass',
      label: 'Clase',
      kind: 'select',
      required: true,
      options: [
        { value: 'product', label: 'Producto: descuenta unidades' },
        { value: 'order', label: 'Pedido: descuenta el total' },
        { value: 'shipping', label: 'Envío' },
      ],
      defaultValue: promotion?.promotionClass ?? 'product',
      help: 'Debe coincidir con el beneficio',
    },
    {
      name: 'action.type',
      label: 'Beneficio',
      kind: 'select',
      required: true,
      options: Object.entries(ACTION_LABELS).map(([value, [label, kind]]) => ({
        value,
        label: `${CLASS_NAMES[kind]} · ${label}`,
      })),
      defaultValue: action?.type ?? 'percentage_off',
      help: 'La clase (producto, pedido o envío) sale del beneficio',
    },
    {
      name: 'action.percent',
      label: '% de descuento',
      kind: 'number',
      min: 0,
      max: 100,
      defaultValue: action?.percent,
    },
    {
      name: 'action.amountCents',
      label: 'Monto de descuento',
      kind: 'money',
      defaultValue: action?.amountCents,
    },
    { name: 'action.priceCents', label: 'Precio fijo', kind: 'money', defaultValue: action?.priceCents },
    { name: 'action.buy', label: 'Compra (unidades)', kind: 'integer', min: 1, defaultValue: action?.buy },
    { name: 'action.get', label: 'Lleva (unidades)', kind: 'integer', min: 1, defaultValue: action?.get },
    {
      name: 'action.getPercent',
      label: '% de descuento en lo que lleva',
      kind: 'number',
      min: 1,
      max: 100,
      defaultValue: action?.getPercent ?? 100,
      help: '100 = gratis (2x1, 3x2)',
    },
    {
      name: 'action.methodCodes',
      label: 'Métodos de envío',
      kind: 'multiselect',
      options: options.shippingMethods,
      defaultValue: action?.methodCodes ?? [],
      help: 'Solo para envío; ninguno = todos',
    },
    {
      name: 'action.tiers',
      label: 'Escalones',
      kind: 'lines',
      emptyAs: 'omit',
      defaultValue: action?.tiers ?? [],
      help: 'Solo para escalonada: monto o % en todos los escalones; gana el más alto que se alcance',
      fields: [
        { name: 'minSubtotalCents', label: 'Desde', kind: 'money', required: true },
        { name: 'amountCents', label: 'Monto', kind: 'money', emptyAs: 'null' },
        { name: 'percent', label: '%', kind: 'number', min: 0, max: 100, emptyAs: 'null' },
      ],
    },
    {
      name: 'startsAt',
      label: 'Desde',
      kind: 'datetime',
      required: true,
      defaultValue: promotion?.startsAt,
    },
    {
      name: 'endsAt',
      label: 'Hasta',
      kind: 'datetime',
      emptyAs: 'null',
      defaultValue: promotion?.endsAt,
      help: 'Obligatoria para activarla',
    },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      min: -1000,
      max: 1000,
      defaultValue: promotion?.priority ?? 0,
      help: 'Mayor primero; a igual prioridad, la de mayor beneficio',
    },
    {
      name: 'termsVersionId',
      label: 'Términos y condiciones',
      kind: 'select',
      options: options.terms,
      emptyAs: 'null',
      defaultValue: promotion?.termsVersionId,
      help: 'Versión publicada; obligatoria para activar una automática',
    },
    {
      name: 'conditionLogic',
      label: 'Condiciones',
      kind: 'select',
      options: [
        { value: 'all', label: 'Todas' },
        { value: 'any', label: 'Alguna' },
      ],
      defaultValue: promotion?.conditionLogic ?? 'all',
    },
    {
      name: 'conditions',
      label: 'Requisitos de la compra',
      kind: 'lines',
      defaultValue: promotion?.conditions ?? [],
      help: 'Se miden después de los descuentos de producto',
      fields: [
        {
          name: 'type',
          label: 'Requisito',
          kind: 'select',
          required: true,
          options: [
            { value: 'min_subtotal', label: 'Compra mínima' },
            { value: 'min_quantity', label: 'Unidades mínimas' },
          ],
        },
        { name: 'amountCents', label: 'Monto', kind: 'money' },
        { name: 'quantity', label: 'Unidades', kind: 'integer', min: 1 },
      ],
    },
    {
      name: 'targets',
      label: 'Productos',
      kind: 'lines',
      defaultValue: promotion?.targets ?? [],
      help: 'Sin filas: todo el catálogo. Una categoría incluye sus subcategorías. En «Compra X lleva Y», «Compra» y «Lleva» separan los conjuntos.',
      fields: [
        {
          name: 'role',
          label: 'Rol',
          kind: 'select',
          options: Object.entries(TARGET_ROLE).map(([value, label]) => ({ value, label })),
          defaultValue: 'apply',
        },
        {
          name: 'kind',
          label: 'Tipo',
          kind: 'select',
          required: true,
          options: Object.entries(TARGET_KIND).map(([value, label]) => ({ value, label })),
        },
        {
          name: 'refId',
          label: 'Id o etiqueta',
          required: true,
          suggestions: options.targets,
          help: 'Elige una categoría o marca, o pega el id del producto o la variante',
        },
        { name: 'exclude', label: 'Excluir', kind: 'checkbox' },
      ],
    },
    {
      name: 'excludeDiscountedItems',
      label: 'No aplica a productos con precio tachado',
      kind: 'checkbox',
      defaultValue: promotion?.excludeDiscountedItems ?? true,
    },
    {
      name: 'exclusive',
      label: 'Exclusiva (no se combina con ninguna)',
      kind: 'checkbox',
      defaultValue: promotion?.exclusive ?? false,
    },
    {
      name: 'stopFurtherRules',
      label: 'Detiene las de menor prioridad',
      kind: 'checkbox',
      defaultValue: promotion?.stopFurtherRules ?? false,
    },
    {
      name: 'combinesWithProduct',
      label: 'Se combina con otras de producto',
      kind: 'checkbox',
      defaultValue: promotion?.combinesWithProduct ?? true,
    },
    {
      name: 'combinesWithOrder',
      label: 'Se combina con las de pedido',
      kind: 'checkbox',
      defaultValue: promotion?.combinesWithOrder ?? true,
    },
    {
      name: 'usageLimitTotal',
      label: 'Usos en total',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: promotion?.usageLimitTotal,
    },
    {
      name: 'usageLimitPerCustomer',
      label: 'Usos por cliente',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: promotion?.usageLimitPerCustomer,
    },
    {
      name: 'maxApplicationsPerOrder',
      label: 'Aplicaciones por pedido',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: promotion?.maxApplicationsPerOrder,
    },
    {
      name: 'maxDiscountCents',
      label: 'Tope de descuento por pedido',
      kind: 'money',
      emptyAs: 'null',
      defaultValue: promotion?.maxDiscountCents,
    },
    {
      name: 'budgetCents',
      label: 'Presupuesto',
      kind: 'money',
      emptyAs: 'null',
      defaultValue: promotion?.budgetCents,
      help: 'Al agotarse deja de aplicar',
    },
    {
      name: 'minimumUnitsAvailable',
      label: 'Unidades mínimas anunciadas',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: promotion?.minimumUnitsAvailable,
      help: 'DL 1044: stock mínimo que se informa',
    },
    {
      name: 'eligibility.requiresAccount',
      label: 'Solo clientes con cuenta',
      kind: 'checkbox',
      defaultValue: promotion?.eligibility.requiresAccount ?? false,
    },
    {
      name: 'eligibility.firstOrderOnly',
      label: 'Solo en la primera compra',
      kind: 'checkbox',
      defaultValue: promotion?.eligibility.firstOrderOnly ?? false,
    },
    {
      name: 'eligibility.segmentIds',
      label: 'Segmentos',
      kind: 'multiselect',
      options: options.segments,
      defaultValue: promotion?.eligibility.segmentIds ?? [],
      help: 'Ninguno = todos los clientes',
    },
    {
      name: 'eligibility.ubigeoPrefixes',
      label: 'Destinos (solo envío)',
      kind: 'list',
      defaultValue: promotion?.eligibility.ubigeoPrefixes ?? [],
      help: 'Prefijos de Ubigeo, uno por línea; vacío = todo el país',
    },
    {
      name: 'eligibility.customerIds',
      label: 'Clientes (ids)',
      kind: 'list',
      defaultValue: promotion?.eligibility.customerIds ?? [],
      help: 'Lista cerrada; vacía = todos',
    },
    {
      name: 'description',
      label: 'Descripción interna',
      kind: 'textarea',
      maxLength: 2000,
      emptyAs: 'null',
      defaultValue: promotion?.description,
      wide: true,
    },
  ];
}

export const COUPON_FIELDS: FieldSpec[] = [
  {
    name: 'code',
    label: 'Código',
    required: true,
    maxLength: 40,
    placeholder: 'BIENVENIDA10',
    help: 'Se guarda en mayúsculas, sin espacios ni guiones',
  },
  {
    name: 'customerId',
    label: 'Cliente (id)',
    emptyAs: 'null',
    help: 'Vacío = cualquiera puede usarlo; con id, solo ese cliente',
  },
  { name: 'usageLimitPerCode', label: 'Usos del código', kind: 'integer', min: 1, emptyAs: 'null' },
  { name: 'expiresAt', label: 'Vence', kind: 'datetime', emptyAs: 'null' },
];
