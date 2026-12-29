import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import type { LabelMap } from '@/lib/labels';

export interface Register {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly priceListId: string | null;
  readonly isActive: boolean;
  readonly cashOnHandCents: number;
  readonly openSession: { readonly id: string; readonly number: string; readonly cashierName: string } | null;
  readonly version: number;
}

export interface CatalogEntry {
  readonly variantId: string;
  readonly sku: string;
  readonly barcode: string | null;
  readonly name: string;
  readonly unitPriceCents: number | null;
  readonly taxCategory: string;
  readonly availableUnits: number;
}

export interface SessionRow {
  readonly id: string;
  readonly number: string;
  readonly registerId: string;
  readonly registerCode: string;
  readonly cashierName: string;
  readonly status: 'open' | 'closed';
  readonly openedAt: string;
  readonly closedAt: string | null;
  readonly differenceCents: number | null;
}

export interface Session extends SessionRow {
  readonly cashierUserId: string;
  readonly previousCashCents: number;
  readonly openingFloatCents: number;
  readonly sales: { readonly count: number; readonly totalCents: number; readonly pendingCount: number };
  readonly returns: { readonly count: number; readonly totalCents: number };
  readonly byMedium: readonly {
    readonly medium: string;
    readonly provider: string | null;
    readonly collectedCents: number;
    readonly refundedCents: number;
  }[];
  readonly changeCents: number;
  readonly movements: readonly {
    readonly id: string;
    readonly kind: string;
    readonly amountCents: number;
    readonly reason: string;
    readonly createdAt: string;
  }[];
  readonly invoices: readonly {
    readonly docType: string;
    readonly count: number;
    readonly totalCents: number;
  }[];
  readonly closing: {
    readonly expectedCashCents: number;
    readonly countedCashCents: number;
    readonly differenceCents: number;
    readonly depositCents: number;
    readonly notes: string | null;
    readonly closedByName: string;
  } | null;
  readonly version: number;
}

export interface SaleRow {
  readonly id: string;
  readonly number: string;
  readonly sessionNumber: string;
  readonly status: 'pending' | 'completed';
  readonly totalCents: number;
  readonly customerName: string;
  readonly createdAt: string;
}

export interface SalePayment {
  readonly id: string;
  readonly medium: string;
  readonly provider: string | null;
  readonly amountCents: number;
  readonly tenderedCents: number | null;
  readonly operationNumber: string | null;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
}

export interface Sale extends SaleRow {
  readonly salesOrderId: string;
  readonly invoiceKind: string;
  readonly customer: {
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
  };
  readonly changeCents: number;
  readonly lastError: string | null;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly quantityReturned: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCents: number;
  }[];
  readonly payments: readonly SalePayment[];
  readonly invoices: readonly {
    readonly id: string;
    readonly docType: string;
    readonly number: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  readonly returns: readonly {
    readonly id: string;
    readonly number: string;
    readonly kind: string;
    readonly amountCents: number;
  }[];
}

export interface PosReturn {
  readonly id: string;
  readonly number: string;
  readonly kind: 'void' | 'return';
  readonly status: 'pending' | 'completed';
  readonly saleId: string;
  readonly saleNumber: string;
  readonly sessionNumber: string;
  readonly reason: string;
  readonly amountCents: number;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly quantity: number;
    readonly amountCents: number;
    readonly toStatus: string;
  }[];
  readonly refunds: readonly {
    readonly medium: string;
    readonly provider: string | null;
    readonly amountCents: number;
  }[];
}

export const SESSION_STATUS: LabelMap = {
  open: ['Abierto', 'warning'],
  closed: ['Cerrado', 'outline'],
};

export const STEP_STATUS: LabelMap = {
  pending: ['Pendiente', 'warning'],
  completed: ['Completa', 'success'],
};

export const MEDIUM: LabelMap = {
  cash: ['Efectivo'],
  card: ['Tarjeta'],
  wallet: ['Billetera'],
};

export const PROVIDERS: Readonly<Record<'card' | 'wallet', readonly FieldOption[]>> = {
  card: [
    { value: 'niubiz', label: 'Niubiz' },
    { value: 'izipay', label: 'Izipay' },
  ],
  wallet: [
    { value: 'yape', label: 'Yape' },
    { value: 'plin', label: 'Plin' },
  ],
};

export const PROVIDER_NAME: Readonly<Record<string, string>> = {
  niubiz: 'Niubiz',
  izipay: 'Izipay',
  yape: 'Yape',
  plin: 'Plin',
};

export const MOVEMENT_KIND: LabelMap = {
  pay_in: ['Ingreso', 'success'],
  pay_out: ['Retiro', 'warning'],
};

export const RETURN_KIND: LabelMap = {
  void: ['Anulación', 'destructive'],
  return: ['Devolución', 'secondary'],
};

export function mediumText(medium: string, provider: string | null): string {
  const name = MEDIUM[medium]?.[0] ?? medium;
  return provider === null ? name : `${name} · ${PROVIDER_NAME[provider] ?? provider}`;
}

