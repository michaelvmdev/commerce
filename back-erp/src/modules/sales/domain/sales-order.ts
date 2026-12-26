import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Pedido de venta (doc 15 §1). Del canal e-commerce nace **aprobado** con `OrderPaid`
 * (no hay `OrderPlaced`: la reserva de stock es síncrona, doc 17 §3.4), con los precios,
 * descuentos prorrateados e IGV que calculó la tienda, y los datos del comprobante y del envío.
 *
 * Estados que usa este flujo:
 * - `approved`: pagado, con alguna línea aún sin almacén asignado (sin stock en ninguno).
 * - `in_fulfillment`: todas las líneas tienen almacén; falta despachar.
 * - `partially_shipped` / `shipped`: despachado en parte o completo (una línea sale entera).
 * - `cancelled`: anulado antes de despachar nada.
 *
 * De la venta directa (`b2b`) nace de una cotización aceptada (`fromQuote`): `approved` si pasa
 * el control de crédito o **`credit_hold`** (doc 15 §4.2) mientras se aprueba la excepción; una
 * excepción rechazada lo deja **`rejected`** (final, sin stock tomado).
 */
export type SalesOrderStatus =
  'approved' | 'credit_hold' | 'in_fulfillment' | 'partially_shipped' | 'shipped' | 'cancelled' | 'rejected';
export type SalesChannel = 'ecommerce' | 'b2b' | 'marketplace';
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';
export type DocumentType = 'dni' | 'ce' | 'ruc' | 'passport';

export interface BuyerData {
  readonly documentType: DocumentType;
  readonly documentNumber: string;
  /** Nombre o razón social del comprobante. */
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly fiscalAddress: string | null;
  readonly ecommerceCustomerId: string | null;
}

export interface ShipTo {
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly department: string;
  readonly province: string;
  readonly district: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly reference: string | null;
}

export interface ShippingChoice {
  readonly methodCode: string;
  readonly methodName: string;
  readonly priceCents: number;
  readonly discountCents: number;
  readonly estimatedFrom: string | null;
  readonly estimatedTo: string | null;
}

export interface PaymentData {
  readonly paymentId: string;
  readonly provider: string;
  readonly method: string;
  readonly chargeId: string;
  readonly amountCents: number;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly installments: number | null;
  readonly feeCents: number | null;
}

