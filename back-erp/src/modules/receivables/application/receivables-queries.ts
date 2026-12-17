import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';

import { type DailySalesClosingProps } from '../domain/daily-closing';
import { type PspSettlementProps } from '../domain/psp-settlement';
import {
  type ClosingFilter,
  type Page,
  type ReceivableDetail,
  type ReceivableFilter,
  type ReceivableRow,
  RECEIVABLES_READ_MODEL,
  type ReceivablesReadModel,
  type SettlementFilter,
  type SettlementRow,
} from './ports';

export class ListReceivablesQuery {
  constructor(readonly filter: ReceivableFilter) {}
}

@QueryHandler(ListReceivablesQuery)
export class ListReceivablesHandler implements IQueryHandler<ListReceivablesQuery, Page<ReceivableRow>> {
  constructor(@Inject(RECEIVABLES_READ_MODEL) private readonly read: ReceivablesReadModel) {}

  execute(query: ListReceivablesQuery): Promise<Page<ReceivableRow>> {
    return this.read.listReceivables(query.filter);
  }
}

export class GetReceivableQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetReceivableQuery)
export class GetReceivableHandler implements IQueryHandler<GetReceivableQuery, ReceivableDetail | null> {
  constructor(@Inject(RECEIVABLES_READ_MODEL) private readonly read: ReceivablesReadModel) {}

  execute(query: GetReceivableQuery): Promise<ReceivableDetail | null> {
    return this.read.receivable(query.id);
  }
}

export class ListSettlementsQuery {
  constructor(readonly filter: SettlementFilter) {}
}

@QueryHandler(ListSettlementsQuery)
export class ListSettlementsHandler implements IQueryHandler<ListSettlementsQuery, Page<SettlementRow>> {
  constructor(@Inject(RECEIVABLES_READ_MODEL) private readonly read: ReceivablesReadModel) {}

  execute(query: ListSettlementsQuery): Promise<Page<SettlementRow>> {
    return this.read.listSettlements(query.filter);
  }
}

export class GetSettlementQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetSettlementQuery)
export class GetSettlementHandler implements IQueryHandler<GetSettlementQuery, PspSettlementProps | null> {
  constructor(@Inject(RECEIVABLES_READ_MODEL) private readonly read: ReceivablesReadModel) {}

  execute(query: GetSettlementQuery): Promise<PspSettlementProps | null> {
    return this.read.settlement(query.id);
  }
}

export class ListDailyClosingsQuery {
  constructor(readonly filter: ClosingFilter) {}
}

@QueryHandler(ListDailyClosingsQuery)
export class ListDailyClosingsHandler implements IQueryHandler<
  ListDailyClosingsQuery,
  Page<DailySalesClosingProps>
> {
  constructor(@Inject(RECEIVABLES_READ_MODEL) private readonly read: ReceivablesReadModel) {}

  execute(query: ListDailyClosingsQuery): Promise<Page<DailySalesClosingProps>> {
    return this.read.listClosings(query.filter);
  }
}