// ─── Cálculo de la venta (mismo redondeo que el ERP: mitad hacia arriba) ────────

export interface CartLine {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly unitPriceCents: number;
  readonly availableUnits: number;
  readonly quantity: number;
  /** % con hasta 2 decimales, como texto ("" = sin descuento). */
  readonly discountPercent: string;
}

/** % "12.5" → puntos básicos (1250), o `null` si no es válido. */
export function basisPointsOf(percent: string): number | null {
  const text = percent.trim().replace(',', '.');
  if (text === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const bp = Math.round(Number(text) * 100);
  return bp > 10_000 ? null : bp;
}

export function lineAmounts(line: Pick<CartLine, 'unitPriceCents' | 'quantity' | 'discountPercent'>): {
  readonly grossCents: number;
  readonly discountCents: number;
  readonly totalCents: number;
} {
  const grossCents = line.unitPriceCents * line.quantity;
  const bp = basisPointsOf(line.discountPercent) ?? 0;
  const discountCents = Math.floor((grossCents * bp + 5_000) / 10_000);
  return { grossCents, discountCents, totalCents: grossCents - discountCents };
}

export function cartTotal(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + lineAmounts(line).totalCents, 0);
}

export interface PaymentDraft {
  readonly medium: 'cash' | 'card' | 'wallet';
  readonly provider: string;
  /** Monto en soles como texto ("59.90"). */
  readonly amount: string;
  /** Efectivo recibido en soles (para el vuelto). */
  readonly tendered: string;
  readonly operationNumber: string;
  readonly cardBrand: string;
  readonly cardLast4: string;
}

export const centsOf = (soles: string): number | null => {
  const text = soles.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
};

export const solesOf = (cents: number): string => (cents / 100).toFixed(2);

/** Lo cobrado, lo que falta y el vuelto (solo del efectivo). */
export function paymentBalance(
  totalCents: number,
  payments: readonly PaymentDraft[],
): { readonly paidCents: number; readonly missingCents: number; readonly changeCents: number } {
  const paidCents = payments.reduce((sum, payment) => sum + (centsOf(payment.amount) ?? 0), 0);
  const changeCents = payments
    .filter((payment) => payment.medium === 'cash')
    .reduce((sum, payment) => {
      const tendered = centsOf(payment.tendered);
      const amount = centsOf(payment.amount) ?? 0;
      return sum + (tendered !== null && tendered > amount ? tendered - amount : 0);
    }, 0);
  return { paidCents, missingCents: totalCents - paidCents, changeCents };
}

/** Cuerpo de `POST sessions/:id/sales`. */
export function saleBody(input: {
  readonly saleId: string;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly buyer: {
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
    readonly fiscalAddress: string;
    readonly email: string;
  };
  readonly lines: readonly CartLine[];
  readonly payments: readonly PaymentDraft[];
}): Record<string, unknown> {
  const buyer = input.buyer.documentNumber.trim()
    ? {
        documentType: input.buyer.documentType,
        documentNumber: input.buyer.documentNumber.trim(),
        name: input.buyer.name.trim(),
        ...(input.buyer.fiscalAddress.trim() ? { fiscalAddress: input.buyer.fiscalAddress.trim() } : {}),
        ...(input.buyer.email.trim() ? { email: input.buyer.email.trim() } : {}),
      }
    : undefined;
  return {
    saleId: input.saleId,
    invoiceKind: input.invoiceKind,
    ...(buyer ? { buyer } : {}),
    lines: input.lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      ...(line.discountPercent.trim()
        ? { discountPercent: line.discountPercent.trim().replace(',', '.') }
        : {}),
    })),
    payments: input.payments.map((payment) => {
      const tendered = payment.medium === 'cash' ? centsOf(payment.tendered) : null;
      return {
        medium: payment.medium,
        amountCents: centsOf(payment.amount) ?? 0,
        ...(payment.medium === 'cash' ? {} : { provider: payment.provider }),
        ...(tendered !== null ? { tenderedCents: tendered } : {}),
        ...(payment.medium !== 'cash' && payment.operationNumber.trim()
          ? { operationNumber: payment.operationNumber.trim() }
          : {}),
        ...(payment.medium === 'card' && payment.cardBrand.trim()
          ? { cardBrand: payment.cardBrand.trim() }
          : {}),
        ...(payment.medium === 'card' && payment.cardLast4.trim()
          ? { cardLast4: payment.cardLast4.trim() }
          : {}),
      };
    }),
  };
}

// ─── Formularios declarativos ────────────────────────────────────────────────

