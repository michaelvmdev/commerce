import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

import {
  DISCOUNT_SCALE,
  formatDecimal,
  igvCents,
  lineValueCents,
  parseDecimal,
  PRICE_SCALE,
  RATE_SCALE,
  toPenCents,
} from './amounts';
import { type PurchaseCurrency } from './supplier';

/**
 * Orden de compra de bienes (doc 14 §4). Precios **sin IGV**; los totales se guardan calculados
 * (snapshot). Estados: `draft` → `pending_approval` → `approved` → `sent` → `partially_received` →
 * `received` (→ `closed` con la factura, en `payables`), `cancelled` si no llegó nada y
 * `closed_short` si se acepta el faltante.
 */

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'sent',
  'partially_received',
  'received',
  'closed',
  'closed_short',
  'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const TAX_CATEGORIES = ['gravado', 'exonerado', 'inafecto'] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/** Tipo de documento en el motor de aprobaciones (políticas por monto en soles, doc 14 §4.3). */
export const PURCHASE_ORDER_APPROVAL = 'purchase_order';

/** Se puede recibir mercadería contra la orden. */
export const RECEIVABLE_STATUSES: readonly PurchaseOrderStatus[] = ['approved', 'sent', 'partially_received'];

export const ORDER_LIMITS = {
  lines: 200,
  quantity: 1_000_000,
  uomFactor: 10_000,
  /** Precio unitario hasta S/ 10 000 000 (8 dígitos enteros). */
  priceIntegerDigits: 8,
  /** Total de la orden hasta 100 millones (en la moneda de la orden). */
  totalCents: 10_000_000_000,
  description: 250,
  uomCode: 5,
  deliveryAddress: 250,
  notes: 2_000,
  reason: 500,
  /** Tipo de cambio entre 0,000001 y 100. */
  exchangeRateMicros: 100_000_000n,
} as const;

export interface OrderLineInput {
  readonly variantId: string;
  readonly description: string;
  readonly purchaseUomCode: string | null;
  readonly uomFactor: number;
  readonly quantity: number;
  /** Precio por unidad de compra sin IGV, hasta 6 decimales (`"12.5"`, `"0.125000"`). */
  readonly unitPrice: string;
  /** Descuento en %, hasta 2 decimales; null sin descuento. */
  readonly discountPercent: string | null;
  readonly taxCategory: TaxCategory;
  readonly expectedAt: string | null;
}

export interface PurchaseOrderLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly variantId: string;
  readonly description: string;
  readonly purchaseUomCode: string | null;
  /** Unidades base por unidad de compra (caja de 12 = 12). */
  readonly uomFactor: number;
  /** Unidades de compra pedidas. */
  readonly quantity: number;
  /** Unidades de compra aceptadas en las recepciones. */
  readonly quantityReceived: number;
  readonly unitPrice: string;
  readonly discountPercent: string | null;
  readonly taxCategory: TaxCategory;
  /** Valor sin IGV en céntimos de la moneda de la orden. */
  readonly lineTotalCents: number;
  readonly expectedAt: string | null;
}

export interface OrderHeaderInput {
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly currency: PurchaseCurrency;
  /** Soles por dólar (6 decimales); obligatorio en dólares, null en soles. */
  readonly exchangeRate: string | null;
  readonly paymentTermsDays: number;
  readonly expectedAt: string | null;
  readonly deliveryAddress: string | null;
  readonly notes: string | null;
  /** Incoterms 2020 de la compra al exterior (`FOB`, `CIF`…); qué gastos ya trae el precio. */
  readonly incoterm?: Incoterm | null;
}

/** Incoterms 2020 (doc 20 §2). */
export const INCOTERMS = [
  'EXW',
  'FCA',
  'FAS',
  'FOB',
  'CFR',
  'CIF',
  'CPT',
  'CIP',
  'DAP',
  'DPU',
  'DDP',
] as const;
export type Incoterm = (typeof INCOTERMS)[number];

export const isIncoterm = (value: string): value is Incoterm =>
  (INCOTERMS as readonly string[]).includes(value);

