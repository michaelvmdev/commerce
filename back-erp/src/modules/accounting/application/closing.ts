import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { formatSoles } from '../../../shared/application/formatting';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type ApprovalRef,
  ApprovalRequestClosed,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { decodeText, parseCsv } from '../../imports/domain/csv';
import { type ChecklistItem, evaluateChecklist } from '../domain/closing-checklist';
import {
  FX_GAIN_KEY,
  FX_LOSS_KEY,
  fixedDetermination,
  planRevaluation,
  revaluationEntry,
} from '../domain/fx-revaluation';
import { checkClose, periodRange } from '../domain/ledger';
import {
  approvalClosed,
  assertEditable,
  assertPostable,
  cancelled,
  type ManualEntryInput,
  type ManualEntryKind,
  type ManualEntryRecord,
  manualNumber,
  submitted,
  validateManualEntry,
} from '../domain/manual-entry';
import { readManualEntrySheet } from '../domain/manual-entry-sheet';
import {
  ACCOUNTING_CONFIG,
  ACCOUNTING_PERIODS,
  type AccountingConfig,
  type AccountingPeriods,
  CLOSING_FACTS,
  type ClosingFactsSource,
  FX_LEDGER,
  type FxLedger,
  MANUAL_ENTRIES,
  type ManualEntries,
  type ManualEntryFilters,
  type ManualEntryView,
  type Page,
  POSTING_ISSUES,
  POSTING_SOURCES,
  type PostingIssues,
  type PostingSources,
} from './ports';

/** Tipo de documento de la política de aprobación (semilla `02_iam_approvals.sql`). */
export const MANUAL_ENTRY_APPROVAL = 'manual_journal_entry';

const KIND_LABELS: Record<ManualEntryKind, string> = {
  manual: 'Ajuste',
  opening: 'Saldos de apertura',
  payroll: 'Planilla',
};

const notFound = () =>
  err(DomainError.notFound('accounting.manual_entry_not_found', 'El asiento manual no existe'));
const versionMismatch = () =>
  err(DomainError.conflict('accounting.version_mismatch', 'Otra persona cambió el asiento; recárguelo'));

async function current(
  entries: ManualEntries,
  id: string,
  version: number,
): Promise<Result<ManualEntryView, DomainError>> {
  const entry = await entries.find(id);
  if (entry === null) return notFound();
  if (entry.version !== version) return versionMismatch();
  return ok(entry);
}

async function validated(entries: ManualEntries, input: ManualEntryInput) {
  return validateManualEntry(input, await entries.catalog());
}

// ─── Registrar y editar ────────────────────────────────────────────────────

export class CreateManualEntryCommand {
  constructor(
    readonly input: ManualEntryInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(CreateManualEntryCommand)
export class CreateManualEntryHandler implements ICommandHandler<
  CreateManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(
    @Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input, staff }: CreateManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const content = await validated(this.entries, input);
    if (!content.ok) return content;
    return ok(await this.entries.create(this.ids.next(), content.value, staff.userId));
  }
}

export interface ManualEntryFile {
  readonly kind: ManualEntryKind;
  readonly journalCode: string;
  readonly date: ManualEntryInput['date'];
  readonly description: string;
  readonly content: Uint8Array;
}

/** El resumen de planilla o los saldos de apertura, desde la plantilla CSV: nace como borrador. */
export class ImportManualEntryCommand {
  constructor(
    readonly file: ManualEntryFile,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ImportManualEntryCommand)
export class ImportManualEntryHandler implements ICommandHandler<
  ImportManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(
    @Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ file, staff }: ImportManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const cells = parseCsv(decodeText(file.content));
    if (!cells.ok) return cells;
    const catalog = await this.entries.catalog();
    const lines = readManualEntrySheet(cells.value, catalog.costCenterCodes);
    if (!lines.ok) return lines;
    const content = validateManualEntry(
      {
        kind: file.kind,
        journalCode: file.journalCode,
        date: file.date,
        description: file.description,
        lines: lines.value,
      },
      catalog,
    );
    if (!content.ok) return content;
    return ok(await this.entries.create(this.ids.next(), content.value, staff.userId));
  }
}

