import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/server/backend';
import { customsOptions } from './options';
import { payableInstallmentOptions } from '@/features/treasury/options';

vi.mock('@/lib/server/backend', () => ({
  apiFetch: vi.fn(),
  withQuery: (path: string, query: Record<string, string | number>) =>
    `${path}?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`,
}));

const fetchMock = vi.mocked(apiFetch);
const page = <T>(items: T[]) => ({ items, page: 1, pageSize: 100, total: items.length });
const supplier = (id: string, kind: string) => ({
  id,
  kind,
  legalName: `Prov ${id}`,
  documentNumber: `DOC-${id}`,
});
const order = (id: string, supplierId: string, status: string) => ({
  id,
  number: `OC-${id}`,
  status,
  supplier: { id: supplierId, legalName: `Prov ${supplierId}` },
  warehouse: { code: 'ALM01' },
  currency: 'USD',
  totalCents: 8000,
});

function route(responses: Record<string, unknown>) {
  fetchMock.mockImplementation(async (_api: string, path: string) => {
    const match = Object.keys(responses).find((prefix) => path.startsWith(prefix));
    if (match === undefined) throw new Error(`unexpected ${path}`);
    const value = responses[match];
    if (value instanceof Error) throw value;
    return value as never;
  });
}

describe('customsOptions', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('loads foreign suppliers, their importable orders, invoices and PEN accounts', async () => {
    route({
      '/purchasing/suppliers?kind=import': page([supplier('cn', 'import')]),
      '/purchasing/suppliers?kind=non_domiciled': page([supplier('us', 'non_domiciled')]),
      '/purchasing/suppliers?status=active': page([supplier('pe', 'goods'), supplier('cn', 'import')]),
      '/purchasing/orders?status=sent': page([order('1', 'cn', 'sent'), order('2', 'pe', 'sent')]),
      '/purchasing/orders?status=received': page([order('3', 'us', 'received')]),
      '/purchasing/orders': page([]),
      '/payables/invoices': page([
        { id: 'i1', number: 'EXT-1', supplier: { legalName: 'Prov cn' }, currency: 'USD', totalCents: 2000 },
      ]),
      '/treasury/bank-accounts': [
        {
          id: 'a1',
          isActive: true,
          kind: 'checking',
          currency: 'PEN',
          bankName: 'BCP',
          accountNumber: '193',
        },
        {
          id: 'a2',
          isActive: true,
          kind: 'checking',
          currency: 'USD',
          bankName: 'BCP',
          accountNumber: '194',
        },
        {
          id: 'a3',
          isActive: true,
          kind: 'detraction',
          currency: 'PEN',
          bankName: 'BN',
          accountNumber: '000',
        },
      ],
    });
    const options = await customsOptions(['erp:purchasing.read', 'erp:payables.read', 'erp:treasury.read']);
    expect(options.suppliers.map((option) => option.value)).toEqual(['cn', 'us']);
    expect(options.orders.map((option) => option.value)).toEqual(['1', '3']);
    expect(options.orders[0]?.label).toContain('OC-1 · Prov cn · ALM01');
    expect(options.agents.map((option) => option.value)).toEqual(['pe', 'cn']);
    expect(options.invoices).toEqual([{ value: 'i1', label: expect.stringContaining('EXT-1 · Prov cn') }]);
    expect(options.accounts.map((option) => option.value)).toEqual(['a1']);
  });

  it('skips what the user cannot read and survives failures', async () => {
    route({ '/purchasing/suppliers': new Error('down'), '/purchasing/orders': new Error('down') });
    const options = await customsOptions(['erp:purchasing.read']);
    expect(options).toEqual({ suppliers: [], orders: [], agents: [], invoices: [], accounts: [] });
    fetchMock.mockReset();
    expect(await customsOptions([])).toEqual({
      suppliers: [],
      orders: [],
      agents: [],
      invoices: [],
      accounts: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('payableInstallmentOptions', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('keeps the installments with a verified account and something free', async () => {
    const installment = (installmentId: string, payableToAccount: boolean, availableCents: number) => ({
      installmentId,
      payableToAccount,
      availableCents,
      number: 1,
      dueDate: '2027-01-10',
      currency: 'PEN',
      supplier: { legalName: 'Textiles' },
      invoice: { number: 'F001-1' },
    });
    route({
      '/treasury/installments': page([
        installment('q1', true, 100),
        installment('q2', false, 100),
        installment('q3', true, 0),
      ]),
    });
    expect((await payableInstallmentOptions()).map((option) => option.value)).toEqual(['q1']);
    route({ '/treasury/installments': new Error('down') });
    expect(await payableInstallmentOptions()).toEqual([]);
  });
});
