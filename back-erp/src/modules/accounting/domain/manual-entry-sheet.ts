import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { parseSoles, readSheet, type SheetColumn, templateCsv } from '../../imports/domain/sheet';
import { type ManualLineInput } from './manual-entry';

/**
 * Plantilla CSV de un asiento manual: una fila por línea. Sirve para el **resumen de planilla** que
 * exporta el sistema de planillas (doc 16 §13) y para los **saldos de apertura** (diario APE): los
 * montos en soles, el tercero y el comprobante en las cuentas que los exigen.
 */
export const MANUAL_ENTRY_COLUMNS = [
  { name: 'cuenta', required: true, help: 'Código de la cuenta imputable (p. ej. 6211)' },
  { name: 'debe', required: false, help: 'Monto en soles al debe (49.90 o 49,90)' },
  { name: 'haber', required: false, help: 'Monto en soles al haber' },
  { name: 'moneda', required: false, help: 'PEN (por defecto) o USD' },
  { name: 'monto_me', required: false, help: 'Monto en dólares (solo USD)' },
  { name: 'tipo_cambio', required: false, help: 'Tipo de cambio de la operación (solo USD)' },
  { name: 'tipo_doc_tercero', required: false, help: '1 DNI, 4 CE, 6 RUC, 7 pasaporte, 0 otros' },
  { name: 'doc_tercero', required: false, help: 'Número del documento del tercero' },
  { name: 'nombre_tercero', required: false, help: 'Nombre o razón social del tercero' },
  { name: 'tipo_comprobante', required: false, help: 'Tipo SUNAT (01 factura, 03 boleta…)' },
  { name: 'serie', required: false, help: 'Serie del comprobante' },
  { name: 'numero', required: false, help: 'Número del comprobante' },
  { name: 'fecha_comprobante', required: false, help: 'Fecha del comprobante (AAAA-MM-DD)' },
  { name: 'centro_costo', required: false, help: 'Código del centro de costo' },
  { name: 'glosa', required: false, help: 'Glosa de la línea' },
] as const satisfies readonly SheetColumn[];

export function manualEntryTemplate(): string {
  return templateCsv(MANUAL_ENTRY_COLUMNS, [
    '6211,12000.00,,,,,,,,,,,,ADM,Sueldos del mes',
    '4031,,1560.00,,,,,,,,,,,,ESSALUD por pagar',
    '4111,,10440.00,,,,,,,,,,,,Remuneraciones por pagar',
  ]);
}

/** Lee las filas; los errores van por fila (la validación contable la hace `validateManualEntry`). */
export function readManualEntrySheet(
  cells: readonly (readonly string[])[],
  costCenters: ReadonlyMap<string, string>,
): Result<ManualLineInput[], DomainError> {
  const rows = readSheet(cells, MANUAL_ENTRY_COLUMNS);
  if (!rows.ok) return rows;
  const lines: ManualLineInput[] = [];
  const problems: { row: number; message: string }[] = [];
  for (const { rowNumber, record } of rows.value) {
    const fail = (message: string) => problems.push({ row: rowNumber, message });
    const amount = (raw: string | undefined, subject: string): number | null => {
      if (raw === undefined) return 0;
      const parsed = parseSoles(raw, true, subject);
      if (!parsed.ok) {
        fail(`${subject}: ${parsed.error.message}`);
        return null;
      }
      return parsed.value;
    };
    const debit = amount(record.debe, 'Debe');
    const credit = amount(record.haber, 'Haber');
    const currency = (record.moneda ?? 'PEN').toUpperCase();
    if (currency !== 'PEN' && currency !== 'USD') fail('Moneda PEN o USD');
    const foreign = currency === 'USD' ? amount(record.monto_me ?? '0', 'Monto en dólares') : 0;
    let costCenterId: string | null = null;
    if (record.centro_costo !== undefined) {
      costCenterId = costCenters.get(record.centro_costo.toUpperCase()) ?? null;
      if (costCenterId === null) fail(`El centro de costo ${record.centro_costo} no existe o está inactivo`);
    }
    const hasParty = record.doc_tercero !== undefined || record.nombre_tercero !== undefined;
    const hasDocument = record.numero !== undefined || record.serie !== undefined;
    if (debit === null || credit === null || foreign === null) continue;
    lines.push({
      accountCode: record.cuenta ?? '',
      debitCents: debit,
      creditCents: credit,
      currency: currency === 'USD' ? 'USD' : 'PEN',
      foreignAmountCents: currency === 'USD' ? foreign : null,
      exchangeRate: currency === 'USD' ? (record.tipo_cambio?.replace(',', '.') ?? null) : null,
      party: hasParty
        ? {
            docType: record.tipo_doc_tercero ?? '0',
            docNumber: record.doc_tercero ?? '',
            name: record.nombre_tercero ?? '',
          }
        : null,
      document: hasDocument
        ? {
            typeCode: record.tipo_comprobante ?? '00',
            series: record.serie ?? '',
            number: record.numero ?? '',
            date: (record.fecha_comprobante ?? '') as IsoDate,
          }
        : null,
      costCenterId,
      description: record.glosa ?? null,
    });
  }
  if (problems.length > 0) {
    return err(
      DomainError.validation('accounting.invalid_manual_entry', 'Hay filas con errores', {
        rows: problems.slice(0, 50),
      }),
    );
  }
  return ok(lines);
}
