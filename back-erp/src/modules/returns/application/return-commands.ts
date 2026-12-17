import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type InspectionInput, ReturnReceipt, type ReturnReceiptProps } from '../domain/return-receipt';
import {
  RETURN_INSPECTION,
  RETURN_RECEIPT_QUERIES,
  RETURN_RECEIPT_REPOSITORY,
  RETURN_SOURCES,
  type ReturnInspection,
  type ReturnReceiptFilter,
  type ReturnReceiptQueries,
  type ReturnReceiptRepository,
  type ReturnReceiptRow,
  type ReturnSources,
} from './ports';

const notFound = () => err(DomainError.notFound('returns.not_found', 'No encontramos esa devolución'));

// ─── E-commerce ─────────────────────────────────────────────────────────────

/**
 * `ReturnRequested` (devolución aprobada en la tienda): abre la recepción `DEV-<n>` esperando el
 * producto en el almacén del que salió. Repetido = `duplicate`; si el pedido de venta aún no
 * existe o no registra el despacho → conflicto y la tienda reintenta.
 */
@Injectable()
export class ReturnRequestedEvents implements EcommerceEventHandler {
  readonly eventTypes = ['ReturnRequested'] as const;

  constructor(
    @Inject(RETURN_RECEIPT_REPOSITORY) private readonly receipts: ReturnReceiptRepository,
    @Inject(RETURN_SOURCES) private readonly sources: ReturnSources,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType !== 'ReturnRequested') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const payload = event.payload;
    if ((await this.receipts.findByExternal(payload.returnId)) !== null) return ok('duplicate');
    const source = await this.sources.forEcommerceOrder(payload.orderId);
    if (source === null) {
      return err(
        DomainError.conflict('returns.order_not_received', 'Aún no llega el pedido de esta devolución'),
      );
    }
    const built = ReturnReceipt.fromEcommerce({
      id: this.ids.next(),
      itemIds: payload.items.map(() => this.ids.next()),
      request: {
        returnId: payload.returnId,
        returnNumber: payload.returnNumber,
        orderId: payload.orderId,
        reason: {
          code: payload.reason.code,
          name: payload.reason.name,
          restockable: payload.reason.restockable,
          isDefect: payload.reason.isDefect,
        },
        comment: payload.comment,
        customer: payload.customer,
        items: payload.items,
        approvedAt: new Date(payload.approvedAt),
      },
      source,
      now: this.clock.now(),
    });
    if (!built.ok) return built;
    return ok((await this.receipts.create(built.value)) ? 'applied' : 'duplicate');
  }
}

// ─── Almacén ────────────────────────────────────────────────────────────────

export class InspectReturnCommand {
  constructor(
    readonly receiptId: string,
    readonly version: number,
    readonly input: Pick<InspectionInput, 'receivedAt' | 'items'>,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Inspección en el almacén: lo aceptado vuelve al stock y la tienda puede reembolsar. */
@CommandHandler(InspectReturnCommand)
export class InspectReturnHandler implements ICommandHandler<
  InspectReturnCommand,
  Result<ReturnReceiptProps, DomainError>
> {
  constructor(
    @Inject(RETURN_INSPECTION) private readonly inspection: ReturnInspection,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: InspectReturnCommand): Promise<Result<ReturnReceiptProps, DomainError>> {
    const now = this.clock.now();
    const staff = { userId: command.staff.userId, name: command.staff.name };
    const result = await this.inspection.inspect({
      receiptId: command.receiptId,
      expectedVersion: command.version,
      decide: (receipt) => receipt.inspect({ ...command.input, by: staff, now }),
      staff,
      now,
    });
    return result.ok ? ok(result.value.snapshot()) : result;
  }
}

export class ListReturnReceiptsQuery {
  constructor(readonly filter: ReturnReceiptFilter) {}
}

@QueryHandler(ListReturnReceiptsQuery)
export class ListReturnReceiptsHandler implements IQueryHandler<
  ListReturnReceiptsQuery,
  { items: ReturnReceiptRow[]; total: number }
> {
  constructor(@Inject(RETURN_RECEIPT_QUERIES) private readonly queries: ReturnReceiptQueries) {}

  execute(query: ListReturnReceiptsQuery): Promise<{ items: ReturnReceiptRow[]; total: number }> {
    return this.queries.list(query.filter);
  }
}

export class GetReturnReceiptQuery {
  constructor(readonly receiptId: string) {}
}

@QueryHandler(GetReturnReceiptQuery)
export class GetReturnReceiptHandler implements IQueryHandler<
  GetReturnReceiptQuery,
  Result<ReturnReceiptProps, DomainError>
> {
  constructor(@Inject(RETURN_RECEIPT_REPOSITORY) private readonly receipts: ReturnReceiptRepository) {}

  async execute(query: GetReturnReceiptQuery): Promise<Result<ReturnReceiptProps, DomainError>> {
    const receipt = await this.receipts.findById(query.receiptId);
    return receipt === null ? notFound() : ok(receipt.snapshot());
  }
}
