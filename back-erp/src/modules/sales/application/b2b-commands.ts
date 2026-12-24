import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { formatSoles } from '../../../shared/application/formatting';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type ApprovalRef,
  ApprovalRequestClosed,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { ReleaseOrderStockCommand } from '../../inventory/application/reservation-commands';
import {
  B2bCustomer,
  type B2bCustomerInput,
  type ContactInput,
  creditCheck,
  type CreditHoldReason,
} from '../domain/b2b-customer';
import { Quote, type QuoteLineInput } from '../domain/quote';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../domain/repositories';
import { SalesOrder } from '../domain/sales-order';
import {
  B2B_CUSTOMER_REPOSITORY,
  B2B_DIRECTORY,
  type B2bCustomerRepository,
  type B2bDirectory,
  CREDIT_LEDGER,
  type CreditLedger,
  QUOTE_CONVERSION,
  QUOTE_REPOSITORY,
  type QuoteConversion,
  type QuoteRepository,
} from './b2b-ports';
import { allocate } from './sales-commands';

export const CUSTOMER_CREDIT_APPROVAL = 'customer_credit';
export const SALES_DISCOUNT_APPROVAL = 'sales_discount';
export const SALES_ORDER_CREDIT_APPROVAL = 'sales_order_credit';

export interface VersionRef {
  readonly id: string;
  readonly version: number;
}

const staffRef = (staff: AuthenticatedStaff) => ({ userId: staff.userId, name: staff.name });

const customerNotFound = () => err(DomainError.notFound('sales.customer_not_found', 'El cliente no existe'));
const quoteNotFound = () => err(DomainError.notFound('sales.quote_not_found', 'La cotización no existe'));
const versionMismatch = (what: string, version: number) =>
  err(
    DomainError.conflict('sales.version_mismatch', `Otro usuario modificó ${what}: recárgalo`, {
      currentVersion: version,
    }),
  );

/** Lista de precios activa y vendedor activo, si vienen. */
async function checkReferences(
  directory: B2bDirectory,
  data: B2bCustomerInput,
): Promise<Result<void, DomainError>> {
  if (
    data.priceListId !== undefined &&
    data.priceListId !== null &&
    !(await directory.priceListActive(data.priceListId))
  )
    return err(
      DomainError.validation('sales.price_list_not_found', 'La lista de precios no existe o está inactiva'),
    );
  if (
    data.salesRepUserId !== undefined &&
    data.salesRepUserId !== null &&
    !(await directory.activeUser(data.salesRepUserId))
  )
    return err(DomainError.validation('sales.sales_rep_not_found', 'El vendedor no existe o está inactivo'));
  return ok(undefined);
}

// ─── Clientes B2B ────────────────────────────────────────────────────────────

export class CreateB2bCustomerCommand {
  constructor(
    readonly documentNumber: string,
    readonly data: B2bCustomerInput,
    readonly contacts: readonly ContactInput[],
  ) {}
}

@CommandHandler(CreateB2bCustomerCommand)
export class CreateB2bCustomerHandler implements ICommandHandler<
  CreateB2bCustomerCommand,
  Result<VersionRef & { upgraded: boolean }, DomainError>
> {
  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(B2B_DIRECTORY) private readonly directory: B2bDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(
    command: CreateB2bCustomerCommand,
  ): Promise<Result<VersionRef & { upgraded: boolean }, DomainError>> {
    const built = B2bCustomer.create({
      id: this.ids.next(),
      documentNumber: command.documentNumber,
      data: command.data,
      contacts: command.contacts,
      contactIds: command.contacts.map(() => this.ids.next()),
    });
    if (!built.ok) return built;
    const refs = await checkReferences(this.directory, command.data);
    if (!refs.ok) return refs;
    const saved = await this.customers.create(built.value);
    if (saved.outcome === 'exists')
      return err(
        DomainError.conflict('sales.customer_exists', 'Ya hay un cliente B2B con ese RUC', {
          customerId: saved.id,
        }),
      );
    // Un cliente B2C con ese RUC (compró en la tienda con factura) conserva su id al convertirse.
    return ok({ id: saved.id, version: saved.version, upgraded: saved.outcome === 'upgraded' });
  }
}

export class UpdateB2bCustomerCommand {
  constructor(
    readonly customerId: string,
    readonly version: number,
    readonly data: B2bCustomerInput,
    readonly contacts: readonly ContactInput[],
  ) {}
}