export interface PurchaseOrderProps extends OrderHeaderInput {
  readonly id: string;
  readonly number: string;
  readonly status: PurchaseOrderStatus;
  readonly revision: number;
  readonly lines: readonly PurchaseOrderLine[];
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly approvalRequestId: string | null;
  readonly approvedAt: Date | null;
  readonly sentAt: Date | null;
  readonly closedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly statusReason: string | null;
  readonly createdByUserId: string;
  readonly createdAt: Date;
  readonly version: number;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const wrongStatus = (action: string, status: PurchaseOrderStatus) =>
  err(
    DomainError.conflict(
      'purchasing.invalid_order_status',
      `No se puede ${action} una orden en estado ${status}`,
      {
        status,
      },
    ),
  );

function optionalText(value: string | null, max: number): string | null | false {
  const text = value?.trim() ?? '';
  if (text.length === 0) return null;
  return text.length > max ? false : text;
}

interface PricedOrder {
  readonly header: OrderHeaderInput;
  readonly lines: PurchaseOrderLine[];
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

/** Valida cabecera y líneas y calcula los totales con la tasa del IGV vigente (puntos básicos). */
function price(
  header: OrderHeaderInput,
  inputs: readonly OrderLineInput[],
  lineIds: readonly string[],
  igvRateBasisPoints: number,
): Result<PricedOrder, DomainError> {
  if (inputs.length === 0 || inputs.length > ORDER_LIMITS.lines) {
    return invalid('purchasing.invalid_lines', `Indica entre 1 y ${ORDER_LIMITS.lines} líneas`);
  }
  let exchangeRate: string | null = null;
  if (header.currency === 'USD') {
    const rate = header.exchangeRate === null ? null : parseDecimal(header.exchangeRate, RATE_SCALE, 3);
    if (rate === null || rate <= 0n || rate > ORDER_LIMITS.exchangeRateMicros) {
      return invalid('purchasing.exchange_rate_required', 'Indica el tipo de cambio (soles por dólar)');
    }
    exchangeRate = formatDecimal(rate, RATE_SCALE);
  }
  if (
    !Number.isInteger(header.paymentTermsDays) ||
    header.paymentTermsDays < 0 ||
    header.paymentTermsDays > 365
  ) {
    return invalid('purchasing.invalid_payment_terms', 'El plazo de pago va de 0 (contado) a 365 días');
  }
  const deliveryAddress = optionalText(header.deliveryAddress, ORDER_LIMITS.deliveryAddress);
  const notes = optionalText(header.notes, ORDER_LIMITS.notes);
  if (deliveryAddress === false || notes === false) {
    return invalid('purchasing.invalid_text', 'Algún dato supera el largo permitido');
  }
  const incoterm = header.incoterm ?? null;
  if (incoterm !== null && !isIncoterm(incoterm)) {
    return invalid('purchasing.invalid_incoterm', `El incoterm debe ser uno de ${INCOTERMS.join(', ')}`);
  }
  const lines: PurchaseOrderLine[] = [];
  const variants = new Set<string>();
  let subtotalCents = 0;
  let taxCents = 0;
  for (const [index, input] of inputs.entries()) {
    const at = { line: index + 1 };
    const id = lineIds[index];
    if (id === undefined) throw new Error('Falta el id de una línea');
    if (variants.has(input.variantId)) {
      return invalid('purchasing.duplicate_line', 'Un SKU va en una sola línea', at);
    }
    variants.add(input.variantId);
    const description = input.description.trim();
    if (description.length < 2 || description.length > ORDER_LIMITS.description) {
      return invalid('purchasing.invalid_description', 'La descripción va de 2 a 250 caracteres', at);
    }
    if (!Number.isInteger(input.quantity) || input.quantity <= 0 || input.quantity > ORDER_LIMITS.quantity) {
      return invalid('purchasing.invalid_quantity', 'La cantidad es un entero positivo', at);
    }
    if (
      !Number.isInteger(input.uomFactor) ||
      input.uomFactor <= 0 ||
      input.uomFactor > ORDER_LIMITS.uomFactor
    ) {
      return invalid(
        'purchasing.invalid_uom_factor',
        'El factor de la unidad de compra es un entero de 1 a 10 000',
        at,
      );
    }
    const uomCode = input.purchaseUomCode?.trim().toUpperCase() ?? '';
    if (uomCode.length > 0 && !/^[A-Z0-9]{1,5}$/.test(uomCode)) {
      return invalid(
        'purchasing.invalid_uom',
        'La unidad de compra es un código de hasta 5 letras (CJA, UND…)',
        at,
      );
    }
    const unitPriceMicros = parseDecimal(input.unitPrice, PRICE_SCALE, ORDER_LIMITS.priceIntegerDigits);
    if (unitPriceMicros === null) {
      return invalid('purchasing.invalid_price', 'El precio sin IGV admite hasta 6 decimales', at);
    }
    const discount =
      input.discountPercent === null ? 0n : parseDecimal(input.discountPercent, DISCOUNT_SCALE, 3);
    if (discount === null || discount > 10_000n) {
      return invalid(
        'purchasing.invalid_discount',
        'El descuento va de 0 % a 100 % con hasta 2 decimales',
        at,
      );
    }
    const lineTotalCents = lineValueCents({
      quantity: input.quantity,
      unitPriceMicros,
      discountHundredths: discount,
    });
    subtotalCents += lineTotalCents;
    if (input.taxCategory === 'gravado') taxCents += igvCents(lineTotalCents, igvRateBasisPoints);
    lines.push({
      id,
      lineNumber: index + 1,
      variantId: input.variantId,
      description,
      purchaseUomCode: uomCode.length > 0 ? uomCode : null,
      uomFactor: input.uomFactor,
      quantity: input.quantity,
      quantityReceived: 0,
      unitPrice: formatDecimal(unitPriceMicros, PRICE_SCALE),
      discountPercent: discount === 0n ? null : formatDecimal(discount, DISCOUNT_SCALE),
      taxCategory: input.taxCategory,
      lineTotalCents,
      expectedAt: input.expectedAt,
    });
  }
  const totalCents = subtotalCents + taxCents;
  if (totalCents > ORDER_LIMITS.totalCents) {
    return invalid('purchasing.amount_too_large', 'El total de la orden supera el máximo permitido');
  }
  return ok({
    header: {
      ...header,
      exchangeRate,
      deliveryAddress,
      notes,
      incoterm,
    },
    lines,
    subtotalCents,
    taxCents,
    totalCents,
  });
}

export class PurchaseOrder extends AggregateRoot {
  private constructor(private props: PurchaseOrderProps) {
    super(props.id);
  }