export interface SalesOrderTotals {
  readonly itemsSubtotalCents: number;
  /** Promociones de producto y de pedido (prorrateadas a las líneas). */
  readonly discountCents: number;
  /** Envío cobrado (precio − descuento). */
  readonly shippingCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

export interface SalesOrderLineProps {
  readonly id: string;
  readonly lineNumber: number;
  /** Línea del pedido en el canal (las reservas de stock la usan como clave). */
  readonly externalLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  readonly quantity: number;
  readonly quantityShipped: number;
  /** Con IGV, antes de descuentos. */
  readonly unitPriceCents: number;
  readonly discountCents: number;
  /** Con IGV, tras descuentos. */
  readonly totalCents: number;
  readonly taxCategory: TaxCategory;
  readonly taxCents: number;
  readonly isGift: boolean;
  readonly referenceUnitPriceCents: number | null;
  /** Costo promedio (céntimos sin IGV) congelado al despachar. */
  readonly unitCostAtSaleCents: number | null;
  /** Almacén asignado por inventario (de la reserva); null mientras no hay stock en ninguno. */
  readonly warehouseId: string | null;
}

export interface SalesOrderProps {
  readonly id: string;
  readonly number: string;
  readonly channel: SalesChannel;
  /** Id del pedido en el canal. */
  readonly externalReference: string;
  readonly status: SalesOrderStatus;
  readonly currency: string;
  /** Almacén del pedido si todas sus líneas salen del mismo. */
  readonly warehouseId: string | null;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly buyer: BuyerData;
  readonly shipTo: ShipTo;
  /** Método de envío elegido en la tienda (null en la venta directa). */
  readonly shipping: ShippingChoice | null;
  /** Cobro de la tienda (null en la venta directa: se cobra contra la factura). */
  readonly payment: PaymentData | null;
  /** Cliente de facturación (B2B; el B2C lo resuelve el repositorio por documento). */
  readonly customerId: string | null;
  /** 0 = contado; si no, días de crédito de la línea del cliente al aceptar. */
  readonly paymentTermsDays: number;
  readonly salesRepUserId: string | null;
  /** Aprobación de la excepción de crédito en curso o decidida. */
  readonly approvalRequestId: string | null;
  readonly totals: SalesOrderTotals;
  readonly placedAt: Date;
  readonly approvedAt: Date;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly lines: readonly SalesOrderLineProps[];
  readonly version: number;
}

/** Lo que trae `OrderPaid@1` (forma del contrato, sin depender de él). */
export interface PaidOrderInput {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly placedAt: string;
  readonly paidAt: string;
  readonly currency: string;
  readonly customer: {
    readonly ecommerceCustomerId: string | null;
    readonly name: string;
    readonly email: string;
    readonly phone: string;
  };
  readonly invoice: {
    readonly kind: 'boleta' | 'factura';
    readonly documentType: DocumentType;
    readonly documentNumber: string;
    readonly name: string;
    readonly fiscalAddress: string | null;
  };
  readonly shipTo: ShipTo;
  readonly shipping: ShippingChoice;
  readonly totals: {
    readonly itemsSubtotalCents: number;
    readonly itemsDiscountCents: number;
    readonly orderDiscountCents: number;
    readonly shippingCents: number;
    readonly shippingDiscountCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly payment: PaymentData;
  readonly lines: readonly {
    readonly orderLineId: string;
    readonly variantId: string | null;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCategory: TaxCategory;
    readonly taxCents: number;
    readonly isGift: boolean;
    readonly referenceUnitPriceCents: number | null;
  }[];
}

/** Número del pedido de venta de un pedido web: `WEB-10004`. */
export const ecommerceOrderNumber = (orderNumber: number): string => `WEB-${orderNumber}`;

/** Número del pedido de venta directa: `VD-000001` (secuencia propia). */
export const b2bOrderNumber = (sequence: number): string => `VD-${String(sequence).padStart(6, '0')}`;

/** Lo que trae una cotización aceptada para crear el pedido de venta directa. */
export interface AcceptedQuoteInput {
  readonly quoteId: string;
  readonly number: string;
  readonly customerId: string;
  readonly buyer: Omit<BuyerData, 'documentType' | 'ecommerceCustomerId'>;
  readonly shipTo: ShipTo;
  readonly paymentTermsDays: number;
  readonly salesRepUserId: string | null;
  readonly totals: { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
  readonly lines: readonly {
    readonly quoteLineId: string;
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly listUnitPriceCents: number;
    readonly totalCents: number;
    readonly taxCategory: TaxCategory;
    readonly taxCents: number;
  }[];
  /** Resultado del control de crédito: aprobado o retenido con su solicitud de aprobación. */
  readonly creditHold: { readonly approvalRequestId: string } | null;
  readonly now: Date;
}

/** Número del pedido de venta de un marketplace: `MKT-000001` (secuencia propia). */
export const marketplaceOrderNumber = (sequence: number): string =>
  `MKT-${String(sequence).padStart(6, '0')}`;

/** Referencia externa del pedido de un marketplace: `<código de la cuenta>:<id del pedido>`. */
export const marketplaceReference = (accountCode: string, externalOrderId: string): string =>
  `${accountCode}:${externalOrderId}`;

/**
 * Pedido pagado en un marketplace, ya armado por `marketplaces` (doc 18 §5.2): líneas con su
 * variante, precio y descuento del marketplace e IGV calculado con la tasa vigente.
 */
export interface MarketplaceOrderInput {
  readonly number: string;
  readonly accountCode: string;
  readonly externalOrderId: string;
  readonly currency: string;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly buyer: Omit<BuyerData, 'ecommerceCustomerId'>;
  readonly shipTo: ShipTo;
  readonly shipping: ShippingChoice | null;
  readonly payment: PaymentData;
  readonly totals: SalesOrderTotals;
  readonly placedAt: Date;
  readonly approvedAt: Date;
  readonly lines: readonly {
    readonly externalLineId: string;
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCategory: TaxCategory;
    readonly taxCents: number;
  }[];
}

export interface DispatchPlan {
  readonly warehouseId: string;
  readonly lines: readonly SalesOrderLineProps[];
}

export class SalesOrder {
  private constructor(private props: SalesOrderProps) {}

