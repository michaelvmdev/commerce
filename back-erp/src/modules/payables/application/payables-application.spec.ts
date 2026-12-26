import { type CommandBus } from '@nestjs/cqrs';
import { InMemoryFileRepository, InMemoryFileStorage, UploadFile } from '@commerce/files';
import { DomainError, err, FixedClock, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { addBusinessDays } from '@commerce/peru';

import { type UblInvoiceSpec, ublInvoiceXml } from '../../../../test/support/ubl-invoices';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { DEFAULT_TOLERANCE, type OrderLineForMatch } from '../domain/matching';
import { SupplierInvoice, type SupplierInvoiceProps } from '../domain/supplier-invoice';
import {
  ChangeSupplierInvoiceCommand,
  ChangeSupplierInvoiceHandler,
  DepositDetractionCommand,
  DepositDetractionHandler,
  GetSupplierInvoiceHandler,
  GetSupplierInvoiceQuery,
  ListDetractionsHandler,
  ListDetractionsQuery,
  ListPayablesHandler,
  ListPayablesQuery,
  ListSupplierInvoicesHandler,
  ListSupplierInvoicesQuery,
  PayablesAgingHandler,
  PayablesApprovalReactor,
  RegisterForeignSupplierInvoiceCommand,
  RegisterForeignSupplierInvoiceHandler,
  RegisterSupplierInvoiceCommand,
  RegisterSupplierInvoiceHandler,
  RequestSupplierInvoiceApprovalCommand,
  RequestSupplierInvoiceApprovalHandler,
} from './invoice-commands';
import {
  type CreateOutcome,
  type OrderForMatch,
  type OrderLineSnapshot,
  type PayablesDirectory,
  type PayablesQueries,
  type SupplierInvoiceRepository,
  type SupplierRef,
} from './ports';

const NOW = new Date('2026-12-14T15:00:00Z');
const OUR_RUC = '20100070970';
const SUPPLIER_RUC = '20601234565';
const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'cxp@example.com',
  name: 'Paula Pagos',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:payables.write'],
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class InMemoryInvoices implements SupplierInvoiceRepository {
  readonly rows = new Map<string, SupplierInvoiceProps>();
  readonly files = new Map<string, string>();
  readonly snapshots: OrderLineSnapshot[][] = [];
  nextCreate: CreateOutcome | null = null;
  failSaves = 0;

  private load(props: SupplierInvoiceProps | undefined) {
    return props === undefined ? null : SupplierInvoice.restore(structuredClone(props));
  }
  async findById(id: string) {
    return this.load(this.rows.get(id));
  }
  async findByDetraction(detractionId: string) {
    return this.load([...this.rows.values()].find((row) => row.detraction?.id === detractionId));
  }
  async exists(supplierId: string, code: string, series: string, number: string) {
    return [...this.rows.values()].some(
      (row) =>
        row.supplierId === supplierId &&
        row.sunatDocCode === code &&
        row.series === series &&
        row.number === number,
    );
  }
  async create(invoice: SupplierInvoice, fileId: string, order: readonly OrderLineSnapshot[]) {
    if (this.nextCreate !== null) {
      const outcome = this.nextCreate;
      this.nextCreate = null;
      return outcome;
    }
    this.rows.set(invoice.id, structuredClone(invoice.toProps()));
    this.files.set(invoice.id, fileId);
    this.snapshots.push([...order]);
    return 'created' as const;
  }
  async save(invoice: SupplierInvoice, expectedVersion: number) {
    if (this.failSaves > 0) {
      this.failSaves -= 1;
      return false;
    }
    const current = this.rows.get(invoice.id);
    if (current === undefined || current.version !== expectedVersion) return false;
    this.rows.set(invoice.id, structuredClone(invoice.toProps()));
    return true;
  }
}

const orderLine = (overrides: Partial<OrderLineForMatch> = {}): OrderLineForMatch => ({
  id: 'pol-1',
  variantId: 'var-1',
  sku: 'POLO-M',
  barcode: null,
  quantity: 10,
  quantityReceived: 10,
  quantityInvoiced: 0,
  unitPrice: '25.000000',
  discountPercent: null,
  ...overrides,
});

class FakeDirectory implements PayablesDirectory {
  company: string | null = OUR_RUC;
  suppliers: SupplierRef[] = [
    { id: 'sup-1', legalName: 'Textiles Lima S.A.C.', status: 'active', country: 'PE' },
    { id: 'sup-ext', legalName: 'Shenzhen Toys Co. Ltd.', status: 'active', country: 'CN' },
  ];
  categories = new Map([['import_freight', 'cat-freight']]);
  order: OrderForMatch | null = {
    id: 'po-1',
    number: 'OC-000001',
    supplierId: 'sup-1',
    currency: 'PEN',
    status: 'received',
    lines: [orderLine()],
  };
  rate: string | null = '3.750000';
  async companyRuc() {
    return this.company;
  }
  async supplierByRuc(ruc: string) {
    return ruc === SUPPLIER_RUC ? (this.suppliers[0] ?? null) : null;
  }
  async supplierById(id: string) {
    return this.suppliers.find((supplier) => supplier.id === id) ?? null;
  }
  async orderForMatch(id: string) {
    return this.order?.id === id ? this.order : null;
  }
  async detractionRule(code: string) {
    return code === '037'
      ? { id: 'dt-037', code: '037', ratePercent: '12.0000', minimumAmountCents: 70_000 }
      : null;
  }
  async matchTolerance() {
    return DEFAULT_TOLERANCE;
  }
  async detractionDepositBusinessDays() {
    return 5;
  }
  async addBusinessDays(start: string, days: number) {
    return addBusinessDays(start, days, new Set(['2026-12-25', '2027-01-01']));
  }
  async exchangeRate() {
    return this.rate;
  }
  async expenseCategoryByCode(code: string) {
    const id = this.categories.get(code);
    return id === undefined ? null : { id };
  }
}

class FakeBus {
  readonly commands: unknown[] = [];
  approval: Result<ApprovalRef, DomainError> = ok({ id: 'apr-1', status: 'pending', version: 0 });
  async execute(command: unknown): Promise<unknown> {
    this.commands.push(command);
    if (command instanceof RequestApprovalCommand) return this.approval;
    return ok(undefined);
  }
  get bus(): CommandBus {
    return this as unknown as CommandBus;
  }
}

function setup() {
  const invoices = new InMemoryInvoices();
  const directory = new FakeDirectory();
  const ids = new SequentialIds();
  const clock = new FixedClock(NOW);
  const bus = new FakeBus();
  const fileDeps = {
    storage: new InMemoryFileStorage(),
    repository: new InMemoryFileRepository(),
    ids,
    clock,
  };
  const register = new RegisterSupplierInvoiceHandler(
    invoices,
    directory,
    new UploadFile(fileDeps),
    bus.bus,
    clock,
    ids,
  );
  return { invoices, directory, ids, clock, bus, fileDeps, register };
}

const polo = {
  description: 'Polo algodón talla M',
  quantity: '10',
  unitValue: '25.00',
  lineExtensionCents: 25_000,
  igvCents: 4_500,
  sellersItemCode: 'POLO-M',
};

function xml(overrides: Partial<UblInvoiceSpec> = {}): Uint8Array {
  return new TextEncoder().encode(
    ublInvoiceXml({
      id: 'F001-00000123',
      issueDate: '2026-12-10',
      supplierRuc: SUPPLIER_RUC,
      customerRuc: OUR_RUC,
      lines: [polo],
      ...overrides,
    }),
  );
}

function registerCommand(
  overrides: Partial<UblInvoiceSpec> = {},
  orderId: string | null = 'po-1',
  mapping: { lineNumber: number; purchaseOrderLineId: string }[] = [],
) {
  return new RegisterSupplierInvoiceCommand(
    { originalName: 'F001-123.xml', content: xml(overrides) },
    orderId,
    mapping,
    'Llegó con la guía 0001-55',
    staff,
  );
}

async function registered(ctx: ReturnType<typeof setup>, ...args: Parameters<typeof registerCommand>) {
  const result = await ctx.register.execute(registerCommand(...args));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('RegisterSupplierInvoiceHandler', () => {
  it('registra una factura que cuadra con la OC: lista para pagar, con el XML guardado', async () => {
    const ctx = setup();
    const ref = await registered(ctx);
    expect(ref).toMatchObject({
      number: 'F001-123',
      status: 'validated',
      matchStatus: 'matched',
      approval: null,
    });
    const row = ctx.invoices.rows.get(ref.id);
    expect(row).toMatchObject({
      supplierId: 'sup-1',
      purchaseOrderId: 'po-1',
      notes: 'Llegó con la guía 0001-55',
    });
    expect(row?.lines[0]?.match).toMatchObject({ result: 'match', purchaseOrderLineId: 'pol-1' });
    expect(ctx.invoices.snapshots[0]).toEqual([
      { orderLineId: 'pol-1', quantityInvoiced: 0, addTenThousandths: 100_000 },
    ]);
    const fileId = ctx.invoices.files.get(ref.id) ?? '';
    expect(ctx.fileDeps.repository.rows.get(fileId)).toMatchObject({
      classification: 'fiscal',
      contentType: 'application/xml',
      owner: { type: 'supplier_invoice', id: ref.id },
    });
    expect(ctx.bus.commands).toHaveLength(0);
  });

  it('pide aprobación para una excepción del match y aplica la automática', async () => {
    const ctx = setup();
    const ref = await registered(ctx, {
      lines: [{ ...polo, unitValue: '27.00', lineExtensionCents: 27_000, igvCents: 4_860 }],
    });
    expect(ref).toMatchObject({ status: 'on_hold', matchStatus: 'exception', approval: 'pending' });
    const request = ctx.bus.commands[0] as RequestApprovalCommand;
    expect(request.input).toMatchObject({
      documentType: 'supplier_invoice',
      documentId: ref.id,
      title: 'Factura F001-123 — Textiles Lima S.A.C.',
      amountCents: 31_860,
      currency: 'PEN',
      requestedBy: { userId: 'user-1', name: 'Paula Pagos' },
    });
    expect(request.input.summary).toContainEqual({ label: 'Líneas con diferencias', value: '1: price_diff' });
    expect(ctx.invoices.rows.get(ref.id)?.approvalRequestId).toBe('apr-1');

    const auto = setup();
    auto.bus.approval = ok({ id: 'apr-9', status: 'approved', version: 1 });
    const approved = await registered(auto, {}, null);
    expect(approved).toMatchObject({
      status: 'validated',
      matchStatus: 'not_required',
      approval: 'approved',
    });
    expect((auto.bus.commands[0] as RequestApprovalCommand).input.summary).toContainEqual({
      label: 'Orden de compra',
      value: 'Sin OC',
    });
  });

  it('convierte a soles el monto de la aprobación de una factura en dólares', async () => {
    const ctx = setup();
    const ref = await registered(ctx, { currency: 'USD' });
    expect(ref.matchStatus).toBe('exception');
    expect((ctx.bus.commands[0] as RequestApprovalCommand).input).toMatchObject({
      amountCents: 110_625,
      currency: 'PEN',
    });
    expect(ctx.invoices.rows.get(ref.id)?.exchangeRate).toBe('3.750000');

    const noRate = setup();
    noRate.directory.rate = null;
    await registered(noRate, { currency: 'USD' }, null);
    expect((noRate.bus.commands[0] as RequestApprovalCommand).input).toMatchObject({
      amountCents: 29_500,
      currency: 'USD',
    });
  });

  it('calcula los plazos: disconformidad a 8 días hábiles y depósito de la detracción', async () => {
    const ctx = setup();
    const ref = await registered(
      ctx,
      {
        lines: [
          {
            description: 'Servicio',
            quantity: '1',
            unitValue: '1000',
            lineExtensionCents: 100_000,
            igvCents: 18_000,
          },
        ],
        detraction: { code: '037', percent: '12.00', amountCents: 14_160 },
        credit: { installments: [{ amountCents: 103_840, dueDate: '2027-01-30' }] },
      },
      null,
    );
    const row = ctx.invoices.rows.get(ref.id);
    // lunes 14/12 + 8 hábiles → 24/12; detracción: 5.º hábil de enero sin el 1/1 → 08/01
    expect(row).toMatchObject({ isNegotiable: true, conformityDeadline: '2026-12-24' });
    expect(row?.detraction).toMatchObject({ dueDate: '2027-01-08', amountCents: 14_160 });
    expect(row?.payable.netToPayCents).toBe(103_840);
  });

  it.each<[string, (ctx: ReturnType<typeof setup>) => void, Partial<UblInvoiceSpec>, string | null, string]>([
    ['sin RUC de la empresa', (c) => (c.directory.company = null), {}, 'po-1', 'payables.company_missing'],
    [
      'emitida a otro RUC',
      () => undefined,
      { customerRuc: '20555555551' },
      'po-1',
      'payables.not_addressed_to_us',
    ],
    [
      'de un emisor no registrado',
      () => undefined,
      { supplierRuc: '20111111117' },
      'po-1',
      'payables.supplier_not_registered',
    ],
    [
      'de un proveedor inactivo',
      (c) => (c.directory.suppliers = [{ id: 'sup-1', legalName: 'X', status: 'inactive', country: 'PE' }]),
      {},
      'po-1',
      'payables.supplier_not_active',
    ],
    ['con una OC ajena', () => undefined, {}, 'po-2', 'payables.order_mismatch'],
    [
      'con una OC en borrador',
      (c) => (c.directory.order = { ...c.directory.order!, status: 'draft' }),
      {},
      'po-1',
      'payables.order_not_invoiceable',
    ],
    [
      'con detracción no configurada',
      () => undefined,
      { detraction: { code: '099', percent: '10.00', amountCents: 3_000 } },
      null,
      'payables.detraction_type_unknown',
    ],
  ])('rechaza una factura %s', async (_case, arrange, overrides, orderId, code) => {
    const ctx = setup();
    arrange(ctx);
    const result = await ctx.register.execute(registerCommand(overrides, orderId));
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(ctx.invoices.rows.size).toBe(0);
  });

  it('rechaza un XML ilegible, líneas sin OC y facturas repetidas', async () => {
    const ctx = setup();
    const broken = await ctx.register.execute(
      new RegisterSupplierInvoiceCommand(
        { originalName: 'x.xml', content: Uint8Array.from([0xff, 0xfe]) },
        null,
        [],
        null,
        staff,
      ),
    );
    expect(broken).toMatchObject({ ok: false, error: { code: 'payables.invalid_xml' } });
    const notInvoice = await ctx.register.execute(
      new RegisterSupplierInvoiceCommand(
        { originalName: 'x.xml', content: new TextEncoder().encode('<a/>') },
        null,
        [],
        null,
        staff,
      ),
    );
    expect(notInvoice).toMatchObject({ ok: false, error: { code: 'payables.unsupported_document' } });
    expect(
      await ctx.register.execute(
        registerCommand({}, null, [{ lineNumber: 1, purchaseOrderLineId: 'pol-1' }]),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.order_required' },
    });
    await registered(ctx);
    expect(await ctx.register.execute(registerCommand())).toMatchObject({
      ok: false,
      error: { code: 'payables.invoice_exists' },
    });
  });

  it('no guarda la factura si otra se registró a la vez', async () => {
    for (const [outcome, code] of [
      ['duplicate', 'payables.invoice_exists'],
      ['order_changed', 'payables.order_changed'],
    ] as const) {
      const ctx = setup();
      ctx.invoices.nextCreate = outcome;
      expect(await ctx.register.execute(registerCommand())).toMatchObject({ ok: false, error: { code } });
      expect(ctx.invoices.rows.size).toBe(0);
    }
  });

  it('respeta la línea de la OC indicada por quien registra', async () => {
    const ctx = setup();
    ctx.directory.order = {
      ...ctx.directory.order!,
      lines: [orderLine(), orderLine({ id: 'pol-2', sku: 'OTRO' })],
    };
    const ref = await registered(ctx, {}, 'po-1', [{ lineNumber: 1, purchaseOrderLineId: 'pol-2' }]);
    expect(ctx.invoices.rows.get(ref.id)?.lines[0]?.match?.purchaseOrderLineId).toBe('pol-2');
    expect(ctx.invoices.snapshots[0]).toEqual([
      { orderLineId: 'pol-2', quantityInvoiced: 0, addTenThousandths: 100_000 },
    ]);
  });

  it('devuelve el error de la aprobación y retira la solicitud si la factura cambió', async () => {
    const failing = setup();
    failing.bus.approval = err(DomainError.conflict('approvals.already_pending', 'ya hay'));
    expect(await failing.register.execute(registerCommand({}, null))).toMatchObject({
      ok: false,
      error: { code: 'approvals.already_pending' },
    });
    const stored = [...failing.invoices.rows.values()][0];
    expect(stored).toMatchObject({ approval: 'pending', approvalRequestId: null });

    const racing = setup();
    racing.invoices.failSaves = 1;
    expect(await racing.register.execute(registerCommand({}, null))).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    expect(racing.bus.commands[1]).toBeInstanceOf(CancelApprovalCommand);
  });
});

describe('RegisterForeignSupplierInvoiceHandler', () => {
  const foreign = (
    overrides: Partial<ConstructorParameters<typeof RegisterForeignSupplierInvoiceCommand>[1]> = {},
  ) => ({
    number: 'inv-2026/042',
    issueDate: '2026-12-10',
    dueDate: '2027-01-09',
    currency: 'USD',
    lines: [{ description: 'Ocean freight Shanghai-Callao', quantity: '1', unitValue: '800' }],
    ...overrides,
  });
  const handler = (ctx: ReturnType<typeof setup>) =>
    new RegisterForeignSupplierInvoiceHandler(
      ctx.invoices,
      ctx.directory,
      new UploadFile(ctx.fileDeps),
      ctx.bus.bus,
      ctx.clock,
      ctx.ids,
    );

  it('registra la factura del exterior como gasto con su categoría, sin IGV ni XML', async () => {
    const ctx = setup();
    const result = await handler(ctx).execute(
      new RegisterForeignSupplierInvoiceCommand(
        'sup-ext',
        foreign(),
        null,
        [],
        'import_freight',
        null,
        staff,
      ),
    );
    expect(result.ok && result.value).toMatchObject({
      number: 'EXT-INV-2026/042',
      matchStatus: 'not_required',
      approval: 'pending',
    });
    if (!result.ok) return;
    const row = ctx.invoices.rows.get(result.value.id);
    expect(row).toMatchObject({
      sunatDocCode: '91',
      expenseCategoryId: 'cat-freight',
      currency: 'USD',
      igvCents: 0,
      totalCents: 80_000,
      isNegotiable: false,
      conformityDeadline: null,
    });
    expect(ctx.invoices.files.get(result.value.id)).toBeNull();
    expect(ctx.fileDeps.repository.rows.size).toBe(0);
  });

  it('solo para proveedores del exterior activos, con categoría y datos válidos', async () => {
    const ctx = setup();
    const run = (supplierId: string, invoice = foreign(), category: string | null = null) =>
      handler(ctx).execute(
        new RegisterForeignSupplierInvoiceCommand(supplierId, invoice, null, [], category, null, staff),
      );
    const code = (result: Result<unknown, DomainError>) => (result.ok ? 'ok' : result.error.code);
    expect(code(await run('nadie'))).toBe('payables.supplier_not_found');
    expect(code(await run('sup-1'))).toBe('payables.supplier_not_foreign');
    expect(code(await run('sup-ext', foreign(), 'otra'))).toBe('payables.expense_category_not_found');
    expect(code(await run('sup-ext', foreign({ issueDate: '2027-02-01' })))).toBe(
      'payables.invalid_foreign_invoice',
    );
    ctx.directory.suppliers[1] = { ...ctx.directory.suppliers[1]!, status: 'inactive' };
    expect(code(await run('sup-ext'))).toBe('payables.supplier_not_active');
    ctx.directory.company = null;
    expect(code(await run('sup-ext'))).toBe('payables.company_missing');
  });
});

describe('aprobación de la factura', () => {
  it('aplica la decisión del motor y permite volver a pedirla tras un rechazo', async () => {
    const ctx = setup();
    const ref = await registered(ctx, {}, null);
    const reactor = new PayablesApprovalReactor(ctx.invoices);
    const closed = (
      outcome: 'approved' | 'rejected',
      requestId = 'apr-1',
      overrides: Partial<{ system: 'erp' | 'ecommerce'; automatic: boolean; type: string }> = {},
    ) =>
      new ApprovalRequestClosed(
        requestId,
        overrides.system ?? 'erp',
        overrides.type ?? 'supplier_invoice',
        ref.id,
        1,
        outcome,
        overrides.automatic ?? false,
        { userId: 'user-2', name: 'Luis Gerente' },
        outcome === 'rejected' ? 'Sin sustento' : null,
      );
    await reactor.handle(closed('rejected', 'apr-1', { automatic: true }));
    await reactor.handle(closed('rejected', 'apr-1', { system: 'ecommerce' }));
    await reactor.handle(closed('rejected', 'apr-1', { type: 'purchase_order' }));
    await reactor.handle(closed('rejected', 'otra'));
    expect(ctx.invoices.rows.get(ref.id)?.approval).toBe('pending');

    await reactor.handle(closed('rejected'));
    expect(ctx.invoices.rows.get(ref.id)).toMatchObject({
      approval: 'rejected',
      statusReason: 'Rechazada: Sin sustento',
    });

    const again = new RequestSupplierInvoiceApprovalHandler(ctx.invoices, ctx.directory, ctx.bus.bus);
    expect(await again.execute(new RequestSupplierInvoiceApprovalCommand(ref.id, 0, staff))).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    expect(await again.execute(new RequestSupplierInvoiceApprovalCommand('nada', 0, staff))).toMatchObject({
      ok: false,
      error: { code: 'payables.invoice_not_found' },
    });
    ctx.bus.approval = ok({ id: 'apr-2', status: 'pending', version: 0 });
    const requested = await again.execute(new RequestSupplierInvoiceApprovalCommand(ref.id, 1, staff));
    expect(requested).toMatchObject({ ok: true, value: { approval: 'pending', version: 2 } });
    expect((ctx.bus.commands.at(-1) as RequestApprovalCommand).input.title).toBe(
      'Factura F001-123 — Textiles Lima S.A.C.',
    );

    await reactor.handle(closed('approved', 'apr-2'));
    expect(ctx.invoices.rows.get(ref.id)).toMatchObject({ approval: 'approved', status: 'validated' });
    expect(await again.execute(new RequestSupplierInvoiceApprovalCommand(ref.id, 3, staff))).toMatchObject({
      ok: false,
      error: { code: 'payables.approval_not_rejected' },
    });
  });

  it('usa el id del proveedor si ya no lo encuentra y registra el número de la OC', async () => {
    const ctx = setup();
    const ref = await registered(ctx, {
      lines: [{ ...polo, quantity: '12', lineExtensionCents: 30_000, igvCents: 5_400 }],
    });
    await new PayablesApprovalReactor(ctx.invoices).handle(
      new ApprovalRequestClosed('apr-1', 'erp', 'supplier_invoice', ref.id, 1, 'rejected', false, null, null),
    );
    ctx.directory.suppliers = [];
    const handler = new RequestSupplierInvoiceApprovalHandler(ctx.invoices, ctx.directory, ctx.bus.bus);
    expect((await handler.execute(new RequestSupplierInvoiceApprovalCommand(ref.id, 1, staff))).ok).toBe(
      true,
    );
    const input = (ctx.bus.commands.at(-1) as RequestApprovalCommand).input;
    expect(input.title).toBe('Factura F001-123 — sup-1');
    expect(input.summary).toContainEqual({ label: 'Orden de compra', value: 'OC-000001' });
  });

  it('el reactor no falla si el repositorio falla', async () => {
    const reactor = new PayablesApprovalReactor({
      findById: () => Promise.reject(new Error('BD caída')),
    } as unknown as SupplierInvoiceRepository);
    await expect(
      reactor.handle(
        new ApprovalRequestClosed('a', 'erp', 'supplier_invoice', 'x', 1, 'approved', false, null, null),
      ),
    ).resolves.toBeUndefined();
    const empty = new PayablesApprovalReactor(setup().invoices);
    await expect(
      empty.handle(
        new ApprovalRequestClosed('a', 'erp', 'supplier_invoice', 'x', 1, 'approved', false, null, null),
      ),
    ).resolves.toBeUndefined();
  });
});

describe('disconformidad, anulación y detracción', () => {
  it('registra la disconformidad y anula con control de versión', async () => {
    const ctx = setup();
    const ref = await registered(ctx, {
      credit: { installments: [{ amountCents: 29_500, dueDate: '2027-01-30' }] },
    });
    const handler = new ChangeSupplierInvoiceHandler(ctx.invoices, ctx.clock);
    expect(
      await handler.execute(
        new ChangeSupplierInvoiceCommand('nada', 0, { kind: 'cancel', reason: 'Duplicada' }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.invoice_not_found' },
    });
    expect(
      await handler.execute(
        new ChangeSupplierInvoiceCommand(ref.id, 5, { kind: 'cancel', reason: 'Duplicada' }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    const disconformity = await handler.execute(
      new ChangeSupplierInvoiceCommand(ref.id, 0, {
        kind: 'disconformity',
        reason: 'Llegaron 2 polos manchados',
      }),
    );
    expect(disconformity).toMatchObject({ ok: true, value: { status: 'on_hold', version: 1 } });
    expect(
      await handler.execute(new ChangeSupplierInvoiceCommand(ref.id, 1, { kind: 'cancel', reason: 'x' })),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.reason_required' },
    });
    ctx.invoices.failSaves = 1;
    expect(
      await handler.execute(
        new ChangeSupplierInvoiceCommand(ref.id, 1, { kind: 'cancel', reason: 'Duplicada' }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    expect(
      await handler.execute(
        new ChangeSupplierInvoiceCommand(ref.id, 1, { kind: 'cancel', reason: 'Duplicada' }),
      ),
    ).toMatchObject({
      ok: true,
      value: { status: 'cancelled', version: 2 },
    });
  });

  it('registra el depósito de la detracción', async () => {
    const ctx = setup();
    const ref = await registered(
      ctx,
      {
        lines: [
          {
            description: 'Servicio',
            quantity: '1',
            unitValue: '1000',
            lineExtensionCents: 100_000,
            igvCents: 18_000,
          },
        ],
        detraction: { code: '037', percent: '12.00', amountCents: 14_160 },
      },
      null,
    );
    const detractionId = ctx.invoices.rows.get(ref.id)?.detraction?.id ?? '';
    const handler = new DepositDetractionHandler(ctx.invoices, ctx.clock);
    const deposit = (id: string, version: number, certificate = '55501234') =>
      handler.execute(new DepositDetractionCommand(id, version, '2026-12-14', certificate, null));
    expect(await deposit('nada', 0)).toMatchObject({
      ok: false,
      error: { code: 'payables.detraction_not_found' },
    });
    expect(await deposit(detractionId, 5)).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    expect(await deposit(detractionId, 0, 'x')).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_certificate' },
    });
    ctx.invoices.failSaves = 1;
    expect(await deposit(detractionId, 0)).toMatchObject({
      ok: false,
      error: { code: 'payables.version_mismatch' },
    });
    expect(await deposit(detractionId, 0)).toMatchObject({ ok: true, value: { version: 1 } });
    expect(ctx.invoices.rows.get(ref.id)?.detraction).toMatchObject({
      status: 'deposited',
      certificateNumber: '55501234',
    });
  });
});

describe('consultas', () => {
  it('delegan en el read model con la fecha de Lima', async () => {
    const calls: unknown[][] = [];
    const page = { items: [], total: 0 };
    const queries: PayablesQueries = {
      invoices: async (...args) => (calls.push(['invoices', ...args]), page),
      invoice: async (id, today) => (
        calls.push(['invoice', id, today]),
        id === 'x' ? null : ({ id } as never)
      ),
      payables: async (...args) => (calls.push(['payables', ...args]), page),
      aging: async (today) => (calls.push(['aging', today]), []),
      detractions: async (...args) => (calls.push(['detractions', ...args]), page),
    };
    const clock = new FixedClock(new Date('2026-12-15T03:00:00Z'));
    const invoiceFilter = {
      q: null,
      status: null,
      matchStatus: null,
      supplierId: null,
      from: null,
      to: null,
      page: 1,
      pageSize: 20,
    };
    await new ListSupplierInvoicesHandler(queries).execute(new ListSupplierInvoicesQuery(invoiceFilter));
    expect(
      await new GetSupplierInvoiceHandler(queries, clock).execute(new GetSupplierInvoiceQuery('x')),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.invoice_not_found' },
    });
    expect(
      await new GetSupplierInvoiceHandler(queries, clock).execute(new GetSupplierInvoiceQuery('y')),
    ).toMatchObject({ ok: true });
    const payableFilter = {
      status: null,
      supplierId: null,
      currency: null,
      overdue: false,
      dueTo: null,
      page: 1,
      pageSize: 20,
    };
    await new ListPayablesHandler(queries, clock).execute(new ListPayablesQuery(payableFilter));
    await new PayablesAgingHandler(queries, clock).execute();
    await new ListDetractionsHandler(queries, clock).execute(
      new ListDetractionsQuery({ status: 'overdue', page: 1, pageSize: 20 }),
    );
    expect(calls).toEqual([
      ['invoices', invoiceFilter],
      ['invoice', 'x', '2026-12-14'],
      ['invoice', 'y', '2026-12-14'],
      ['payables', payableFilter, '2026-12-14'],
      ['aging', '2026-12-14'],
      ['detractions', { status: 'overdue', page: 1, pageSize: 20 }, '2026-12-14'],
    ]);
  });
});