@CommandHandler(UpdateB2bCustomerCommand)
export class UpdateB2bCustomerHandler implements ICommandHandler<
  UpdateB2bCustomerCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(B2B_DIRECTORY) private readonly directory: B2bDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: UpdateB2bCustomerCommand): Promise<Result<VersionRef, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    if (customer.version !== command.version) return versionMismatch('el cliente', customer.version);
    const refs = await checkReferences(this.directory, command.data);
    if (!refs.ok) return refs;
    const updated = customer.update(
      command.data,
      command.contacts,
      command.contacts.map(() => this.ids.next()),
    );
    if (!updated.ok) return updated;
    if (!(await this.customers.save(customer, command.version)))
      return versionMismatch('el cliente', command.version);
    return ok({ id: customer.id, version: customer.version });
  }
}

export class SetB2bCustomerBlockedCommand {
  constructor(
    readonly customerId: string,
    readonly version: number,
    readonly blocked: boolean,
  ) {}
}

@CommandHandler(SetB2bCustomerBlockedCommand)
export class SetB2bCustomerBlockedHandler implements ICommandHandler<
  SetB2bCustomerBlockedCommand,
  Result<VersionRef, DomainError>
> {
  constructor(@Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository) {}

  async execute(command: SetB2bCustomerBlockedCommand): Promise<Result<VersionRef, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    if (customer.version !== command.version) return versionMismatch('el cliente', customer.version);
    const changed = customer.setBlocked(command.blocked);
    if (!changed.ok) return changed;
    if (changed.value && !(await this.customers.save(customer, command.version)))
      return versionMismatch('el cliente', command.version);
    return ok({ id: customer.id, version: customer.version });
  }
}

/**
 * Retención por cobranza (doc 15 §7 y §8.4): la pide `receivables` cuando la secuencia de cobranza
 * llega a un paso que bloquea el crédito, y la levanta cuando ya no debe nada en ese tramo. Un
 * cliente bloqueado a mano sigue bloqueado. `changed` = si cambió el estado.
 */
export class SetCollectionsHoldCommand {
  constructor(
    readonly customerId: string,
    readonly hold: boolean,
  ) {}
}

@CommandHandler(SetCollectionsHoldCommand)
export class SetCollectionsHoldHandler implements ICommandHandler<
  SetCollectionsHoldCommand,
  Result<{ changed: boolean }, DomainError>
> {
  constructor(@Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository) {}

  async execute(command: SetCollectionsHoldCommand): Promise<Result<{ changed: boolean }, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    const version = customer.version;
    const changed = command.hold ? customer.holdForCollections() : customer.releaseCollectionsHold();
    if (changed && !(await this.customers.save(customer, version)))
      return versionMismatch('el cliente', version);
    return ok({ changed });
  }
}

