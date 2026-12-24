import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK } from '../../../shared/application/tokens';
import {
  type AccountBalance,
  type BuiltStatement,
  buildStatement,
  type StatementKind,
  type StatementLineInput,
  validateStatementDefinition,
} from '../domain/financial-statements';
import { type PleBook, pleFileName, pleJournal, pleLedger, type PleRow } from '../domain/ple';
import { type Actor } from './ports';

export const FINANCIAL_REPORTS = Symbol('FINANCIAL_REPORTS');

export interface ReportAccount {
  readonly code: string;
  readonly name: string;
  readonly nature: string;
}

export interface LedgerMovement {
  readonly entryId: string;
  readonly date: IsoDate;
  readonly journalCode: string;
  readonly entryNumber: number;
  readonly cuo: string;
  readonly lineNumber: number;
  readonly accountCode: string;
  readonly description: string;
  readonly thirdParty: {
    readonly docType: string | null;
    readonly docNumber: string;
    readonly name: string | null;
  } | null;
  readonly document: {
    readonly typeCode: string;
    readonly series: string | null;
    readonly number: string | null;
  } | null;
  readonly debitCents: number;
  readonly creditCents: number;
  /** Saldo (debe − haber) después de la línea, desde el saldo anterior. */
  readonly balanceCents: number;
}