export class UpdateManualEntryCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly input: ManualEntryInput,
  ) {}
}

@CommandHandler(UpdateManualEntryCommand)
export class UpdateManualEntryHandler implements ICommandHandler<
  UpdateManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  async execute({
    id,
    version,
    input,
  }: UpdateManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const entry = await current(this.entries, id, version);
    if (!entry.ok) return entry;
    const editable = assertEditable(entry.value);
    if (!editable.ok) return editable;
    const content = await validated(this.entries, input);
    if (!content.ok) return content;
    const next: ManualEntryRecord = { ...entry.value, ...content.value, statusReason: null };
    if ((await this.entries.save(next, version)) === 'changed') return versionMismatch();
    return ok((await this.entries.find(id))!);
  }
}

// ─── Aprobación por otra persona y contabilización ────────────────────────

export class SubmitManualEntryCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Doc 16 §12: un asiento manual lo aprueba alguien distinto de quien lo registra (el motor de
 * aprobaciones lo impide). Sin política aplicable no se contabiliza: 409.
 */
@CommandHandler(SubmitManualEntryCommand)
export class SubmitManualEntryHandler implements ICommandHandler<
  SubmitManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(
    @Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries,
    private readonly commandBus: CommandBus,
  ) {}

  async execute({
    id,
    version,
    staff,
  }: SubmitManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const entry = await current(this.entries, id, version);
    if (!entry.ok) return entry;
    const editable = assertEditable(entry.value);
    if (!editable.ok) return editable;
    // Las cuentas pudieron cambiar desde que se registró el borrador.
    const check = await validated(this.entries, {
      ...entry.value,
      lines: entry.value.lines as ManualEntryInput['lines'],
    });
    if (!check.ok) return check;
    const total = formatSoles(entry.value.totalCents);
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: MANUAL_ENTRY_APPROVAL,
        documentId: id,
        documentVersion: version,
        title: `Asiento manual ${manualNumber(entry.value.number)} — ${total}`,
        summary: [
          { label: 'Glosa', value: entry.value.description },
          { label: 'Tipo', value: KIND_LABELS[entry.value.kind] },
          { label: 'Fecha', value: entry.value.date },
          { label: 'Diario', value: entry.value.journalCode },
          { label: 'Total debe / haber', value: total },
          { label: 'Líneas', value: String(entry.value.lines.length) },
        ],
        amountCents: entry.value.totalCents,
        currency: 'PEN',
        discountPercent: null,
        requestedBy: { userId: staff.userId, name: staff.name },
      }),
    );
    if (!approval.ok) return approval;
    if (approval.value.status !== 'pending') {
      return err(
        DomainError.conflict(
          'accounting.approval_policy_missing',
          'No hay una política de aprobación de asientos manuales: siempre los aprueba otra persona',
        ),
      );
    }
    if ((await this.entries.save(submitted(entry.value, approval.value.id), version)) === 'changed') {
      await this.commandBus.execute(
        new CancelApprovalCommand(approval.value.id, approval.value.version, 'El asiento cambió', staff),
      );
      return versionMismatch();
    }
    return ok((await this.entries.find(id))!);
  }
}

/** Contabiliza (o reintenta, si el periodo estaba cerrado) un asiento aprobado. */
async function postApproved(
  entries: ManualEntries,
  entry: ManualEntryRecord,
  by: string,
): Promise<Result<ManualEntryView, DomainError>> {
  const postable = assertPostable(entry);
  if (!postable.ok) return postable;
  const posted = await entries.post(entry, by);
  if (posted === 'changed') return versionMismatch();
  if (!posted.ok) {
    await entries.save({ ...entry, statusReason: posted.error.message.slice(0, 500) }, entry.version);
    return posted;
  }
  return ok((await entries.find(entry.id))!);
}