export class RequestCustomerCreditCommand {
  constructor(
    readonly customerId: string,
    readonly version: number,
    readonly request: {
      limitCents: number;
      termsDays: number;
      reviewOn: IsoDate | null;
      notes: string | null;
    },
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Pide (o amplía, o reactiva) la línea de crédito: aprobación `customer_credit` por el límite pedido
 * (semilla: `admin`). Sin política aplicable se aprueba al instante.
 */
@CommandHandler(RequestCustomerCreditCommand)
export class RequestCustomerCreditHandler implements ICommandHandler<
  RequestCustomerCreditCommand,
  Result<VersionRef & { approvalRequestId: string; approvalStatus: string }, DomainError>
> {
  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: RequestCustomerCreditCommand,
  ): Promise<Result<VersionRef & { approvalRequestId: string; approvalStatus: string }, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    if (customer.version !== command.version) return versionMismatch('el cliente', customer.version);
    const now = this.clock.now();
    const request = B2bCustomer.validateCreditRequest({ ...command.request, today: limaDate(now) });
    if (!request.ok) return request;
    const props = customer.snapshot();
    if ((props.credit?.request ?? null) !== null)
      return err(
        DomainError.conflict('sales.credit_request_pending', 'Ya hay una solicitud de crédito en curso'),
      );
    const current = props.credit?.status === 'active' ? props.credit : null;
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: CUSTOMER_CREDIT_APPROVAL,
        documentId: customer.id,
        documentVersion: customer.version,
        title: `Crédito para ${props.legalName} — ${formatSoles(request.value.limitCents)} a ${request.value.termsDays} días`,
        summary: [
          { label: 'Cliente', value: `${props.legalName} (RUC ${props.documentNumber})` },
          {
            label: 'Línea vigente',
            value:
              current === null
                ? 'Ninguna (contado)'
                : `${formatSoles(current.limitCents)} a ${current.termsDays} días`,
          },
          { label: 'Límite pedido', value: formatSoles(request.value.limitCents) },
          { label: 'Plazo pedido', value: `${request.value.termsDays} días` },
          { label: 'Sustento', value: request.value.notes ?? '—' },
        ],
        amountCents: request.value.limitCents,
        currency: 'PEN',
        discountPercent: null,
        requestedBy: staffRef(command.staff),
      }),
    );
    if (!approval.ok) return approval;
    const opened = customer.requestCredit({ ...request.value, approvalRequestId: approval.value.id });
    if (!opened.ok) return opened;
    if (approval.value.status === 'approved') {
      customer.resolveCreditRequest(approval.value.id, 'approved', command.staff.userId, now);
    }
    if (!(await this.customers.save(customer, command.version))) {
      if (approval.value.status === 'pending') {
        await this.commandBus.execute(
          new CancelApprovalCommand(
            approval.value.id,
            approval.value.version,
            'El cliente cambió',
            command.staff,
          ),
        );
      }
      return versionMismatch('el cliente', command.version);
    }
    return ok({
      id: customer.id,
      version: customer.version,
      approvalRequestId: approval.value.id,
      approvalStatus: approval.value.status,
    });
  }
}

export class SuspendCustomerCreditCommand {
  constructor(
    readonly customerId: string,
    readonly version: number,
    readonly reason: string | null,
  ) {}
}

@CommandHandler(SuspendCustomerCreditCommand)
export class SuspendCustomerCreditHandler implements ICommandHandler<
  SuspendCustomerCreditCommand,
  Result<VersionRef, DomainError>
> {
  constructor(@Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository) {}

  async execute(command: SuspendCustomerCreditCommand): Promise<Result<VersionRef, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    if (customer.version !== command.version) return versionMismatch('el cliente', customer.version);
    const suspended = customer.suspendCredit(command.reason);
    if (!suspended.ok) return suspended;
    if (!suspended.value)
      return err(
        DomainError.conflict('sales.credit_not_active', 'El cliente no tiene una línea de crédito activa'),
      );
    if (!(await this.customers.save(customer, command.version)))
      return versionMismatch('el cliente', command.version);
    return ok({ id: customer.id, version: customer.version });
  }
}

// ─── Cotizaciones ────────────────────────────────────────────────────────────

export interface QuoteDraftCommandInput {
  readonly lines: readonly QuoteLineInput[];
  readonly validUntil: IsoDate | null;
  readonly terms: string | null;
}

/** Precios, IGV y fecha para armar o editar el borrador. */
async function draftInput(
  directory: B2bDirectory,
  ids: IdGenerator,
  input: QuoteDraftCommandInput,
  priceListId: string | null,
  now: Date,
) {
  const today = limaDate(now);
  const igvBasisPoints = await directory.igvRateBasisPoints(today);
  if (igvBasisPoints === null)
    return err(
      DomainError.conflict('sales.igv_rate_missing', 'Falta la tasa del IGV vigente en la configuración'),
    );
  const prices = await directory.prices(input.lines, priceListId, igvBasisPoints, now);
  return ok({
    lines: input.lines,
    lineIds: input.lines.map(() => ids.next()),
    prices,
    validUntil: input.validUntil,
    today,
    terms: input.terms,
    igvBasisPoints,
  });
}

export class CreateQuoteCommand {
  constructor(
    readonly customerId: string,
    readonly input: QuoteDraftCommandInput,
    readonly salesRepUserId: string | null,
  ) {}
}

@CommandHandler(CreateQuoteCommand)
export class CreateQuoteHandler implements ICommandHandler<
  CreateQuoteCommand,
  Result<VersionRef & { number: string }, DomainError>