export interface LedgerView {
  readonly account: ReportAccount;
  readonly period: string;
  readonly openingCents: number;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly closingCents: number;
  readonly movements: {
    readonly items: readonly LedgerMovement[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
  };
}

/** Saldo agrupado por tercero y comprobante (líneas contabilizadas hasta la fecha). */
export interface AnalysisRow {
  readonly docType: string | null;
  readonly docNumber: string | null;
  readonly name: string | null;
  readonly typeCode: string | null;
  readonly series: string | null;
  readonly number: string | null;
  readonly documentDate: IsoDate | null;
  readonly dueDate: IsoDate | null;
  readonly debitCents: number;
  readonly creditCents: number;
}

export interface AnalysisDocument {
  readonly typeCode: string | null;
  readonly series: string | null;
  readonly number: string | null;
  readonly documentDate: IsoDate | null;
  readonly dueDate: IsoDate | null;
  readonly balanceCents: number;
}

export interface ThirdPartyBalance {
  readonly docType: string | null;
  readonly docNumber: string;
  readonly name: string | null;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly balanceCents: number;
  /** Solo los comprobantes con saldo. */
  readonly documents: readonly AnalysisDocument[];
}

export interface AccountAnalysisView {
  readonly account: ReportAccount;
  readonly date: IsoDate;
  readonly totalCents: number;
  readonly withoutThirdPartyCents: number;
  /** Solo los terceros con saldo, el mayor saldo (en valor absoluto) primero. */
  readonly thirdParties: readonly ThirdPartyBalance[];
}

export interface FinancialStatementView extends BuiltStatement {
  readonly statement: StatementKind;
  readonly period: string;
}

/** Lectura de libros y estados, y la definición editable de los estados (doc 16 §10–11). */
export interface FinancialReports {
  accountCodes(): Promise<Set<string>>;
  account(code: string): Promise<ReportAccount | null>;
  definition(statement: StatementKind): Promise<StatementLineInput[]>;
  /** Reemplaza la definición en una transacción y la audita (antes y después). */
  replaceDefinition(
    statement: StatementKind,
    lines: readonly StatementLineInput[],
    actor: Actor,
  ): Promise<void>;
  /** Saldos de las cuentas imputables con movimiento de los periodos 0…`month` del ejercicio. */
  balances(year: number, month: number): Promise<AccountBalance[]>;
  ledger(
    account: ReportAccount,
    year: number,
    month: number,
    page: number,
    pageSize: number,
  ): Promise<LedgerView>;
  analysis(accountCode: string, date: IsoDate): Promise<AnalysisRow[]>;
  /** Líneas del mes (con la apertura en enero y el cierre en diciembre), en orden de asiento. */
  pleRows(year: number, month: number): Promise<PleRow[]>;
  companyRuc(): Promise<string | null>;
}

const label = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;
const accountNotFound = (code: string) =>
  DomainError.notFound('accounting.account_not_found', `No existe la cuenta ${code}`);

export class GetFinancialStatementQuery {
  constructor(
    readonly statement: StatementKind,
    readonly year: number,
    readonly month: number,
  ) {}
}

/** Estado acumulado del ejercicio hasta el fin del mes (la situación financiera incluye la apertura). */
@QueryHandler(GetFinancialStatementQuery)
export class GetFinancialStatementHandler implements IQueryHandler<
  GetFinancialStatementQuery,
  FinancialStatementView
> {
  constructor(@Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports) {}

  async execute({ statement, year, month }: GetFinancialStatementQuery): Promise<FinancialStatementView> {
    const [lines, balances] = await Promise.all([
      this.reports.definition(statement),
      this.reports.balances(year, month),
    ]);
    return { statement, period: label(year, month), ...buildStatement(statement, lines, balances) };
  }
}

export class GetStatementDefinitionQuery {
  constructor(readonly statement: StatementKind) {}
}

@QueryHandler(GetStatementDefinitionQuery)
export class GetStatementDefinitionHandler implements IQueryHandler<
  GetStatementDefinitionQuery,
  { statement: StatementKind; lines: StatementLineInput[] }
> {
  constructor(@Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports) {}

  async execute({ statement }: GetStatementDefinitionQuery) {
    return { statement, lines: await this.reports.definition(statement) };
  }
}

export class ReplaceStatementDefinitionCommand {
  constructor(
    readonly statement: string,
    readonly lines: readonly StatementLineInput[],
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ReplaceStatementDefinitionCommand)
export class ReplaceStatementDefinitionHandler implements ICommandHandler<
  ReplaceStatementDefinitionCommand,
  Result<{ statement: StatementKind; lines: number }, DomainError>
> {
  constructor(
    @Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ statement, lines, staff }: ReplaceStatementDefinitionCommand) {
    const valid = validateStatementDefinition(statement, lines, await this.reports.accountCodes());
    if (!valid.ok) return valid;
    const kind = statement as StatementKind;
    await this.reports.replaceDefinition(kind, valid.value, { userId: staff.userId, at: this.clock.now() });
    return ok({ statement: kind, lines: valid.value.length });
  }
}

export class GetLedgerQuery {
  constructor(
    readonly accountCode: string,
    readonly year: number,
    readonly month: number,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

/** Libro mayor de una cuenta (con sus subcuentas) en el mes: saldo anterior, movimientos y saldo. */
@QueryHandler(GetLedgerQuery)
export class GetLedgerHandler implements IQueryHandler<GetLedgerQuery, Result<LedgerView, DomainError>> {
  constructor(@Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports) {}

  async execute({ accountCode, year, month, page, pageSize }: GetLedgerQuery) {
    const account = await this.reports.account(accountCode);
    if (account === null) return err(accountNotFound(accountCode));
    return ok(await this.reports.ledger(account, year, month, page, pageSize));
  }
}

export class GetAccountAnalysisQuery {
  constructor(
    readonly accountCode: string,
    readonly date: IsoDate,
  ) {}
}

/** Análisis de cuenta (doc 16 §11): saldo por tercero y comprobante a una fecha del ejercicio. */
@QueryHandler(GetAccountAnalysisQuery)
export class GetAccountAnalysisHandler implements IQueryHandler<
  GetAccountAnalysisQuery,
  Result<AccountAnalysisView, DomainError>
> {
  constructor(@Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports) {}

  async execute({ accountCode, date }: GetAccountAnalysisQuery) {
    const account = await this.reports.account(accountCode);
    if (account === null) return err(accountNotFound(accountCode));
    return ok(analyze(account, date, await this.reports.analysis(accountCode, date)));
  }
}

export function analyze(
  account: ReportAccount,
  date: IsoDate,
  rows: readonly AnalysisRow[],
): AccountAnalysisView {
  const parties = new Map<
    string,
    {
      docType: string | null;
      docNumber: string;
      name: string | null;
      debitCents: number;
      creditCents: number;
      documents: AnalysisDocument[];
    }
  >();
  let withoutThirdPartyCents = 0;
  let totalCents = 0;
  for (const row of rows) {
    const balanceCents = row.debitCents - row.creditCents;
    totalCents += balanceCents;
    if (row.docNumber === null) {
      withoutThirdPartyCents += balanceCents;
      continue;
    }
    const key = `${row.docType ?? ''}:${row.docNumber}`;
    const party = parties.get(key) ?? {
      docType: row.docType,
      docNumber: row.docNumber,
      name: row.name,
      debitCents: 0,
      creditCents: 0,
      documents: [],
    };
    party.debitCents += row.debitCents;
    party.creditCents += row.creditCents;
    if (party.name === null) party.name = row.name;
    if (balanceCents !== 0) {
      party.documents.push({
        typeCode: row.typeCode,
        series: row.series,
        number: row.number,
        documentDate: row.documentDate,
        dueDate: row.dueDate,
        balanceCents,
      });
    }
    parties.set(key, party);
  }
  const thirdParties = [...parties.values()]
    .map((party) => ({ ...party, balanceCents: party.debitCents - party.creditCents }))
    .filter((party) => party.balanceCents !== 0)
    .sort(
      (a, b) => Math.abs(b.balanceCents) - Math.abs(a.balanceCents) || a.docNumber.localeCompare(b.docNumber),
    );
  return { account, date, totalCents, withoutThirdPartyCents, thirdParties };
}

export class ExportPleQuery {
  constructor(
    readonly book: PleBook,
    readonly year: number,
    readonly month: number,
  ) {}
}

export interface PleFile {
  readonly fileName: string;
  readonly content: string;
  readonly lines: number;
}

/** Libro Diario (5.1) o Mayor (6.1) del PLE; el RUC sale de la empresa emisora (`settings`). */
@QueryHandler(ExportPleQuery)
export class ExportPleHandler implements IQueryHandler<ExportPleQuery, Result<PleFile, DomainError>> {
  constructor(@Inject(FINANCIAL_REPORTS) private readonly reports: FinancialReports) {}

  async execute({ book, year, month }: ExportPleQuery) {
    const ruc = await this.reports.companyRuc();
    if (ruc === null) {
      return err(DomainError.conflict('accounting.company_missing', 'Faltan los datos de la empresa (RUC)'));
    }
    const rows = await this.reports.pleRows(year, month);
    const content = book === 'diario' ? pleJournal(rows, year, month) : pleLedger(rows, year, month);
    return ok({
      fileName: pleFileName({ ruc, year, month, book, hasData: rows.length > 0 }),
      content,
      lines: rows.length,
    });
  }
}
