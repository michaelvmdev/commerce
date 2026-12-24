import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type B2bCustomer, type B2bCustomerStatus, type CreditStatus } from '../domain/b2b-customer';
import { type PricedVariant, type Quote, type QuoteStatus } from '../domain/quote';
import { type SalesOrder } from '../domain/sales-order';

/** Clientes B2B (fila `customers` con `kind = b2b`). */
export interface B2bCustomerRepository {
  findById(id: string): Promise<B2bCustomer | null>;
  /**
   * Crea el cliente. Si ya hay un cliente B2C con ese RUC (compró en la tienda con factura), lo
   * **convierte** en B2B conservando su id. `exists` si ya era B2B.
   */
  create(
    customer: B2bCustomer,
  ): Promise<{ outcome: 'created' | 'upgraded' | 'exists'; id: string; version: number }>;
  /** Datos, contactos, estado y crédito. false si otro guardó antes (versión distinta). */
  save(customer: B2bCustomer, expectedVersion: number): Promise<boolean>;
}

export interface QuoteRepository {
  findById(id: string): Promise<Quote | null>;
  /** `COT-000001` de la secuencia `quote_number_seq`. */
  nextNumber(): Promise<string>;
  create(quote: Quote): Promise<void>;
  /** false si otro guardó antes (versión distinta). */
  save(quote: Quote, expectedVersion: number): Promise<boolean>;
  /** Marca vencidas las enviadas con la validez pasada (barrido diario). */
  expireDue(today: IsoDate, limit: number): Promise<number>;
}

export interface ShipToPlace {
  readonly department: string;
  readonly province: string;
  readonly district: string;
}

/** Datos de otros módulos que necesitan las cotizaciones. */
export interface B2bDirectory {
  /**
   * Precio vigente **con IGV** de cada SKU para la cantidad pedida: la lista acordada del cliente
   * (escala por cantidad mínima y vigencia) y, si no tiene el SKU, la `DEFAULT`.
   */
  prices(
    lines: readonly { variantId: string; quantity: number }[],
    priceListId: string | null,
    igvBasisPoints: number,
    on: Date,
  ): Promise<Map<string, PricedVariant>>;
  /** Tasa del IGV vigente en puntos básicos (`settings`); null si no hay. */
  igvRateBasisPoints(on: IsoDate): Promise<number | null>;
  priceListActive(id: string): Promise<boolean>;
  /** Usuario activo del personal (vendedor asignado). */
  activeUser(id: string): Promise<boolean>;
  place(ubigeoCode: string): Promise<ShipToPlace | null>;
}

/** Lo que mira el control de crédito de un pedido (doc 15 §4.2 y §7). */
export interface CreditFacts {
  /** Por cobrar abierto del cliente + pedidos B2B vigentes aún sin facturar. */
  readonly exposureCents: number;
  /** Cuotas vencidas hace más de `credit_overdue_grace_days` sin pagar. */
  readonly overdueCents: number;
  readonly oldestOverdueOn: IsoDate | null;
}

export interface CreditLedger {
  facts(customerId: string, today: IsoDate): Promise<CreditFacts>;
}

/**
 * Aceptar una cotización en **una transacción**: bloquea la cotización, valida su versión, la marca
 * aceptada (`Quote.accept`) y crea el pedido de venta con el número `VD-` de la secuencia.
 */
export interface QuoteConversion {
  convert(input: {
    readonly quoteId: string;
    readonly expectedVersion: number;
    readonly today: IsoDate;
    readonly build: (quote: Quote, number: string) => SalesOrder;
  }): Promise<Result<{ order: SalesOrder; quoteVersion: number }, DomainError>>;
}

export const B2B_CUSTOMER_REPOSITORY = Symbol('B2bCustomerRepository');
export const QUOTE_REPOSITORY = Symbol('QuoteRepository');
export const B2B_DIRECTORY = Symbol('B2bDirectory');
export const CREDIT_LEDGER = Symbol('CreditLedger');
export const QUOTE_CONVERSION = Symbol('QuoteConversion');

// ─── Consultas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface B2bCustomerRow {
  readonly id: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly status: B2bCustomerStatus;
  readonly creditStatus: CreditStatus | null;
  readonly creditLimitCents: number;
  readonly paymentTermsDays: number;
  readonly creditRequestPending: boolean;
  readonly salesRepUserId: string | null;
  readonly version: number;
}

export interface B2bCustomerDetail extends B2bCustomerRow {
  readonly customer: ReturnType<B2bCustomer['snapshot']>;
  readonly credit: CreditFacts & { readonly availableCents: number };
  readonly openQuotes: number;
  readonly openOrders: number;
}

export interface QuoteRow {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerDocument: string;
  /** Estado efectivo (una enviada con la validez pasada se ve vencida). */
  readonly status: QuoteStatus;
  readonly validUntil: IsoDate;
  readonly totalCents: number;
  readonly salesRepUserId: string | null;
  readonly convertedSalesOrderId: string | null;
  readonly createdAt: Date;
  readonly version: number;
}

export interface QuoteFilter {
  readonly q: string | null;
  readonly status: QuoteStatus | null;
  readonly customerId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface B2bCustomerFilter {
  readonly q: string | null;
  readonly status: B2bCustomerStatus | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface B2bReadModel {
  customers(filter: B2bCustomerFilter): Promise<Page<B2bCustomerRow>>;
  quotes(filter: QuoteFilter, today: IsoDate): Promise<Page<QuoteRow>>;
  /** Pedidos y cotizaciones abiertos del cliente. */
  openCounts(customerId: string): Promise<{ quotes: number; orders: number }>;
  customerNames(ids: readonly string[]): Promise<Map<string, { name: string; document: string }>>;
}

export const B2B_READ_MODEL = Symbol('B2bReadModel');