> {
  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(B2B_DIRECTORY) private readonly directory: B2bDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CreateQuoteCommand): Promise<Result<VersionRef & { number: string }, DomainError>> {
    const customer = await this.customers.findById(command.customerId);
    if (customer === null) return customerNotFound();
    const sellable = customer.canSell();
    if (!sellable.ok) return sellable;
    const props = customer.snapshot();
    const salesRep = command.salesRepUserId ?? props.salesRepUserId;
    if (command.salesRepUserId !== null && !(await this.directory.activeUser(command.salesRepUserId)))
      return err(
        DomainError.validation('sales.sales_rep_not_found', 'El vendedor no existe o está inactivo'),
      );
    const input = await draftInput(
      this.directory,
      this.ids,
      command.input,
      props.priceListId,
      this.clock.now(),
    );
    if (!input.ok) return input;
    const quote = Quote.create({
      ...input.value,
      id: this.ids.next(),
      number: await this.quotes.nextNumber(),
      customerId: customer.id,
      priceListId: props.priceListId,
      salesRepUserId: salesRep,
    });
    if (!quote.ok) return quote;
    await this.quotes.create(quote.value);
    return ok({ id: quote.value.id, version: 0, number: quote.value.snapshot().number });
  }
}

export class UpdateQuoteCommand {
  constructor(
    readonly quoteId: string,
    readonly version: number,
    readonly input: QuoteDraftCommandInput,
  ) {}
}

@CommandHandler(UpdateQuoteCommand)
export class UpdateQuoteHandler implements ICommandHandler<
  UpdateQuoteCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(B2B_DIRECTORY) private readonly directory: B2bDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: UpdateQuoteCommand): Promise<Result<VersionRef, DomainError>> {
    const quote = await this.quotes.findById(command.quoteId);
    if (quote === null) return quoteNotFound();
    if (quote.version !== command.version) return versionMismatch('la cotización', quote.version);
    // Precios de hoy: un borrador se vuelve a preciar al editarse.
    const input = await draftInput(
      this.directory,
      this.ids,
      command.input,
      quote.snapshot().priceListId,
      this.clock.now(),
    );
    if (!input.ok) return input;
    const edited = quote.edit(input.value);
    if (!edited.ok) return edited;
    if (!(await this.quotes.save(quote, command.version)))
      return versionMismatch('la cotización', command.version);
    return ok({ id: quote.id, version: quote.version });
  }
}

export class SubmitQuoteCommand {
  constructor(
    readonly quoteId: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Enviar al cliente: aprobación `sales_discount` con el mayor descuento (o desconocido si alguna
 * línea perfora el precio mínimo). Sin política aplicable, queda enviada al instante.
 */
@CommandHandler(SubmitQuoteCommand)
export class SubmitQuoteHandler implements ICommandHandler<
  SubmitQuoteCommand,
  Result<VersionRef & { status: string; approvalRequestId: string }, DomainError>
> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: SubmitQuoteCommand,
  ): Promise<Result<VersionRef & { status: string; approvalRequestId: string }, DomainError>> {
    const quote = await this.quotes.findById(command.quoteId);
    if (quote === null) return quoteNotFound();
    if (quote.version !== command.version) return versionMismatch('la cotización', quote.version);
    const props = quote.snapshot();
    if (props.status !== 'draft')
      return err(
        DomainError.conflict(
          'sales.invalid_quote_status',
          `La cotización ya está en estado ${props.status}`,
          {
            status: props.status,
          },
        ),
      );
    const customer = await this.customers.findById(props.customerId);
    if (customer === null) return customerNotFound();
    const sellable = customer.canSell();
    if (!sellable.ok) return sellable;
    const facts = quote.approvalFacts();
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: SALES_DISCOUNT_APPROVAL,
        documentId: quote.id,
        documentVersion: quote.version,
        title: `Cotización ${props.number} — ${customer.snapshot().legalName}`,
        summary: [
          {
            label: 'Cliente',
            value: `${customer.snapshot().legalName} (RUC ${customer.snapshot().documentNumber})`,
          },
          { label: 'Total con IGV', value: formatSoles(props.totals.totalCents) },
          { label: 'Descuento total', value: formatSoles(props.totals.discountCents) },
          {
            label: 'Mayor descuento por línea',
            value: facts.discountPercent === null ? 'Bajo el precio mínimo' : `${facts.discountPercent} %`,
          },
          { label: 'Válida hasta', value: props.validUntil },
        ],
        amountCents: facts.amountCents,
        currency: 'PEN',
        discountPercent: facts.discountPercent,
        requestedBy: staffRef(command.staff),
      }),
    );
    if (!approval.ok) return approval;
    const submitted = quote.submit(
      approval.value.id,
      approval.value.status === 'approved',
      limaDate(this.clock.now()),
    );
    if (!submitted.ok || !(await this.quotes.save(quote, command.version))) {
      if (approval.value.status === 'pending') {
        await this.commandBus.execute(
          new CancelApprovalCommand(
            approval.value.id,
            approval.value.version,
            'La cotización cambió',
            command.staff,
          ),
        );
      }
      return submitted.ok ? versionMismatch('la cotización', command.version) : submitted;
    }
    return ok({
      id: quote.id,
      version: quote.version,
      status: quote.status,
      approvalRequestId: approval.value.id,
    });
  }
}