  static restore(props: SalesOrderProps): SalesOrder {
    return new SalesOrder(props);
  }

  static fromEcommerce(input: {
    id: string;
    lineIds: readonly string[];
    order: PaidOrderInput;
  }): Result<SalesOrder, DomainError> {
    const { order } = input;
    if (order.lines.length === 0) {
      return err(DomainError.validation('sales.empty_order', 'El pedido no tiene líneas'));
    }
    const lines: SalesOrderLineProps[] = [];
    for (const [index, line] of order.lines.entries()) {
      if (line.variantId === null) {
        return err(
          DomainError.businessRule('sales.variant_missing', 'Una línea del pedido no tiene SKU del ERP', {
            sku: line.sku,
          }),
        );
      }
      const id = input.lineIds[index];
      if (id === undefined) throw new Error('Faltan ids para las líneas del pedido de venta');
      lines.push({
        id,
        lineNumber: index + 1,
        externalLineId: line.orderLineId,
        variantId: line.variantId,
        sku: line.sku,
        description: line.description,
        quantity: line.quantity,
        quantityShipped: 0,
        unitPriceCents: line.unitPriceCents,
        discountCents: line.discountCents,
        totalCents: line.totalCents,
        taxCategory: line.taxCategory,
        taxCents: line.taxCents,
        isGift: line.isGift,
        referenceUnitPriceCents: line.referenceUnitPriceCents,
        unitCostAtSaleCents: null,
        warehouseId: null,
      });
    }
    const t = order.totals;
    return ok(
      new SalesOrder({
        id: input.id,
        number: ecommerceOrderNumber(order.orderNumber),
        channel: 'ecommerce',
        externalReference: order.orderId,
        status: 'approved',
        currency: order.currency,
        warehouseId: null,
        invoiceKind: order.invoice.kind,
        buyer: {
          documentType: order.invoice.documentType,
          documentNumber: order.invoice.documentNumber,
          name: order.invoice.name,
          email: order.customer.email,
          phone: order.customer.phone,
          fiscalAddress: order.invoice.fiscalAddress,
          ecommerceCustomerId: order.customer.ecommerceCustomerId,
        },
        shipTo: order.shipTo,
        shipping: order.shipping,
        payment: order.payment,
        customerId: null,
        paymentTermsDays: 0,
        salesRepUserId: null,
        approvalRequestId: null,
        totals: {
          itemsSubtotalCents: t.itemsSubtotalCents,
          discountCents: t.itemsDiscountCents + t.orderDiscountCents,
          shippingCents: t.shippingCents - t.shippingDiscountCents,
          taxCents: t.taxCents,
          totalCents: t.totalCents,
        },
        placedAt: new Date(order.placedAt),
        approvedAt: new Date(order.paidAt),
        cancelledAt: null,
        cancelReason: null,
        lines,
        version: 0,
      }),
    );
  }

