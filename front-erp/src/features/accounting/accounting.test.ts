import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import { formatMoney } from '@/lib/format';
import {
  type AccountRow,
  type ManualEntry,
  type PostingRule,
  accountFields,
  balanceLabel,
  determinationFields,
  entryTabs,
  manualEntryFields,
  periodLabel,
  periodParam,
  previousPeriod,
  ruleFields,
} from './accounting';

const manual = (lines: ManualEntry['lines']): ManualEntry =>
  ({
    kind: 'manual',
    journalCode: 'GEN',
    date: '2026-12-28',
    description: 'Ajuste',
    lines,
  }) as ManualEntry;

describe('accounting', () => {
  it('names and validates periods', () => {
    expect(periodLabel('2026-12')).toMatch(/^diciembre 2026$/i);
    expect(periodLabel('x')).toBe('x');
    expect(previousPeriod('2027-01-15')).toBe('2026-12');
    expect(previousPeriod('2026-12-28')).toBe('2026-11');
    expect(periodParam('2026-13')).toBeUndefined();
    expect(periodParam('2026-02')).toBe('2026-02');
  });

  it('shows credit balances in parentheses', () => {
    expect(balanceLabel(-16_961, formatMoney)).toBe(`(${formatMoney(16_961)})`);
    expect(balanceLabel(500, formatMoney)).toBe(formatMoney(500));
  });

  it('builds a balanced manual entry with nested party and document only when given', () => {
    const fields = manualEntryFields('2026-12-28');
    const values = initialValues(fields);
    const lines = values.f4 as Record<string, unknown>[];
    expect(lines).toHaveLength(2);
    Object.assign(lines[0]!, { f0: '6391', f1: '10.00', f4: '6', f5: '20100070970', f6: 'Banco SAC' });
    Object.assign(lines[1]!, { f0: '1041', f2: '10.00' });
    expect(bodyOf(fields, { ...values, f3: 'Comisión' })).toEqual({
      kind: 'manual',
      journalCode: 'GEN',
      date: '2026-12-28',
      description: 'Comisión',
      lines: [
        {
          accountCode: '6391',
          debitCents: 1_000,
          creditCents: 0,
          party: { docType: '6', docNumber: '20100070970', name: 'Banco SAC' },
        },
        { accountCode: '1041', debitCents: 0, creditCents: 1_000 },
      ],
    });
  });

  it('loads an existing manual entry with its party and document flattened', () => {
    const entry = manual([
      {
        accountCode: '4212',
        debitCents: 0,
        creditCents: 500,
        currency: 'PEN',
        foreignAmountCents: null,
        exchangeRate: null,
        party: { docType: '6', docNumber: '20100070970', name: 'Proveedor' },
        document: { typeCode: '01', series: 'F001', number: '9', date: '2026-12-01' },
        costCenterId: null,
        description: null,
      },
    ]);
    const fields = manualEntryFields('2026-12-28', entry);
    const body = bodyOf(fields, initialValues(fields)) as { lines: unknown[] };
    expect(body.lines[0]).toEqual({
      accountCode: '4212',
      debitCents: 0,
      creditCents: 500,
      party: { docType: '6', docNumber: '20100070970', name: 'Proveedor' },
      document: { typeCode: '01', series: 'F001', number: '9', date: '2026-12-01' },
    });
  });

  it('creates a subaccount under its parent and edits only name, state and requirements', () => {
    const created = accountFields(undefined, '639');
    expect(bodyOf(created, initialValues(created))).toMatchObject({ parentCode: '639', code: '639' });
    const account = { name: 'Gastos', isActive: true, currency: 'USD', isMonetary: true } as AccountRow;
    const edited = accountFields(account);
    expect(edited.map((field) => field.name)).not.toContain('code');
    expect(bodyOf(edited, initialValues(edited))).toMatchObject({
      name: 'Gastos',
      currency: 'USD',
      isMonetary: true,
    });
  });

  it('edits a rule without its code and event, keeping JSON conditions', () => {
    const rule: PostingRule = {
      id: 'r1',
      code: 'sales',
      name: 'Ventas',
      eventType: 'sales_invoice.issued',
      conditions: { docType: 'factura' },
      journalCode: 'VEN',
      descriptionTemplate: null,
      priority: 1,
      isActive: true,
      validFrom: '2020-01-01',
      validTo: null,
      lines: [
        {
          lineNumber: 1,
          side: 'debit',
          accountCode: null,
          determinationKey: 'receivable',
          amountSource: 'totalCents',
          conditions: null,
          withCostCenter: false,
          withParty: true,
        },
        {
          lineNumber: 2,
          side: 'credit',
          accountCode: '70111',
          determinationKey: null,
          amountSource: 'items.baseCents',
          conditions: { itemKind: 'product' },
          withCostCenter: false,
          withParty: false,
        },
      ],
    };
    const fields = ruleFields([], '2026-12-28', rule);
    expect(fields.map((field) => field.name)).not.toContain('code');
    expect(bodyOf(fields, initialValues(fields), { code: 'sales' })).toEqual({
      code: 'sales',
      name: 'Ventas',
      journalCode: 'VEN',
      conditions: { docType: 'factura' },
      priority: 1,
      isActive: true,
      validFrom: '2020-01-01',
      lines: [
        {
          side: 'debit',
          determinationKey: 'receivable',
          amountSource: 'totalCents',
          withParty: true,
          withCostCenter: false,
        },
        {
          side: 'credit',
          accountCode: '70111',
          amountSource: 'items.baseCents',
          conditions: { itemKind: 'product' },
          withParty: false,
          withCostCenter: false,
        },
      ],
    });
    const created = ruleFields(
      [{ eventType: 'bank.concepts', description: 'Banco', dimensions: [], amounts: [] }],
      '2026-12-28',
    );
    expect(created.slice(0, 2).map((field) => field.name)).toEqual(['code', 'eventType']);
  });

  it('turns determination dimensions into an object', () => {
    const fields = determinationFields('2026-12-28', {
      id: 'd1',
      key: 'bank_concept',
      dimensions: { matchType: 'itf' },
      accountCode: '6412',
      priority: 0,
      validFrom: '2020-01-01',
      validTo: null,
    });
    expect(bodyOf(fields, initialValues(fields))).toEqual({
      key: 'bank_concept',
      dimensions: { matchType: 'itf' },
      accountCode: '6412',
      priority: 0,
      validFrom: '2020-01-01',
    });
  });

  it('marks the active tab', () => {
    expect(entryTabs('pending').find((tab) => tab.active)?.href).toBe('/contabilidad/pendientes');
  });
});