export class RejectQuoteCommand {
  constructor(
    readonly quoteId: string,
    readonly version: number,
    readonly reason: string,
  ) {}
}

/** El cliente no la aceptó. */
@CommandHandler(RejectQuoteCommand)
export class RejectQuoteHandler implements ICommandHandler<
  RejectQuoteCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RejectQuoteCommand): Promise<Result<VersionRef, DomainError>> {
    const quote = await this.quotes.findById(command.quoteId);
    if (quote === null) return quoteNotFound();
    if (quote.version !== command.version) return versionMismatch('la cotización', quote.version);
    if (quote.effectiveStatus(limaDate(this.clock.now())) === 'expired')
      return err(DomainError.conflict('sales.quote_expired', 'La cotización ya venció'));
    const rejected = quote.reject(command.reason);
    if (!rejected.ok) return rejected;
    if (!(await this.quotes.save(quote, command.version)))
      return versionMismatch('la cotización', command.version);
    return ok({ id: quote.id, version: quote.version });
  }
}

export interface ShipToInput {
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly reference: string | null;
}

export interface AcceptedQuote {
  readonly quoteId: string;
  readonly quoteVersion: number;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly status: SalesOrder['status'];
  readonly creditHoldReasons: readonly CreditHoldReason[];
  readonly approvalRequestId: string | null;
  readonly pendingLines: number;
  readonly orderVersion: number;
}

