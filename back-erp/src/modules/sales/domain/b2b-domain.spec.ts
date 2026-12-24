import { B2bCustomer } from './b2b-customer';
import { addDays, type PricedVariant, Quote, type QuoteDraftInput, taxIncluded } from './quote';

const RUC = '20100070970';
const ids = (n: number, prefix = 'c') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

const newCustomer = () => {
  const result = B2bCustomer.create({
    id: 'cust-1',
    documentNumber: RUC,
    data: {
      legalName: '  Distribuidora Andina S.A.C. ',
      fiscalAddress: 'Av. Arequipa 123, Lima',
      email: 'Compras@Andina.pe',
      ubigeoCode: '150101',
    },
    contacts: [{ name: 'Lucía Ramos', email: 'lucia@andina.pe' }, { name: 'Pedro Díaz' }],
    contactIds: ids(2),
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

describe('B2bCustomer', () => {
  it('nace activo, al contado y con el primer contacto como principal', () => {
    const customer = newCustomer();
    const props = customer.snapshot();
    expect(props).toMatchObject({
      documentNumber: RUC,
      legalName: 'Distribuidora Andina S.A.C.',
      email: 'compras@andina.pe',
      status: 'active',
      credit: null,
      version: 0,
    });
    expect(props.contacts[0]!.isPrimary).toBe(true);
    expect(customer.paymentTermsDays).toBe(0);
    expect(customer.creditLimitCents).toBe(0);
  });

  it('valida RUC, datos y contactos', () => {
    const base = { id: 'x', data: { legalName: 'A', fiscalAddress: 'B' }, contacts: [], contactIds: [] };
    expect(B2bCustomer.create({ ...base, documentNumber: '20100070971' }).ok).toBe(false);
    const cases = [
      { legalName: '', fiscalAddress: 'B' },
      { legalName: 'A', fiscalAddress: ' ' },
      { legalName: 'A', fiscalAddress: 'B', tradeName: 'x'.repeat(201) },
      { legalName: 'A', fiscalAddress: 'B', email: 'malo' },
      { legalName: 'A', fiscalAddress: 'B', phone: 'abc' },
      { legalName: 'A', fiscalAddress: 'B', ubigeoCode: '15' },
    ];
    for (const data of cases) {
      const result = B2bCustomer.create({ ...base, documentNumber: RUC, data });
      expect(result.ok ? null : result.error.code).toBe('sales.invalid_customer');
    }
    const twoPrimaries = B2bCustomer.create({
      ...base,
      documentNumber: RUC,
      contacts: [
        { name: 'A', isPrimary: true },
        { name: 'B', isPrimary: true },
      ],
      contactIds: ids(2),
    });
    expect(twoPrimaries.ok ? null : twoPrimaries.error.code).toBe('sales.invalid_contacts');
    const badContact = B2bCustomer.create({
      ...base,
      documentNumber: RUC,
      contacts: [{ name: 'A', email: 'x' }],
      contactIds: ids(1),
    });
    expect(badContact.ok ? null : badContact.error.code).toBe('sales.invalid_contacts');
    const tooMany = B2bCustomer.create({
      ...base,
      documentNumber: RUC,
      contacts: Array.from({ length: 11 }, () => ({ name: 'A' })),
      contactIds: ids(11),
    });
    expect(tooMany.ok).toBe(false);
  });

  it('actualiza datos y contactos subiendo la versión', () => {
    const customer = newCustomer();
    expect(
      customer.update(
        { legalName: 'Andina SAC', fiscalAddress: 'Jr. Lima 1', isWithholdingAgent: true },
        [{ name: 'Ana', isPrimary: true }],
        ['k1'],
      ).ok,
    ).toBe(true);
    expect(customer.snapshot()).toMatchObject({
      legalName: 'Andina SAC',
      isWithholdingAgent: true,
      version: 1,
    });
    expect(customer.update({ legalName: '', fiscalAddress: 'x' }, [], []).ok).toBe(false);
    expect(customer.update({ legalName: 'A', fiscalAddress: 'x' }, [{ name: '' }], ['k']).ok).toBe(false);
  });

  it('se bloquea y desbloquea; bloqueado no se le vende', () => {
    const customer = newCustomer();
    expect(customer.canSell().ok).toBe(true);
    expect(customer.setBlocked(false)).toEqual({ ok: true, value: false });
    expect(customer.setBlocked(true)).toEqual({ ok: true, value: true });
    expect(customer.setBlocked(true)).toEqual({ ok: true, value: false });
    const blocked = customer.canSell();
    expect(blocked.ok ? null : blocked.error.code).toBe('sales.customer_blocked');
    expect(customer.setBlocked(false)).toEqual({ ok: true, value: true });
  });

  it('la cobranza lo retiene y lo libera; un bloqueado sigue bloqueado', () => {
    const customer = newCustomer();
    expect(customer.releaseCollectionsHold()).toBe(false);
    expect(customer.holdForCollections()).toBe(true);
    expect(customer.holdForCollections()).toBe(false);
    expect(customer.snapshot()).toMatchObject({ status: 'credit_hold', version: 1 });
    expect(customer.canSell().ok).toBe(true);
    expect(customer.releaseCollectionsHold()).toBe(true);
    expect(customer.snapshot().status).toBe('active');
    customer.setBlocked(true);
    expect(customer.holdForCollections()).toBe(false);
  });

  it('valida la solicitud de crédito', () => {
    const today = '2027-01-10';
    const valid = {
      limitCents: 500_000,
      termsDays: 30,
      reviewOn: null,
      today,
      notes: ' Historial de 6 meses ',
    };
    const ok = B2bCustomer.validateCreditRequest(valid);
    expect(ok.ok && ok.value).toMatchObject({ termsDays: 30, notes: 'Historial de 6 meses' });
    for (const bad of [
      { ...valid, limitCents: 0 },
      { ...valid, limitCents: 1.5 },
      { ...valid, limitCents: 2_000_000_000 },
      { ...valid, termsDays: 45 },
      { ...valid, reviewOn: today },
      { ...valid, notes: 'x'.repeat(2001) },
    ]) {
      const result = B2bCustomer.validateCreditRequest(bad);
      expect(result.ok ? null : result.error.code).toBe('sales.invalid_credit');
    }
    expect(B2bCustomer.validateCreditRequest({ ...valid, notes: '  ' })).toMatchObject({
      value: { notes: null },
    });
  });

  it('primera línea: pendiente, aprobada y usable; una sola solicitud a la vez', () => {
    const customer = newCustomer();
    const request = {
      limitCents: 500_000,
      termsDays: 30 as const,
      reviewOn: '2027-07-01',
      notes: 'ok',
      approvalRequestId: 'ap1',
    };
    expect(customer.requestCredit(request).ok).toBe(true);
    expect(customer.snapshot().credit).toMatchObject({
      status: 'pending',
      limitCents: 0,
      request: { approvalRequestId: 'ap1' },
    });
    expect(customer.paymentTermsDays).toBe(0);
    const again = customer.requestCredit({ ...request, approvalRequestId: 'ap2' });
    expect(again.ok ? null : again.error.code).toBe('sales.credit_request_pending');
    expect(customer.resolveCreditRequest('otra', 'approved', 'u1', new Date())).toBe(false);
    const now = new Date('2027-01-11T15:00:00Z');
    expect(customer.resolveCreditRequest('ap1', 'approved', 'u1', now)).toBe(true);
    expect(customer.snapshot().credit).toMatchObject({
      status: 'active',
      limitCents: 500_000,
      termsDays: 30,
      approvedByUserId: 'u1',
      approvedAt: now,
      reviewOn: '2027-07-01',
      request: null,
    });
    expect(customer.paymentTermsDays).toBe(30);
    expect(customer.creditLimitCents).toBe(500_000);
  });

  it('un aumento rechazado conserva la línea vigente; suspender vuelve al contado', () => {
    const customer = newCustomer();
    customer.requestCredit({
      limitCents: 100_000,
      termsDays: 15,
      reviewOn: null,
      notes: null,
      approvalRequestId: 'a',
    });
    customer.resolveCreditRequest('a', 'approved', 'u1', new Date());
    customer.requestCredit({
      limitCents: 900_000,
      termsDays: 60,
      reviewOn: null,
      notes: 'más',
      approvalRequestId: 'b',
    });
    expect(customer.creditLimitCents).toBe(100_000);
    customer.resolveCreditRequest('b', 'rejected', 'u2', new Date());
    expect(customer.snapshot().credit).toMatchObject({
      status: 'active',
      limitCents: 100_000,
      termsDays: 15,
      request: null,
    });
    expect(customer.suspendCredit('Mora reiterada')).toEqual({ ok: true, value: true });
    expect(customer.snapshot().credit).toMatchObject({ status: 'suspended', notes: 'Mora reiterada' });
    expect(customer.paymentTermsDays).toBe(0);
    expect(customer.suspendCredit(null)).toEqual({ ok: true, value: false });
    // Reactivar: pide de nuevo y se aprueba.
    customer.requestCredit({
      limitCents: 200_000,
      termsDays: 30,
      reviewOn: null,
      notes: null,
      approvalRequestId: 'c',
    });
    expect(customer.snapshot().credit?.status).toBe('suspended');
    customer.resolveCreditRequest('c', 'approved', 'u3', new Date());
    expect(customer.creditLimitCents).toBe(200_000);
  });

  it('primera solicitud rechazada queda registrada; retirada, como si no se hubiera pedido', () => {
    const rejected = newCustomer();
    rejected.requestCredit({
      limitCents: 1,
      termsDays: 15,
      reviewOn: null,
      notes: null,
      approvalRequestId: 'r',
    });
    rejected.resolveCreditRequest('r', 'rejected', 'u', new Date());
    expect(rejected.snapshot().credit?.status).toBe('rejected');
    rejected.requestCredit({
      limitCents: 1,
      termsDays: 15,
      reviewOn: null,
      notes: null,
      approvalRequestId: 'r2',
    });
    expect(rejected.snapshot().credit?.status).toBe('pending');

    const withdrawn = newCustomer();
    withdrawn.requestCredit({
      limitCents: 1,
      termsDays: 15,
      reviewOn: null,
      notes: null,
      approvalRequestId: 'w',
    });
    withdrawn.resolveCreditRequest('w', 'cancelled', null, new Date());
    expect(withdrawn.snapshot().credit).toBeNull();
    expect(withdrawn.suspendCredit(null)).toEqual({ ok: true, value: false });
  });
});

const price = (over: Partial<PricedVariant> = {}): PricedVariant => ({
  variantId: 'v1',
  sku: 'LIBRO-1',
  name: 'Libro de cocina',
  taxCategory: 'gravado',
  listUnitPriceCents: 11_800,
  minimumUnitPriceCents: 9_000,
  sellable: true,
  ...over,
});

const TODAY = '2027-01-10';

const draft = (over: Partial<QuoteDraftInput> = {}): QuoteDraftInput => ({
  lines: [
    { variantId: 'v1', quantity: 10, discountPercent: 10 },
    { variantId: 'v2', quantity: 3, discountPercent: 0, description: ' Pack especial ' },
  ],
  lineIds: ids(2, 'l'),
  prices: new Map([
    ['v1', price()],
    [
      'v2',
      price({
        variantId: 'v2',
        sku: 'AGUA',
        name: 'Agua',
        taxCategory: 'exonerado',
        listUnitPriceCents: 250,
        minimumUnitPriceCents: null,
      }),
    ],
  ]),
  validUntil: null,
  today: TODAY,
  terms: '  Entrega en 3 días ',
  igvBasisPoints: 1800,
  ...over,
});

const newQuote = (over: Partial<QuoteDraftInput> = {}) => {
  const result = Quote.create({
    ...draft(over),
    id: 'q1',
    number: 'COT-000001',
    customerId: 'cust-1',
    priceListId: null,
    salesRepUserId: 'u1',
  });
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

const code = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? null : result.error!.code);

describe('Quote', () => {
  it('helpers de fecha e IGV', () => {
    expect(addDays('2027-01-30', 3)).toBe('2027-02-02');
    expect(taxIncluded(11_800, 'gravado', 1800)).toBe(1_800);
    expect(taxIncluded(0, 'gravado', 1800)).toBe(0);
    expect(taxIncluded(500, 'exonerado', 1800)).toBe(0);
  });

  it('precia las líneas con descuento e IGV y arma los totales', () => {
    const quote = newQuote();
    const props = quote.snapshot();
    expect(props).toMatchObject({
      status: 'draft',
      validUntil: '2027-01-25',
      terms: 'Entrega en 3 días',
      currency: 'PEN',
    });
    expect(props.lines[0]).toMatchObject({
      lineNumber: 1,
      sku: 'LIBRO-1',
      description: 'Libro de cocina',
      discountBasisPoints: 1000,
      unitPriceCents: 10_620,
      totalCents: 106_200,
      taxCents: 16_200,
      belowMinimum: false,
    });
    expect(props.lines[1]).toMatchObject({ description: 'Pack especial', totalCents: 750, taxCents: 0 });
    expect(props.totals).toEqual({
      subtotalCents: 118_750,
      discountCents: 11_800,
      taxCents: 16_200,
      totalCents: 106_950,
    });
    expect(quote.approvalFacts()).toEqual({ discountPercent: 10, amountCents: 106_950, belowMinimum: false });
  });

  it('bajo el precio mínimo el descuento se informa como desconocido', () => {
    const quote = newQuote({
      lines: [{ variantId: 'v1', quantity: 1, discountPercent: 25.5 }],
      lineIds: ['l1'],
    });
    expect(quote.snapshot().lines[0]).toMatchObject({ discountBasisPoints: 2550, belowMinimum: true });
    expect(quote.approvalFacts()).toMatchObject({ discountPercent: null, belowMinimum: true });
  });

  it('valida líneas, validez y condiciones', () => {
    const create = (over: Partial<QuoteDraftInput>) =>
      Quote.create({
        ...draft(over),
        id: 'q',
        number: 'COT-1',
        customerId: 'c',
        priceListId: null,
        salesRepUserId: null,
      });
    expect(code(create({ lines: [], lineIds: [] }))).toBe('sales.invalid_quote');
    expect(
      code(
        create({
          lines: [
            { variantId: 'v1', quantity: 1, discountPercent: 0 },
            { variantId: 'v1', quantity: 2, discountPercent: 0 },
          ],
        }),
      ),
    ).toBe('sales.invalid_quote');
    expect(code(create({ lines: [{ variantId: 'v1', quantity: 0, discountPercent: 0 }] }))).toBe(
      'sales.invalid_quote',
    );
    expect(code(create({ lines: [{ variantId: 'v1', quantity: 1, discountPercent: 10.123 }] }))).toBe(
      'sales.invalid_quote',
    );
    expect(code(create({ lines: [{ variantId: 'v1', quantity: 1, discountPercent: 101 }] }))).toBe(
      'sales.invalid_quote',
    );
    expect(code(create({ lines: [{ variantId: 'zz', quantity: 1, discountPercent: 0 }] }))).toBe(
      'sales.variant_not_sellable',
    );
    expect(
      code(
        create({
          lines: [{ variantId: 'v1', quantity: 1, discountPercent: 0 }],
          prices: new Map([['v1', price({ sellable: false })]]),
        }),
      ),
    ).toBe('sales.variant_not_sellable');
    expect(
      code(
        create({
          lines: [{ variantId: 'v1', quantity: 1, discountPercent: 0 }],
          prices: new Map([['v1', price({ listUnitPriceCents: null })]]),
        }),
      ),
    ).toBe('sales.variant_without_price');
    expect(code(create({ validUntil: '2027-01-09' }))).toBe('sales.invalid_quote');
    expect(code(create({ validUntil: addDays(TODAY, 91) }))).toBe('sales.invalid_quote');
    expect(code(create({ validUntil: '10/01/2027' }))).toBe('sales.invalid_quote');
    expect(code(create({ terms: 'x'.repeat(2001) }))).toBe('sales.invalid_quote');
    expect(create({ terms: null, validUntil: TODAY }).ok).toBe(true);
  });

  it('se edita solo en borrador', () => {
    const quote = newQuote();
    expect(
      quote.edit(
        draft({
          lines: [{ variantId: 'v1', quantity: 2, discountPercent: 0 }],
          lineIds: ['n1'],
          terms: null,
        }),
      ).ok,
    ).toBe(true);
    expect(quote.snapshot()).toMatchObject({ version: 1, terms: null, totals: { totalCents: 23_600 } });
    expect(code(quote.edit(draft({ lines: [] })))).toBe('sales.invalid_quote');
    expect(code(quote.edit(draft({ validUntil: '2020-01-01' })))).toBe('sales.invalid_quote');
    expect(code(quote.edit(draft({ terms: 'x'.repeat(3000) })))).toBe('sales.invalid_quote');
    quote.submit('ap', true, TODAY);
    expect(code(quote.edit(draft()))).toBe('sales.invalid_quote_status');
  });

  it('enviar con aprobación: aprobada pasa a enviada, rechazada vuelve a borrador', () => {
    const quote = newQuote();
    expect(quote.submit('ap1', false, TODAY).ok).toBe(true);
    expect(quote.snapshot()).toMatchObject({ status: 'pending_approval', approvalRequestId: 'ap1' });
    expect(code(quote.submit('ap1', false, TODAY))).toBe('sales.invalid_quote_status');
    expect(quote.resolveApproval('otra', 'approved', null)).toBe(false);
    expect(quote.resolveApproval('ap1', 'rejected', 'Mucho descuento')).toBe(true);
    expect(quote.snapshot()).toMatchObject({
      status: 'draft',
      statusReason: 'Descuento rechazado: Mucho descuento',
    });
    quote.submit('ap2', false, TODAY);
    quote.resolveApproval('ap2', 'cancelled', null);
    expect(quote.snapshot().statusReason).toBe('Solicitud retirada');
    quote.submit('ap3', false, TODAY);
    quote.resolveApproval('ap3', 'approved', null);
    expect(quote.snapshot()).toMatchObject({ status: 'sent', statusReason: null });
    expect(quote.resolveApproval('ap3', 'approved', null)).toBe(false);
  });

  it('no se envía con la validez vencida', () => {
    const quote = newQuote({ validUntil: TODAY });
    expect(code(quote.submit('a', true, '2027-01-11'))).toBe('sales.quote_expired');
  });

  it('el cliente acepta dentro de la validez o rechaza con motivo; vencida no se acepta', () => {
    const accepted = newQuote();
    expect(code(accepted.accept('so1', TODAY))).toBe('sales.invalid_quote_status');
    accepted.submit('a', true, TODAY);
    expect(accepted.accept('so1', '2027-01-25').ok).toBe(true);
    expect(accepted.snapshot()).toMatchObject({ status: 'accepted', convertedSalesOrderId: 'so1' });
    expect(code(accepted.reject('No'))).toBe('sales.invalid_quote_status');

    const rejected = newQuote();
    rejected.submit('a', true, TODAY);
    expect(code(rejected.reject(' x '))).toBe('sales.invalid_reason');
    expect(rejected.reject('Compró a otro proveedor').ok).toBe(true);
    expect(rejected.snapshot()).toMatchObject({
      status: 'rejected',
      statusReason: 'Compró a otro proveedor',
    });

    const expired = newQuote();
    expired.submit('a', true, TODAY);
    expect(expired.effectiveStatus('2027-01-26')).toBe('expired');
    expect(code(expired.accept('so', '2027-01-26'))).toBe('sales.quote_expired');
    expect(expired.expire(TODAY)).toBe(false);
    expect(expired.expire('2027-01-26')).toBe(true);
    expect(expired.status).toBe('expired');
    expect(expired.expire('2027-01-27')).toBe(false);
  });
});
