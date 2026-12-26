import { type DomainError, type Result } from '@commerce/kernel';

import { type DeclarationProps } from '../domain/customs-declaration';
import { type FileOrderRef, type ImportFile, type ImportFileStatus } from '../domain/import-file';
import { type CostInvoiceRef, type ImportCostProps } from '../domain/landed-cost';

export const CUSTOMS_REPOSITORY = Symbol('CUSTOMS_REPOSITORY');
export const CUSTOMS_DIRECTORY = Symbol('CUSTOMS_DIRECTORY');
export const LANDED_COST_LIQUIDATOR = Symbol('LANDED_COST_LIQUIDATOR');
export const CUSTOMS_READ_MODEL = Symbol('CUSTOMS_READ_MODEL');

export interface SupplierRef {
  readonly id: string;
  readonly legalName: string;
  readonly country: string;
  readonly status: string;
}

export interface CompanyAccountRef {
  readonly id: string;
  readonly isActive: boolean;
  readonly type: string;
  readonly currency: string;
}

export interface CustomsDirectory {
  supplier(id: string): Promise<SupplierRef | null>;
  /** Las OC indicadas con el expediente en que ya están. */
  ordersForFile(ids: readonly string[]): Promise<FileOrderRef[]>;
  companyBankAccount(id: string): Promise<CompanyAccountRef | null>;
}

export type DeleteDeclarationOutcome = 'deleted' | 'not_found' | 'paid' | 'liquidated';
export type RemoveCostOutcome = 'removed' | 'not_found' | 'liquidated' | 'from_declaration';

export interface CustomsRepository {
  nextFileNumber(): Promise<string>;
  findFile(id: string): Promise<ImportFile | null>;
  createFile(file: ImportFile): Promise<'created' | 'order_taken'>;
  /** false si otro guardó antes. Reemplaza las OC del expediente (anulado: ninguna). */
  saveFile(file: ImportFile, expectedVersion: number): Promise<boolean | 'order_taken'>;
  hasPaidDeclaration(fileId: string): Promise<boolean>;

  findDeclaration(id: string): Promise<DeclarationProps | null>;
  /** Guarda la DAM y su gasto de derechos y tasas (si lo hay); `duplicate` si el número existe. */
  createDeclaration(
    declaration: DeclarationProps,
    dutyCost: ImportCostProps | null,
  ): Promise<'created' | 'duplicate'>;
  /** Borra la DAM registrada y su gasto si no se liquidó. */
  deleteDeclaration(id: string): Promise<DeleteDeclarationOutcome>;
  saveDeclaration(declaration: DeclarationProps, expectedVersion: number): Promise<boolean>;

  /**
   * En una transacción: bloquea la factura, calcula lo ya tomado en expedientes no anulados y
   * guarda el gasto que arme `build` (no se guarda si devuelve un error).
   */
  addInvoiceCost(
    invoiceId: string,
    build: (
      invoice: CostInvoiceRef & { readonly supplierId: string },
    ) => Result<ImportCostProps, DomainError>,
  ): Promise<Result<ImportCostProps, DomainError> | null>;
  removeCost(fileId: string, costId: string): Promise<RemoveCostOutcome>;
}

export interface LiquidationRef {
  readonly id: string;
  readonly number: string;
  readonly sequence: number;
  readonly inventoryDocumentId: string;
  readonly totalCents: number;
  readonly inventoryCents: number;
  readonly costOfSalesCents: number;
}

export interface LandedCostLiquidator {
  /**
   * En una transacción: bloquea el expediente (versión), exige las OC cerradas, reparte los gastos
   * sin liquidar, contabiliza la revaloración, guarda la liquidación y marca los gastos.
   */
  liquidate(input: {
    readonly fileId: string;
    readonly expectedVersion: number;
    readonly staff: { readonly userId: string; readonly name: string };
    readonly now: Date;
  }): Promise<Result<LiquidationRef, DomainError>>;
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface FileFilter {
  readonly q: string | null;
  readonly status: ImportFileStatus | null;
  readonly supplierId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface FileRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly warehouse: { readonly id: string; readonly code: string };
  readonly incoterm: string | null;
  readonly transportMode: string;
  readonly transportDocument: string | null;
  readonly expectedArrival: string | null;
  readonly status: ImportFileStatus;
  readonly orders: number;
  /** Gastos sin liquidar en soles. */
  readonly pendingCostsCents: number;
  readonly liquidatedCents: number;
  readonly createdAt: string;
}

export interface FileView extends Omit<FileRow, 'orders'> {
  readonly originCountry: string | null;
  readonly notes: string | null;
  readonly cancelReason: string | null;
  readonly version: number;
  /** Todas las OC recibidas o cerradas: ya se puede liquidar. */
  readonly ordersClosed: boolean;
  readonly orders: {
    readonly id: string;
    readonly number: string;
    readonly status: string;
    readonly currency: string;
    readonly totalCents: number;
    readonly incoterm: string | null;
  }[];
  readonly declarations: {
    readonly id: string;
    readonly number: string;
    readonly declaredOn: string;
    readonly customsAgent: string | null;
    readonly exchangeRate: string;
    readonly cifUsdCents: number;
    readonly dutiesCents: number;
    readonly igvCents: number;
    readonly ipmCents: number;
    readonly perceptionCents: number;
    readonly totalCents: number;
    readonly status: string;
    readonly paidOn: string | null;
    readonly operationNumber: string | null;
    readonly reconciled: boolean;
    readonly version: number;
  }[];
  readonly costs: {
    readonly id: string;
    readonly concept: string;
    readonly description: string;
    readonly source: {
      readonly type: 'supplier_invoice' | 'customs_declaration';
      readonly id: string;
      readonly number: string;
    };
    readonly currency: string;
    readonly amountCents: number;
    readonly exchangeRate: string | null;
    readonly amountPenCents: number;
    readonly basis: string;
    readonly liquidation: { readonly id: string; readonly number: string } | null;
  }[];
  readonly liquidations: {
    readonly id: string;
    readonly number: string;
    readonly sequence: number;
    readonly totalCents: number;
    readonly inventoryCents: number;
    readonly costOfSalesCents: number;
    readonly createdAt: string;
  }[];
}

export interface LiquidationView {
  readonly id: string;
  readonly number: string;
  readonly sequence: number;
  readonly importFile: { readonly id: string; readonly number: string };
  readonly inventoryDocument: { readonly id: string; readonly number: string };
  readonly totalCents: number;
  readonly inventoryCents: number;
  readonly costOfSalesCents: number;
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly lines: {
    readonly variantId: string;
    readonly sku: string;
    readonly name: string;
    readonly quantity: number;
    readonly valueCents: number;
    readonly weightGrams: number | null;
    readonly allocatedCents: number;
    readonly inventoryCents: number;
    readonly costOfSalesCents: number;
    /** Lo agregado por unidad recibida (céntimos con decimales). */
    readonly unitAddedCents: number;
    readonly allocations: { readonly costId: string; readonly cents: number }[];
  }[];
}

export interface CustomsReadModel {
  files(filter: FileFilter): Promise<Page<FileRow>>;
  file(id: string): Promise<FileView | null>;
  liquidation(id: string): Promise<LiquidationView | null>;
}