export function registerFields(warehouses: readonly FieldOption[], register?: Register): FieldSpec[] {
  return [
    ...(register
      ? []
      : ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            minLength: 2,
            maxLength: 10,
            placeholder: 'CAJA1',
            help: 'Mayúsculas y dígitos; no cambia',
          },
        ] satisfies FieldSpec[])),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: register?.name },
    {
      name: 'warehouseId',
      label: 'Almacén',
      kind: 'select',
      required: true,
      options: warehouses,
      defaultValue: register?.warehouse.id,
      help: 'De su ubicación por defecto sale lo que se vende',
    },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: register?.isActive ?? true },
  ];
}

export const OPEN_SESSION_FIELDS: FieldSpec[] = [
  {
    name: 'openingFloatCents',
    label: 'Fondo declarado (S/)',
    kind: 'money',
    help: 'Informativo: el turno abre con el efectivo que dejó el anterior',
  },
];

export const MOVEMENT_FIELDS: FieldSpec[] = [
  {
    name: 'kind',
    label: 'Tipo',
    kind: 'select',
    required: true,
    options: [
      { value: 'pay_in', label: 'Ingreso de efectivo' },
      { value: 'pay_out', label: 'Retiro de efectivo' },
    ],
  },
  { name: 'amountCents', label: 'Monto (S/)', kind: 'money', required: true },
  { name: 'reason', label: 'Motivo', required: true, minLength: 3, maxLength: 200 },
];

export const CLOSE_SESSION_FIELDS: FieldSpec[] = [
  {
    name: 'countedCashCents',
    label: 'Efectivo contado (S/)',
    kind: 'money',
    required: true,
    help: 'Arqueo ciego: cuenta lo que hay sin ver lo esperado',
  },
  {
    name: 'depositCents',
    label: 'Se deposita (S/)',
    kind: 'money',
    help: 'Lo que sale de la caja al banco; el resto queda para el próximo turno',
  },
  {
    name: 'notes',
    label: 'Notas',
    kind: 'textarea',
    maxLength: 500,
    help: 'Obligatorias si hay diferencia',
  },
];

export function returnFields(
  sale: Sale,
  sessions: readonly FieldOption[],
  defaultSession?: string,
): FieldSpec[] {
  const lines = sale.lines
    .filter((line) => line.quantity > line.quantityReturned)
    .map((line) => ({
      salesOrderLineId: line.salesOrderLineId,
      quantity: line.quantity - line.quantityReturned,
      toStatus: 'available',
    }));
  return [
    {
      name: 'sessionId',
      label: 'Turno abierto',
      kind: 'select',
      required: true,
      options: sessions,
      defaultValue: defaultSession,
      help: 'De la misma caja de la venta',
    },
    { name: 'reason', label: 'Motivo', required: true, minLength: 3, maxLength: 250 },
    {
      name: 'lines',
      label: 'Lo que se devuelve',
      kind: 'lines',
      required: true,
      minItems: 1,
      wide: true,
      defaultValue: lines,
      help: 'Quita las filas de lo que no se devuelve',
      fields: [
        {
          name: 'salesOrderLineId',
          label: 'Producto',
          kind: 'select',
          required: true,
          options: sale.lines.map((line) => ({
            value: line.salesOrderLineId,
            label: `${line.sku} · ${line.description}`,
          })),
        },
        { name: 'quantity', label: 'Cantidad', kind: 'integer', required: true, min: 1 },
        {
          name: 'toStatus',
          label: 'Vuelve como',
          kind: 'select',
          options: [
            { value: 'available', label: 'Disponible' },
            { value: 'damaged', label: 'Dañado' },
          ],
        },
      ],
    },
    {
      name: 'refunds',
      label: 'Se devuelve el dinero por',
      kind: 'lines',
      emptyAs: 'omit',
      wide: true,
      help: 'Vacío: por los mismos medios del cobro, en orden. Para otro reparto, las partidas suman lo devuelto (proporcional al total de cada línea)',
      fields: [
        {
          name: 'medium',
          label: 'Medio',
          kind: 'select',
          required: true,
          options: [
            { value: 'cash', label: 'Efectivo' },
            { value: 'card', label: 'Tarjeta' },
            { value: 'wallet', label: 'Billetera' },
          ],
        },
        {
          name: 'paymentId',
          label: 'Cobro original',
          kind: 'select',
          options: sale.payments
            .filter((payment) => payment.medium !== 'cash')
            .map((payment) => ({
              value: payment.id,
              label: `${mediumText(payment.medium, payment.provider)} · ${payment.operationNumber ?? ''}`,
            })),
          help: 'Para tarjeta o billetera',
        },
        { name: 'amountCents', label: 'Monto (S/)', kind: 'money', required: true },
      ],
    },
  ];
}

export function posTabs(active: 'registers' | 'sessions' | 'sales' | 'returns'): Tab[] {
  return [
    { href: '/pos', label: 'Cajas', active: active === 'registers' },
    { href: '/pos/turnos', label: 'Turnos', active: active === 'sessions' },
    { href: '/pos/ventas', label: 'Ventas', active: active === 'sales' },
    { href: '/pos/devoluciones', label: 'Devoluciones', active: active === 'returns' },
  ];
}