@EventsHandler(ApprovalRequestClosed)
export class ManualEntryApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(ManualEntryApprovalReactor.name);

  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.automatic || event.documentType !== MANUAL_ENTRY_APPROVAL) return;
    try {
      const entry = await this.entries.find(event.documentId);
      if (entry === null) return;
      const next = approvalClosed(entry, event.requestId, event.outcome, event.comment);
      if (next === null || (await this.entries.save(next, entry.version)) === 'changed') return;
      if (next.status !== 'approved') return;
      const fresh = await this.entries.find(entry.id);
      const result = await postApproved(
        this.entries,
        fresh!,
        event.decidedBy?.userId ?? entry.createdByUserId,
      );
      if (!result.ok)
        this.logger.warn(`Asiento manual ${entry.id} aprobado sin contabilizar: ${result.error.message}`);
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }
}

export class PostManualEntryCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(PostManualEntryCommand)
export class PostManualEntryHandler implements ICommandHandler<
  PostManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  async execute({
    id,
    version,
    staff,
  }: PostManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const entry = await current(this.entries, id, version);
    if (!entry.ok) return entry;
    return postApproved(this.entries, entry.value, staff.userId);
  }
}

export class CancelManualEntryCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly reason: string,
  ) {}
}

@CommandHandler(CancelManualEntryCommand)
export class CancelManualEntryHandler implements ICommandHandler<
  CancelManualEntryCommand,
  Result<ManualEntryView, DomainError>
> {
  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  async execute({
    id,
    version,
    reason,
  }: CancelManualEntryCommand): Promise<Result<ManualEntryView, DomainError>> {
    const entry = await current(this.entries, id, version);
    if (!entry.ok) return entry;
    const next = cancelled(entry.value, reason);
    if (!next.ok) return next;
    if ((await this.entries.save(next.value, version)) === 'changed') return versionMismatch();
    return ok((await this.entries.find(id))!);
  }
}

export class ListManualEntriesQuery {
  constructor(
    readonly filters: ManualEntryFilters,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListManualEntriesQuery)
export class ListManualEntriesHandler implements IQueryHandler<
  ListManualEntriesQuery,
  Page<ManualEntryView>
> {
  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  execute({ filters, page, pageSize }: ListManualEntriesQuery): Promise<Page<ManualEntryView>> {
    return this.entries.list(filters, page, pageSize);
  }
}

export class GetManualEntryQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetManualEntryQuery)
export class GetManualEntryHandler implements IQueryHandler<
  GetManualEntryQuery,
  Result<ManualEntryView, DomainError>
> {
  constructor(@Inject(MANUAL_ENTRIES) private readonly entries: ManualEntries) {}

  async execute({ id }: GetManualEntryQuery): Promise<Result<ManualEntryView, DomainError>> {
    const entry = await this.entries.find(id);
    return entry === null ? notFound() : ok(entry);
  }
}

// ─── Diferencia de cambio de cierre ───────────────────────────────────────

export interface RevaluationResult {
  readonly entryId: string | null;
  readonly cuo: string | null;
  readonly lines: number;
  readonly gainCents: number;
  readonly lossCents: number;
  readonly rate: {
    readonly date: string;
    readonly source: string;
    readonly buy: string;
    readonly sell: string;
  } | null;
}