  /** Pedido de venta directa desde una cotización aceptada (líneas = las de la cotización). */
  static fromQuote(input: { id: string; lineIds: readonly string[]; quote: AcceptedQuoteInput }): SalesOrder {
    const { quote } = input;
    const lines = quote.lines.map((line, index): SalesOrderLineProps => {
      const id = input.lineIds[index];
      if (id === undefined) throw new Error('Faltan ids para las líneas del pedido de venta');
      return {
        id,
        lineNumber: index + 1,
        externalLineId: line.quoteLineId,
        variantId: line.variantId,
        sku: line.sku,
        description: line.description,
        quantity: line.quantity,
        quantityShipped: 0,
        unitPriceCents: line.listUnitPriceCents,
        discountCents: line.listUnitPriceCents * line.quantity - line.totalCents,
        totalCents: line.totalCents,
        taxCategory: line.taxCategory,
        taxCents: line.taxCents,
        isGift: false,
        referenceUnitPriceCents: null,
        unitCostAtSaleCents: null,
        warehouseId: null,
      };
    });
    return new SalesOrder({
      id: input.id,
      number: quote.number,
      channel: 'b2b',
      externalReference: quote.quoteId,
      status: quote.creditHold === null ? 'approved' : 'credit_hold',
      currency: 'PEN',
      warehouseId: null,
      invoiceKind: 'factura',
      buyer: { ...quote.buyer, documentType: 'ruc', ecommerceCustomerId: null },
      shipTo: quote.shipTo,
      shipping: null,
      payment: null,
      customerId: quote.customerId,
      paymentTermsDays: quote.paymentTermsDays,
      salesRepUserId: quote.salesRepUserId,
      approvalRequestId: quote.creditHold?.approvalRequestId ?? null,
      totals: {
        itemsSubtotalCents: quote.totals.subtotalCents,
        discountCents: quote.totals.discountCents,
        shippingCents: 0,
        taxCents: quote.totals.taxCents,
        totalCents: quote.totals.totalCents,
      },
      placedAt: quote.now,
      approvedAt: quote.now,
      cancelledAt: null,
      cancelReason: null,
      lines,
      version: 0,
    });
  }