  static rehydrate(props: PurchaseOrderProps): PurchaseOrder {
    return new PurchaseOrder(props);
  }

  static create(input: {
    readonly id: string;
    readonly number: string;
    readonly header: OrderHeaderInput;
    readonly lines: readonly OrderLineInput[];
    readonly lineIds: readonly string[];
    readonly igvRateBasisPoints: number;
    readonly createdByUserId: string;
    readonly now: Date;
  }): Result<PurchaseOrder, DomainError> {
    const priced = price(input.header, input.lines, input.lineIds, input.igvRateBasisPoints);
    if (!priced.ok) return priced;
    return ok(
      new PurchaseOrder({
        ...priced.value.header,
        id: input.id,
        number: input.number,
        status: 'draft',
        revision: 1,
        lines: priced.value.lines,
        subtotalCents: priced.value.subtotalCents,
        taxCents: priced.value.taxCents,
        totalCents: priced.value.totalCents,
        approvalRequestId: null,
        approvedAt: null,
        sentAt: null,
        closedAt: null,
        cancelledAt: null,
        statusReason: null,
        createdByUserId: input.createdByUserId,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get status(): PurchaseOrderStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): PurchaseOrderProps {
    return this.props;
  }

  /** Total con IGV en soles (lo que mira la matriz de aprobación). */
  get totalPenCents(): number {
    if (this.props.currency === 'PEN' || this.props.exchangeRate === null) return this.props.totalCents;
    const rate = parseDecimal(this.props.exchangeRate, RATE_SCALE, 3) ?? 0n;
    return toPenCents(this.props.totalCents, rate);
  }

  /** Reemplaza cabecera y líneas mientras es borrador. */
  update(input: {
    readonly header: OrderHeaderInput;
    readonly lines: readonly OrderLineInput[];
    readonly lineIds: readonly string[];
    readonly igvRateBasisPoints: number;
  }): Result<void, DomainError> {
    if (this.props.status !== 'draft') return wrongStatus('editar', this.props.status);
    const priced = price(input.header, input.lines, input.lineIds, input.igvRateBasisPoints);
    if (!priced.ok) return priced;
    this.props = {
      ...this.props,
      ...priced.value.header,
      lines: priced.value.lines,
      subtotalCents: priced.value.subtotalCents,
      taxCents: priced.value.taxCents,
      totalCents: priced.value.totalCents,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Se pidió la aprobación; si la política la dio por aprobada, `approve` sigue enseguida. */
  awaitApproval(requestId: string): Result<void, DomainError> {
    if (this.props.status !== 'draft') return wrongStatus('enviar a aprobación', this.props.status);
    this.props = {
      ...this.props,
      status: 'pending_approval',
      approvalRequestId: requestId,
      statusReason: null,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  approve(now: Date): Result<void, DomainError> {
    if (this.props.status !== 'pending_approval') return wrongStatus('aprobar', this.props.status);
    this.props = { ...this.props, status: 'approved', approvedAt: now, version: this.props.version + 1 };
    return ok(undefined);
  }

  /** Rechazada o retirada: vuelve a borrador para corregirla (la decisión queda en `approvals`). */
  returnToDraft(reason: string | null): Result<void, DomainError> {
    if (this.props.status !== 'pending_approval')
      return wrongStatus('devolver a borrador', this.props.status);
    this.props = {
      ...this.props,
      status: 'draft',
      statusReason: reason?.slice(0, ORDER_LIMITS.reason) ?? null,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Enviada al proveedor (el correo con el PDF llega después; hoy se registra el envío). */
  send(now: Date): Result<void, DomainError> {
    if (this.props.status !== 'approved') return wrongStatus('enviar', this.props.status);
    this.props = { ...this.props, status: 'sent', sentAt: now, version: this.props.version + 1 };
    return ok(undefined);
  }

  /** Anula una orden sin recepciones. Si espera aprobación, primero se retira la solicitud. */
  cancel(reason: string, now: Date): Result<void, DomainError> {
    const text = reason.trim();
    if (text.length < 3 || text.length > ORDER_LIMITS.reason) {
      return invalid('purchasing.reason_required', 'Indica el motivo (3 a 500 caracteres)');
    }
    if (this.props.status === 'pending_approval') {
      return err(
        DomainError.conflict(
          'purchasing.approval_pending',
          'La orden espera aprobación: retira primero la solicitud',
          { approvalRequestId: this.props.approvalRequestId },
        ),
      );
    }
    if (!['draft', 'approved', 'sent'].includes(this.props.status)) {
      return wrongStatus('anular', this.props.status);
    }
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: now,
      statusReason: text,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Cierra con faltante aceptado: lo pendiente ya no llegará (doc 14 §4.2). */
  closeShort(reason: string, now: Date): Result<void, DomainError> {
    const text = reason.trim();
    if (text.length < 3 || text.length > ORDER_LIMITS.reason) {
      return invalid('purchasing.reason_required', 'Indica el motivo (3 a 500 caracteres)');
    }
    if (this.props.status !== 'partially_received')
      return wrongStatus('cerrar con faltante', this.props.status);
    this.props = {
      ...this.props,
      status: 'closed_short',
      closedAt: now,
      statusReason: text,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  line(lineId: string): PurchaseOrderLine | null {
    return this.props.lines.find((line) => line.id === lineId) ?? null;
  }

  /**
   * Suma lo aceptado en una recepción (unidades de compra por línea). Nunca más de lo pendiente:
   * un sobrante se devuelve o se pide en otra orden (doc 14 §5).
   */
  registerReceipt(accepted: ReadonlyMap<string, number>): Result<void, DomainError> {
    if (!RECEIVABLE_STATUSES.includes(this.props.status)) return wrongStatus('recibir', this.props.status);
    const lines: PurchaseOrderLine[] = [];
    for (const line of this.props.lines) {
      const quantity = accepted.get(line.id) ?? 0;
      const pending = line.quantity - line.quantityReceived;
      if (quantity > pending) {
        return err(
          DomainError.businessRule(
            'purchasing.over_receipt',
            `De la línea ${line.lineNumber} quedan ${pending} por recibir`,
            { line: line.lineNumber, pending, accepted: quantity },
          ),
        );
      }
      lines.push({ ...line, quantityReceived: line.quantityReceived + quantity });
    }
    const complete = lines.every((line) => line.quantityReceived === line.quantity);
    const any = lines.some((line) => line.quantityReceived > 0);
    this.props = {
      ...this.props,
      lines,
      status: complete ? 'received' : any ? 'partially_received' : this.props.status,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }
}