export class RevalueForeignCurrencyCommand {
  constructor(
    readonly year: number,
    readonly month: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RevalueForeignCurrencyCommand)
export class RevalueForeignCurrencyHandler implements ICommandHandler<
  RevalueForeignCurrencyCommand,
  Result<RevaluationResult, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_PERIODS) private readonly periods: AccountingPeriods,
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(FX_LEDGER) private readonly fx: FxLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    year,
    month,
    staff,
  }: RevalueForeignCurrencyCommand): Promise<Result<RevaluationResult, DomainError>> {
    const precheck = checkClose(await this.periods.period(year, month), limaDate(this.clock.now()), 0);
    if (!precheck.ok) return precheck;
    const { to } = periodRange(year, month);
    const balances = await this.fx.balances(to);
    const none: RevaluationResult = {
      entryId: null,
      cuo: null,
      lines: 0,
      gainCents: 0,
      lossCents: 0,
      rate: null,
    };
    if (balances.length === 0) return ok(none);
    const rate = await this.fx.rate(to);
    if (rate === null) {
      return err(
        DomainError.businessRule(
          'accounting.exchange_rate_missing',
          `Falta el tipo de cambio del dólar al ${to}`,
        ),
      );
    }
    const lines = planRevaluation(balances, rate);
    if (lines.length === 0) return ok({ ...none, rate });
    const determinations = await this.config.determinations();
    const gain = fixedDetermination(FX_GAIN_KEY, to, determinations);
    if (!gain.ok) return gain;
    const loss = fixedDetermination(FX_LOSS_KEY, to, determinations);
    if (!loss.ok) return loss;
    const draft = revaluationEntry(lines, { gain: gain.value, loss: loss.value }, to, rate, this.ids.next())!;
    const recorded = await this.fx.record(draft, lines, staff.userId);
    if (!recorded.ok) return recorded;
    return ok({
      entryId: recorded.value.id,
      cuo: recorded.value.cuo,
      lines: lines.length,
      gainCents: lines.reduce((sum, line) => sum + Math.max(line.differenceCents, 0), 0),
      lossCents: lines.reduce((sum, line) => sum + Math.max(-line.differenceCents, 0), 0),
      rate,
    });
  }
}

// ─── Lista de verificación del cierre ─────────────────────────────────────

/** Arma la lista con el estado actual (la usan la consulta y el cierre). */
@Injectable()
export class ClosingChecklistBuilder {
  constructor(
    @Inject(POSTING_SOURCES) private readonly sources: PostingSources,
    @Inject(POSTING_ISSUES) private readonly issues: PostingIssues,
    @Inject(FX_LEDGER) private readonly fx: FxLedger,
    @Inject(CLOSING_FACTS) private readonly facts: ClosingFactsSource,
  ) {}

  async build(year: number, month: number): Promise<ChecklistItem[]> {
    const { from, to } = periodRange(year, month);
    const [issues, waiting, balances, rate, part] = await Promise.all([
      this.issues.count(from, to),
      this.sources.waiting(from, to),
      this.fx.balances(to),
      this.fx.rate(to),
      this.facts.facts(from, to),
    ]);
    return evaluateChecklist({
      ...part,
      pendingPostings: issues + waiting.reduce((sum, w) => sum + w.count, 0),
      fx: {
        usdBalances: balances.length,
        rateMissing: balances.length > 0 && rate === null,
        pendingLines: rate === null ? 0 : planRevaluation(balances, rate).length,
      },
    });
  }
}

export class GetClosingChecklistQuery {
  constructor(
    readonly year: number,
    readonly month: number,
  ) {}
}

@QueryHandler(GetClosingChecklistQuery)
export class GetClosingChecklistHandler implements IQueryHandler<
  GetClosingChecklistQuery,
  Result<{ period: string; status: string; items: ChecklistItem[] }, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_PERIODS) private readonly periods: AccountingPeriods,
    private readonly checklist: ClosingChecklistBuilder,
  ) {}

  async execute({ year, month }: GetClosingChecklistQuery) {
    const period = await this.periods.period(year, month);
    if (period === null || month < 1 || month > 12) {
      return err(DomainError.notFound('accounting.period_not_found', 'El periodo no existe'));
    }
    return ok({
      period: `${year}-${String(month).padStart(2, '0')}`,
      status: period.status,
      items: await this.checklist.build(year, month),
    });
  }
}