export class AcceptQuoteCommand {
  constructor(
    readonly quoteId: string,
    readonly version: number,
    readonly shipTo: ShipToInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

const HOLD_LABELS: Record<CreditHoldReason, string> = {
  customer_on_hold: 'Cliente retenido por cobranza',
  over_limit: 'Supera el límite de crédito',
  overdue: 'Tiene deuda vencida',
};

function validateShipTo(input: ShipToInput): Result<ShipToInput, DomainError> {
  const name = input.recipientName.trim();
  const address = input.addressLine1.trim();
  const phone = input.phone.trim();
  if (name.length < 2 || name.length > 160 || address.length < 3 || address.length > 250)
    return err(
      DomainError.validation('sales.invalid_ship_to', 'Indica quién recibe y la dirección de entrega'),
    );
  if (!/^\+?[0-9 ()-]{6,20}$/.test(phone))
    return err(DomainError.validation('sales.invalid_ship_to', 'El teléfono de entrega no es válido'));
  const optional = (value: string | null, max: number) => {
    const text = value?.trim() ?? '';
    return text.length === 0 ? null : text.slice(0, max);
  };
  return ok({
    recipientName: name,
    phone,
    ubigeoCode: input.ubigeoCode.trim(),
    addressLine1: address,
    addressLine2: optional(input.addressLine2, 250),
    reference: optional(input.reference, 250),
  });
}

/**
 * El cliente aceptó: control de crédito (doc 15 §4.2) y, en una transacción, la cotización aceptada
 * y el pedido de venta `VD-` (`approved`, o `credit_hold` con la aprobación `sales_order_credit`).
 * Aprobado, se pide almacén a inventario (cualquier almacén activo).
 */
@CommandHandler(AcceptQuoteCommand)
export class AcceptQuoteHandler implements ICommandHandler<
  AcceptQuoteCommand,
  Result<AcceptedQuote, DomainError>
> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(B2B_DIRECTORY) private readonly directory: B2bDirectory,
    @Inject(CREDIT_LEDGER) private readonly credit: CreditLedger,
    @Inject(QUOTE_CONVERSION) private readonly conversion: QuoteConversion,
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: AcceptQuoteCommand): Promise<Result<AcceptedQuote, DomainError>> {
    const now = this.clock.now();
    const today = limaDate(now);
    const quote = await this.quotes.findById(command.quoteId);
    if (quote === null) return quoteNotFound();
    if (quote.version !== command.version) return versionMismatch('la cotización', quote.version);
    // Las reglas del agregado, sobre una copia (la definitiva va en la transacción).
    const probe = Quote.restore(quote.snapshot()).accept('probe', today);
    if (!probe.ok) return probe;
    const props = quote.snapshot();
    const customer = await this.customers.findById(props.customerId);
    if (customer === null) return customerNotFound();
    const sellable = customer.canSell();
    if (!sellable.ok) return sellable;
    const shipTo = validateShipTo(command.shipTo);
    if (!shipTo.ok) return shipTo;
    const place = await this.directory.place(shipTo.value.ubigeoCode);
    if (place === null)
      return err(DomainError.validation('sales.ubigeo_not_found', 'El distrito de entrega no existe'));

    const orderId = this.ids.next();
    const c = customer.snapshot();
    const facts = await this.credit.facts(customer.id, today);
    const reasons = creditCheck(customer, facts, props.totals.totalCents);
    let hold: ApprovalRef | null = null;
    if (reasons.length > 0) {
      const requested: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
        new RequestApprovalCommand({
          documentType: SALES_ORDER_CREDIT_APPROVAL,
          documentId: orderId,
          documentVersion: 0,
          title: `Pedido sobre el crédito — ${c.legalName} (${props.number})`,
          summary: [
            { label: 'Cliente', value: `${c.legalName} (RUC ${c.documentNumber})` },
            { label: 'Cotización', value: props.number },
            { label: 'Total del pedido', value: formatSoles(props.totals.totalCents) },
            { label: 'Límite', value: formatSoles(customer.creditLimitCents) },
            { label: 'Exposición actual', value: formatSoles(facts.exposureCents) },
            {
              label: 'Vencido',
              value:
                facts.overdueCents === 0
                  ? '—'
                  : `${formatSoles(facts.overdueCents)} desde ${facts.oldestOverdueOn}`,
            },
            { label: 'Motivo', value: reasons.map((reason) => HOLD_LABELS[reason]).join('; ') },
          ],
          amountCents: props.totals.totalCents,
          currency: 'PEN',
          discountPercent: null,
          requestedBy: staffRef(command.staff),
        }),
      );
      if (!requested.ok) return requested;
      hold = requested.value.status === 'approved' ? null : requested.value;
    }

    const converted = await this.conversion.convert({
      quoteId: quote.id,
      expectedVersion: command.version,
      today,
      build: (locked, number) => {
        const q = locked.snapshot();
        return SalesOrder.fromQuote({
          id: orderId,
          lineIds: q.lines.map(() => this.ids.next()),
          quote: {
            quoteId: q.id,
            number,
            customerId: c.id,
            buyer: {
              documentNumber: c.documentNumber,
              name: c.legalName,
              email: c.email ?? '',
              phone: c.phone ?? '',
              fiscalAddress: c.fiscalAddress,
            },
            shipTo: { ...shipTo.value, ...place },
            paymentTermsDays: customer.paymentTermsDays,
            salesRepUserId: q.salesRepUserId,
            totals: q.totals,
            lines: q.lines.map((line) => ({
              quoteLineId: line.id,
              variantId: line.variantId,
              sku: line.sku,
              description: line.description,
              quantity: line.quantity,
              listUnitPriceCents: line.listUnitPriceCents,
              totalCents: line.totalCents,
              taxCategory: line.taxCategory,
              taxCents: line.taxCents,
            })),
            creditHold: hold === null ? null : { approvalRequestId: hold.id },
            now,
          },
        });
      },
    });
    if (!converted.ok) {
      if (hold !== null) {
        await this.commandBus.execute(
          new CancelApprovalCommand(hold.id, hold.version, 'La cotización cambió', command.staff),
        );
      }
      return converted;
    }
    const order = converted.value.order;
    if (order.status === 'approved') await allocate(order, this.commandBus, this.orders);
    const s = order.snapshot();
    return ok({
      quoteId: quote.id,
      quoteVersion: converted.value.quoteVersion,
      salesOrderId: s.id,
      salesOrderNumber: s.number,
      status: s.status,
      creditHoldReasons: hold === null ? [] : reasons,
      approvalRequestId: s.approvalRequestId,
      pendingLines: order.pendingAllocation().length,
      orderVersion: s.version,
    });
  }
}

