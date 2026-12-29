import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import {
  type Candidate,
  type CompanyBankAccount,
  type LineCandidates,
  accountLabel,
  bankAccountFields,
  batchFields,
  reconcileFields,
  signedAmount,
} from './treasury';

const candidate = (overrides: Partial<Candidate>): Candidate => ({
  type: 'supplier_payment',
  id: 'p1',
  label: 'PG-000001',
  status: 'sent',
  date: '2026-12-28',
  amountCents: 16_461,
  feeCents: 0,
  exactAmount: true,
  mentioned: false,
  daysApart: 0,
  ...overrides,
});

const lineWith = (amountCents: number, candidates: Candidate[]): LineCandidates => ({
  line: {
    id: 'l1',
    statementId: 's1',
    currency: 'PEN',
    date: '2026-12-28',
    description: 'TRANSF',
    reference: null,
    amountCents,
    status: 'unreconciled',
  },
  candidates,
});

describe('treasury', () => {
  it('labels an account with its bank, currency and number', () => {
    expect(accountLabel({ bankName: 'BCP', currency: 'PEN', accountNumber: '193' })).toBe('BCP PEN 193');
    expect(accountLabel({ bankName: 'BCP', accountNumber: '193' })).toBe('BCP 193');
  });

  it('asks for kind, currency and number only when creating an account', () => {
    expect(bankAccountFields().map((field) => field.name)).toEqual([
      'kind',
      'currency',
      'accountNumber',
      'bankName',
      'cci',
      'accountingAccount',
    ]);
    const account = {
      bankName: 'BCP',
      cci: null,
      accountingAccount: '1041',
      isActive: true,
    } as CompanyBankAccount;
    const fields = bankAccountFields(account);
    expect(fields.map((field) => field.name)).toEqual(['bankName', 'cci', 'accountingAccount', 'isActive']);
    expect(bodyOf(fields, initialValues(fields))).toMatchObject({ bankName: 'BCP', isActive: true });
  });

  it('preselects the only account and the installments of a new batch', () => {
    const fields = batchFields([{ value: 'a1', label: 'BCP' }], [], '2026-12-28', ['i1', 'i2']);
    const body = bodyOf(fields, initialValues(fields)) as Record<string, unknown>;
    expect(body).toMatchObject({
      companyBankAccountId: 'a1',
      scheduledDate: '2026-12-28',
      lines: [{ installmentId: 'i1' }, { installmentId: 'i2' }],
    });
    const two = batchFields(
      [
        { value: 'a1', label: 'BCP' },
        { value: 'a2', label: 'IBK' },
      ],
      [],
      '2026-12-28',
    );
    expect(two[0]?.defaultValue).toBeUndefined();
  });

  it('signs candidates as they appear in the bank', () => {
    expect(signedAmount(candidate({}))).toBe(-16_461);
    expect(signedAmount(candidate({ type: 'psp_settlement', amountCents: 9_646 }))).toBe(9_646);
  });

  it('prefills the reconciliation with the exact candidate or a concept without document', () => {
    const exact = reconcileFields(
      lineWith(-16_461, [candidate({ exactAmount: false, id: 'x' }), candidate({})]),
    );
    expect(bodyOf(exact, initialValues(exact))).toEqual({
      matches: [{ type: 'supplier_payment', entityId: 'p1', amountCents: -16_461 }],
    });
    const fee = reconcileFields(lineWith(-500, []));
    expect(bodyOf(fee, initialValues(fee))).toEqual({ matches: [{ type: 'bank_fee', amountCents: -500 }] });
    const credit = reconcileFields(lineWith(2_000, []));
    expect(bodyOf(credit, initialValues(credit))).toEqual({
      matches: [{ type: 'other', amountCents: 2_000 }],
    });
  });
});
