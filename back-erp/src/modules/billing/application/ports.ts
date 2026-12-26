import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';
import {
  type BillableOrder,
  type BillingChannel,
  type BillingDocType,
  type Invoice,
  type InvoiceProps,
  type InvoiceStatus,
  type Numbering,
  type SubmissionOutcome,
  type WithholdingRule,
} from '../domain/invoice';

/** Evento de integración que se escribe en el outbox junto con el cambio. */
export interface BillingMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
}

export interface SeriesRequest {
  readonly docType: BillingDocType;
  readonly channel: BillingChannel;
  /** Primera letra obligatoria (`B`/`F` para las notas de crédito), o null. */
  readonly prefix: string | null;
}

export interface ClaimedInvoice {
  readonly invoice: Invoice;
  /** Estado del comprobante que modifica (notas), o null. */
  readonly referenceStatus: InvoiceStatus | null;
}

/** Un comprobante a guardar con la versión que se leyó (concurrencia optimista). */
export interface InvoiceChange {
  readonly invoice: Invoice;
  readonly expectedVersion: number;
}

export interface InvoiceRepository {
  findById(id: string): Promise<Invoice | null>;
  /** Boleta o factura no rechazada del pedido de venta (e-commerce: una por pedido). */
  findForSalesOrder(salesOrderId: string): Promise<Invoice | null>;
  /** Factura no rechazada del despacho (venta directa: una por despacho). */
  findForShipment(shipmentId: string): Promise<Invoice | null>;
  /** Despachos de venta directa sin factura vigente (los que falló emitir al despachar), los más antiguos primero. */
  shipmentsToInvoice(limit: number): Promise<string[]>;
  /** Nota de crédito de anulación (motivo 01) no rechazada del comprobante. */
  findAnnulmentOf(invoiceId: string): Promise<Invoice | null>;
  /** Nota de crédito no rechazada emitida por ese reembolso del e-commerce. */
  findByExternalReference(externalReference: string): Promise<Invoice | null>;
  /** Notas de crédito no rechazadas que modifican el comprobante (para saber cuánto queda). */
  creditNotesOf(invoiceId: string): Promise<Invoice[]>;
  /**
   * Toma el siguiente correlativo de la serie y guarda lo que arme `build`, **en la misma
   * transacción** (sin huecos: si algo falla, el número no se consume). `ok(null)` si otro
   * proceso ya emitió ese mismo comprobante (índice único). 422 `billing.series_missing` si no
   * hay serie activa.
   */
  issue(
    request: SeriesRequest,
    build: (numbering: Numbering) => Result<Invoice, DomainError>,
  ): Promise<Result<Invoice | null, DomainError>>;
  /**
   * Aparta hasta `limit` comprobantes pendientes cuyo turno llegó (`FOR UPDATE SKIP LOCKED`)
   * corriendo su próximo intento a `leaseUntil`, para que dos ejecuciones no los envíen a la vez.
   */
  claimDue(now: Date, limit: number, leaseUntil: Date): Promise<ClaimedInvoice[]>;
  /** Guarda cambios de estado, su historial y los eventos. `ConcurrencyConflictError` si otro escribió. */
  save(changes: readonly InvoiceChange[], messages: readonly BillingMessage[]): Promise<void>;
}

export const INVOICE_REPOSITORY = Symbol('InvoiceRepository');

/** Un despacho de venta directa listo para facturar: solo sus líneas y las condiciones del pedido. */
export interface BillableShipment {
  readonly shipmentId: string;
  readonly order: BillableOrder;
  /** Plazo del pedido (0 = contado). */
  readonly termsDays: number;
  readonly isWithholdingAgent: boolean;
}

/** Pedido de venta listo para facturar, buscado por el id del pedido en el e-commerce. */
export interface BillableOrders {
  forEcommerceOrder(orderId: string): Promise<BillableOrder | null>;
  /** Cualquier pedido de venta cobrado (marketplace); null si no existe o es de venta directa. */
  forSalesOrder(salesOrderId: string): Promise<BillableOrder | null>;
  /** null si el despacho no existe o no es de venta directa. */
  forShipment(shipmentId: string): Promise<BillableShipment | null>;
}

export const BILLABLE_ORDERS = Symbol('BillableOrders');

/** Tasa del IGV vigente (configuración con vigencia, nunca fija en el código). */
export interface TaxRates {
  igvRateBasisPoints(on: IsoDate): Promise<number | null>;
  /** Retención del IGV vigente (tasa y monto mínimo), o null si falta alguno. */
  withholdingRule(on: IsoDate): Promise<WithholdingRule | null>;
}

export const TAX_RATES = Symbol('TaxRates');

/** Datos del emisor (tabla `company`). */
export interface Issuer {
  readonly ruc: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly ubigeoCode: string | null;
}

export interface IssuerDirectory {
  current(): Promise<Issuer | null>;
}

export const ISSUER_DIRECTORY = Symbol('IssuerDirectory');

/** Lo que se envía al PSE/OSE. */
export interface ElectronicDocument {
  readonly issuer: Issuer;
  readonly invoice: InvoiceProps;
  readonly sunatDocCode: string;
}

/**
 * Puerto al PSE/OSE (proveedor pendiente de elegir; hoy un adaptador falso). Errores de red o
 * del proveedor se devuelven como `failed` (se reintenta); nunca lanza por un rechazo de SUNAT.
 */
export interface ElectronicInvoicing {
  readonly provider: string;
  submit(document: ElectronicDocument): Promise<SubmissionOutcome>;
  /** Consulta un comprobante ya recibido por el PSE (`sent`). */
  status(document: ElectronicDocument): Promise<SubmissionOutcome>;
}

export const ELECTRONIC_INVOICING = Symbol('ElectronicInvoicing');

/** Dispara el envío al PSE sin bloquear la respuesta (en Vercel, `waitUntil`). */
export interface SubmissionTrigger {
  trigger(): void;
}

export const SUBMISSION_TRIGGER = Symbol('SubmissionTrigger');