  /** Pedido de venta de un marketplace: nace aprobado (el marketplace ya cobró). */
  static fromMarketplace(input: {
    id: string;
    lineIds: readonly string[];
    order: MarketplaceOrderInput;
  }): Result<SalesOrder, DomainError> {
    const { order } = input;
    if (order.lines.length === 0) {
      return err(DomainError.validation('sales.empty_order', 'El pedido no tiene líneas'));
    }
    const lines = order.lines.map((line, index): SalesOrderLineProps => {
      const id = input.lineIds[index];
      if (id === undefined) throw new Error('Faltan ids para las líneas del pedido de venta');
      return {
        ...line,
        id,
        lineNumber: index + 1,
        quantityShipped: 0,
        isGift: false,
        referenceUnitPriceCents: null,
        unitCostAtSaleCents: null,
        warehouseId: null,
      };
    });
    return ok(
      new SalesOrder({
        id: input.id,
        number: order.number,
        channel: 'marketplace',
        externalReference: marketplaceReference(order.accountCode, order.externalOrderId),
        status: 'approved',
        currency: order.currency,
        warehouseId: null,
        invoiceKind: order.invoiceKind,
        buyer: { ...order.buyer, ecommerceCustomerId: null },
        shipTo: order.shipTo,
        shipping: order.shipping,
        payment: order.payment,
        customerId: null,
        paymentTermsDays: 0,
        salesRepUserId: null,
        approvalRequestId: null,
        totals: order.totals,
        placedAt: order.placedAt,
        approvedAt: order.approvedAt,
        cancelledAt: null,
        cancelReason: null,
        lines,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get status(): SalesOrderStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): SalesOrderProps {
    return this.props;
  }

  /** Líneas sin almacén que aún hay que abastecer. */
  pendingAllocation(): readonly SalesOrderLineProps[] {
    if (['cancelled', 'credit_hold', 'rejected'].includes(this.props.status)) return [];
    return this.props.lines.filter(
      (line) => line.warehouseId === null && line.quantityShipped < line.quantity,
    );
  }

  /** Inventario asignó almacén a líneas (por su id externo). true si cambió algo. */
  applyAllocation(allocated: readonly { orderLineId: string; warehouseId: string }[]): boolean {
    const byLine = new Map(allocated.map((entry) => [entry.orderLineId, entry.warehouseId]));
    let changed = false;
    const lines = this.props.lines.map((line) => {
      const warehouseId = byLine.get(line.externalLineId);
      if (warehouseId === undefined || warehouseId === line.warehouseId) return line;
      changed = true;
      return { ...line, warehouseId };
    });
    if (!changed) return false;
    this.update({ lines });
    return true;
  }

  /**
   * Qué sale en el próximo despacho: las líneas con almacén no despachadas, de un almacén. Si el
   * pedido se abasteció desde varios, hay que indicar cuál.
   */
  planDispatch(warehouseId: string | null): Result<DispatchPlan, DomainError> {
    if (this.props.status === 'cancelled' || this.props.status === 'rejected') {
      return err(DomainError.conflict('sales.order_cancelled', 'El pedido está anulado'));
    }
    if (this.props.status === 'credit_hold') {
      return err(
        DomainError.conflict(
          'sales.credit_hold',
          'El pedido está retenido por crédito: espera la aprobación',
        ),
      );
    }
    const ready = this.props.lines.filter(
      (line) => line.warehouseId !== null && line.quantityShipped < line.quantity,
    );
    const warehouses = [...new Set(ready.map((line) => line.warehouseId as string))].sort();
    const chosen = warehouseId ?? (warehouses.length === 1 ? (warehouses[0] as string) : null);
    if (chosen === null && warehouses.length > 1) {
      return err(
        DomainError.validation(
          'sales.warehouse_required',
          'El pedido sale de varios almacenes: indica desde cuál despachas',
          { warehouses },
        ),
      );
    }
    const lines = ready.filter((line) => line.warehouseId === chosen);
    if (chosen === null || lines.length === 0) {
      return err(
        DomainError.businessRule(
          'sales.nothing_to_dispatch',
          'No hay líneas con stock asignado pendientes de despacho',
          { warehouseId },
        ),
      );
    }
    return ok({ warehouseId: chosen, lines });
  }

  /** Las líneas salieron enteras del almacén, con su costo de venta. */
  markDispatched(costs: ReadonlyMap<string, number>): void {
    const lines = this.props.lines.map((line) => {
      const cost = costs.get(line.id);
      return cost === undefined
        ? line
        : { ...line, quantityShipped: line.quantity, unitCostAtSaleCents: cost };
    });
    this.update({ lines });
  }

  /** Anula el pedido si no se despachó nada. false si ya estaba anulado. */
  /**
   * Se decidió la excepción de crédito: aprobada libera el pedido (falta asignar almacén);
   * rechazada o retirada lo deja `rejected`. false si no aplica (otra solicitud u otro estado).
   */
  resolveCreditHold(
    approvalRequestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    comment: string | null,
    now: Date,
  ): boolean {
    if (this.props.status !== 'credit_hold' || this.props.approvalRequestId !== approvalRequestId)
      return false;
    if (outcome === 'approved') {
      this.props = { ...this.props, status: 'approved', approvedAt: now, version: this.props.version + 1 };
      return true;
    }
    const label = outcome === 'rejected' ? 'Crédito rechazado' : 'Solicitud de crédito retirada';
    this.props = {
      ...this.props,
      status: 'rejected',
      cancelledAt: now,
      cancelReason: (comment === null ? label : `${label}: ${comment}`).slice(0, 250),
      version: this.props.version + 1,
    };
    return true;
  }

  cancel(reason: string, now: Date): Result<boolean, DomainError> {
    if (this.props.status === 'cancelled' || this.props.status === 'rejected') return ok(false);
    if (this.props.lines.some((line) => line.quantityShipped > 0)) {
      return err(
        DomainError.conflict(
          'sales.order_already_shipped',
          'El pedido ya salió del almacén: gestiónalo como devolución',
          { number: this.props.number },
        ),
      );
    }
    const trimmed = reason.trim().slice(0, 250);
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: now,
      cancelReason: trimmed.length > 0 ? trimmed : 'Anulado',
      version: this.props.version + 1,
    };
    return ok(true);
  }

  private update(changes: { lines: readonly SalesOrderLineProps[] }): void {
    const { lines } = changes;
    const shipped = lines.filter((line) => line.quantityShipped >= line.quantity).length;
    const anyShipped = lines.some((line) => line.quantityShipped > 0);
    const allAllocated = lines.every((line) => line.warehouseId !== null);
    const status: SalesOrderStatus =
      this.props.status === 'credit_hold'
        ? 'credit_hold'
        : shipped === lines.length
          ? 'shipped'
          : anyShipped
            ? 'partially_shipped'
            : allAllocated
              ? 'in_fulfillment'
              : 'approved';
    const warehouses = new Set(lines.map((line) => line.warehouseId));
    const [only] = warehouses;
    this.props = {
      ...this.props,
      lines,
      status,
      warehouseId: warehouses.size === 1 && only !== undefined ? only : null,
      version: this.props.version + 1,
    };
  }
}