export class ExpireQuotesCommand {}

/** Barrido diario: las enviadas con la validez pasada quedan vencidas. */
@CommandHandler(ExpireQuotesCommand)
export class ExpireQuotesHandler implements ICommandHandler<ExpireQuotesCommand, { expired: number }> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<{ expired: number }> {
    return { expired: await this.quotes.expireDue(limaDate(this.clock.now()), 1_000) };
  }
}

// ─── Pedidos de venta directa ────────────────────────────────────────────────

export class CancelB2bOrderCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly reason: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Anula un pedido B2B si no salió nada y libera su stock (uno retenido se resuelve en Aprobaciones). */
@CommandHandler(CancelB2bOrderCommand)
export class CancelB2bOrderHandler implements ICommandHandler<
  CancelB2bOrderCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CancelB2bOrderCommand): Promise<Result<VersionRef, DomainError>> {
    const order = await this.orders.findById(command.orderId);
    if (order === null || order.snapshot().channel !== 'b2b')
      return err(DomainError.notFound('sales.order_not_found', 'El pedido de venta directa no existe'));
    if (order.version !== command.version) return versionMismatch('el pedido', order.version);
    const reason = command.reason.trim();
    if (reason.length < 3 || reason.length > 250)
      return err(DomainError.validation('sales.invalid_reason', 'Indica el motivo (de 3 a 250 caracteres)'));
    const s = order.snapshot();
    if (s.status === 'credit_hold')
      return err(
        DomainError.conflict(
          'sales.credit_hold_pending',
          'El pedido espera la aprobación de crédito: retira la solicitud en Aprobaciones',
          { approvalRequestId: s.approvalRequestId },
        ),
      );
    const cancelled = order.cancel(reason, this.clock.now());
    if (!cancelled.ok) return cancelled;
    if (!cancelled.value)
      return err(DomainError.conflict('sales.order_cancelled', 'El pedido ya está anulado'));
    await this.orders.save(order, command.version);
    await this.commandBus.execute(new ReleaseOrderStockCommand(s.externalReference, reason, 'b2b'));
    return ok({ id: order.id, version: order.version });
  }
}

// ─── Decisiones de aprobación ────────────────────────────────────────────────

/**
 * Aplica las aprobaciones de ventas: crédito del cliente, descuento de la cotización y excepción de
 * crédito del pedido (aprobado → se pide almacén). Ignora las automáticas (ya se aplicaron).
 */
@Injectable()
@EventsHandler(ApprovalRequestClosed)
export class SalesApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(SalesApprovalReactor.name);

  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.automatic) return;
    try {
      if (event.documentType === CUSTOMER_CREDIT_APPROVAL) await this.applyToCustomer(event);
      if (event.documentType === SALES_DISCOUNT_APPROVAL) await this.applyToQuote(event);
      if (event.documentType === SALES_ORDER_CREDIT_APPROVAL) await this.applyToOrder(event);
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }

  private async applyToCustomer(event: ApprovalRequestClosed): Promise<void> {
    const customer = await this.customers.findById(event.documentId);
    if (customer === null) return;
    const expected = customer.version;
    if (
      customer.resolveCreditRequest(
        event.requestId,
        event.outcome,
        event.decidedBy?.userId ?? null,
        this.clock.now(),
      )
    )
      await this.customers.save(customer, expected);
  }

  private async applyToQuote(event: ApprovalRequestClosed): Promise<void> {
    const quote = await this.quotes.findById(event.documentId);
    if (quote === null) return;
    const expected = quote.version;
    if (quote.resolveApproval(event.requestId, event.outcome, event.comment))
      await this.quotes.save(quote, expected);
  }

  private async applyToOrder(event: ApprovalRequestClosed): Promise<void> {
    const order = await this.orders.findById(event.documentId);
    if (order === null) return;
    const expected = order.version;
    if (!order.resolveCreditHold(event.requestId, event.outcome, event.comment, this.clock.now())) return;
    await this.orders.save(order, expected);
    if (order.status === 'approved') await allocate(order, this.commandBus, this.orders);
  }
}
