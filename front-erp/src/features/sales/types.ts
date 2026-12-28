export interface SalesOrderRow {
  readonly id: string;
  readonly number: string;
  readonly channel: string;
  readonly status: string;
  readonly customerName: string | null;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly totalCents: number;
  readonly currency: string;
  readonly lines: number;
  readonly pendingAllocation: number;
  readonly placedAt: string;
  readonly approvedAt: string | null;
}

export interface ShipTo {
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly department?: string;
  readonly province?: string;
  readonly district?: string;
  readonly addressLine1: string;
  readonly addressLine2?: string | null;
  readonly reference?: string | null;
}

export interface SalesOrderDetail {
  readonly id: string;
  readonly number: string;
  readonly channel: string;
  readonly externalReference: string | null;
  readonly status: string;
  readonly currency: string;
  readonly customer: {
    readonly id: string;
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
    readonly email: string | null;
    readonly phone: string | null;
  };
  readonly invoiceKind: 'boleta' | 'factura';
  readonly shipTo: ShipTo | null;
  readonly shipping: {
    readonly methodName: string;
    readonly priceCents: number;
    readonly discountCents: number;
    readonly estimatedFrom: string | null;
    readonly estimatedTo: string | null;
  } | null;
  readonly payment: {
    readonly provider: string;
    readonly method: string;
    readonly chargeId: string;
    readonly amountCents: number;
    readonly cardBrand: string | null;
    readonly cardLast4: string | null;
  } | null;
  readonly totals: {
    readonly itemsSubtotalCents: number;
    readonly discountCents: number;
    readonly shippingCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly warehouse: { readonly id: string; readonly code: string } | null;
  readonly placedAt: string;
  readonly approvedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancelReason: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly lineNumber: number;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly quantityShipped: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCents: number;
    readonly isGift: boolean;
    readonly reservation: { readonly status: string; readonly warehouseCode: string | null } | null;
  }[];
  readonly shipments: readonly ShipmentSummary[];
  readonly invoices: readonly {
    readonly id: string;
    readonly docType: string;
    readonly number: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  readonly version: number;
}

export interface ShipmentSummary {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly warehouseCode: string;
  readonly carrier: { readonly code: string; readonly name: string } | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly dispatchedAt: string | null;
  readonly deliveredAt: string | null;
  readonly receivedBy: string | null;
  readonly version: number;
  readonly items: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly quantity: number;
  }[];
}

export interface ShipmentRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly customerName: string | null;
  readonly destination: string | null;
  readonly warehouseCode: string;
  readonly carrier: { readonly code: string; readonly name: string } | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly estimatedTo: string | null;
  readonly dispatchedAt: string | null;
  readonly deliveredAt: string | null;
  readonly version: number;
}

export interface Carrier {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly trackingUrlTemplate: string | null;
  readonly isActive: boolean;
}
