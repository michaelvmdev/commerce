import {
  complaintFiledV1,
  complaintUpdatedV1,
  customerAnonymizedV1,
  invoiceIssuedV1,
  orderCancelledV1,
  orderPaidV1,
  createIntegrationEvent,
  parseIntegrationEvent,
  priceChangedV1,
  productCreatedV1,
  refundCompletedV1,
  chargeDisputedV1,
  disputeResolvedV1,
  reserveStockRequestSchema,
  returnInspectedV1,
  returnRequestedV1,
  reserveStockResponseSchema,
  settingsChangedV1,
  companyProfileChangedV1,
  ECOMMERCE_SETTING_KEYS,
  isEcommerceSettingKey,
  shipmentDeliveredV1,
  shipmentDispatchedV1,
  stockUpdatedV1,
} from './index';

const EVENT_ID = '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b';
const VARIANT_ID = '0193a1b2-c3d4-7e5f-8a6b-000000000011';
const PRODUCT_ID = '0193a1b2-c3d4-7e5f-8a6b-000000000010';
const meta = { eventId: EVENT_ID, occurredAt: new Date('2026-12-10T15:00:00Z'), correlationId: 'req-1' };

const productPayload = {
  productId: PRODUCT_ID,
  name: 'Polo básico',
  kind: 'variant' as const,
  status: 'active' as const,
  version: 1,
  variants: [
    {
      variantId: VARIANT_ID,
      sku: 'POLO-ROJ-M',
      name: 'Polo básico rojo M',
      optionValues: { Color: 'Rojo', Talla: 'M' },
      taxCategory: 'gravado' as const,
      isSellable: true,
      weightGrams: 180,
      status: 'active' as const,
    },
  ],
};

describe('createIntegrationEvent', () => {
  it('arma el sobre con tipo, versión y productor del esquema', () => {
    const event = createIntegrationEvent(productCreatedV1, meta, productPayload);
    expect(event).toMatchObject({
      eventId: EVENT_ID,
      eventType: 'ProductCreated',
      eventVersion: 1,
      producer: 'erp',
      occurredAt: '2026-12-10T15:00:00.000Z',
      correlationId: 'req-1',
    });
  });

  it('acepta la fecha como texto y omite correlationId si no hay', () => {
    const event = createIntegrationEvent(
      stockUpdatedV1,
      { eventId: EVENT_ID, occurredAt: '2026-12-10T15:00:00-05:00' },
      { items: [{ variantId: VARIANT_ID, onlineAvailable: 3, status: 'low_stock', version: 7 }] },
    );
    expect(event.occurredAt).toBe('2026-12-10T15:00:00-05:00');
    expect('correlationId' in event).toBe(false);
  });

  it('falla al producir un evento inválido (bug del productor)', () => {
    expect(() =>
      createIntegrationEvent(priceChangedV1, meta, {
        variantId: VARIANT_ID,
        priceListCode: 'DEFAULT',
        currency: 'PEN',
        priceCents: -1,
        compareAtPriceCents: null,
        minimumPriceCents: null,
        taxCategory: 'gravado',
        validFrom: null,
        validTo: null,
        version: 1,
      }),
    ).toThrow();
  });
});

describe('parseIntegrationEvent', () => {
  it('reconoce y valida un evento conocido', () => {
    const raw = JSON.parse(JSON.stringify(createIntegrationEvent(productCreatedV1, meta, productPayload)));
    const result = parseIntegrationEvent(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.event.eventType).toBe('ProductCreated');
  });

  it('rechaza valores que no son objetos', () => {
    expect(parseIntegrationEvent('texto')).toMatchObject({ ok: false, reason: 'not_an_object' });
    expect(parseIntegrationEvent(null)).toMatchObject({ ok: false, reason: 'not_an_object' });
  });

  it('rechaza eventos o versiones desconocidas', () => {
    expect(parseIntegrationEvent({ eventType: 'OrderShipped', eventVersion: 1 })).toMatchObject({
      ok: false,
      reason: 'unknown_event',
    });
    expect(parseIntegrationEvent({ eventType: 'ProductCreated', eventVersion: 2 })).toMatchObject({
      ok: false,
      reason: 'unknown_event',
    });
  });

  it('describe los errores de validación con su ruta', () => {
    const raw = {
      ...createIntegrationEvent(productCreatedV1, meta, productPayload),
      producer: 'ecommerce',
      extra: true,
    };
    const result = parseIntegrationEvent(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('invalid');
      expect(result.issues.some((i) => i.startsWith('producer'))).toBe(true);
      expect(result.issues.some((i) => i.startsWith('(raíz)'))).toBe(true);
    }
  });

  it('valida ComplaintFiled del e-commerce y rechaza un correlativo mal formado', () => {
    const payload = {
      complaintId: '01890a5d-ac96-774b-bcce-b302099a8057',
      code: '2026-000123',
      kind: 'claim' as const,
      consumer: {
        name: 'Ana Pérez',
        documentType: 'dni' as const,
        documentNumber: '12345678',
        address: 'Av. Arequipa 123, Lima',
        phone: '+51987654321',
        email: 'ana@example.com',
        isMinor: false,
        guardianName: null,
      },
      good: {
        type: 'product' as const,
        description: 'Polo básico',
        amountClaimedCents: 4_990,
        orderNumber: '10023',
        orderId: null,
      },
      detail: 'Llegó roto',
      consumerRequest: 'Cambio del producto',
      responseChannel: 'email' as const,
      filedAt: '2026-12-15T15:00:00.000Z',
      dueOn: '2027-01-07',
    };
    const event = createIntegrationEvent(complaintFiledV1, meta, payload);
    expect(event.producer).toBe('ecommerce');
    expect(parseIntegrationEvent(event)).toMatchObject({ ok: true });
    expect(parseIntegrationEvent({ ...event, payload: { ...payload, code: '2026-123' } })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('valida ComplaintUpdated: estado, respuesta y versión de la hoja', () => {
    const answered = createIntegrationEvent(complaintUpdatedV1, meta, {
      complaintId: '01890a5d-ac96-774b-bcce-b302099a8057',
      code: '2026-000123',
      status: 'answered',
      response: 'Le enviamos un producto nuevo',
      respondedAt: '2026-12-16T15:00:00.000Z',
      closedAt: null,
      version: 2,
    });
    expect(parseIntegrationEvent(answered)).toMatchObject({ ok: true });
    for (const payload of [
      { ...answered.payload, version: 0 },
      { ...answered.payload, status: 'pending' },
      { ...answered.payload, response: '' },
    ]) {
      expect(parseIntegrationEvent({ ...answered, payload })).toMatchObject({ ok: false, reason: 'invalid' });
    }
  });

  it('valida CustomerAnonymized: solicitud, cliente opcional y pedidos pagados', () => {
    const anonymized = createIntegrationEvent(customerAnonymizedV1, meta, {
      requestId: '01890a5d-ac96-774b-bcce-b302099a8057',
      customerId: null,
      orderIds: [EVENT_ID],
      anonymizedAt: '2026-12-17T15:00:00.000Z',
    });
    expect(parseIntegrationEvent(anonymized)).toMatchObject({ ok: true });
    for (const payload of [
      { ...anonymized.payload, orderIds: ['10001'] },
      { ...anonymized.payload, customerId: 'cliente' },
      { ...anonymized.payload, anonymizedAt: 'ayer' },
    ]) {
      expect(parseIntegrationEvent({ ...anonymized, payload })).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
    }
  });

  it('valida OrderPaid y OrderCancelled del e-commerce', () => {
    const paid = createIntegrationEvent(orderPaidV1, meta, {
      orderId: EVENT_ID,
      orderNumber: 10_001,
      placedAt: '2026-12-15T14:50:00.000Z',
      paidAt: '2026-12-15T15:00:00.000Z',
      currency: 'PEN',
      customer: {
        ecommerceCustomerId: null,
        name: 'Ana Torres',
        email: 'ana@example.com',
        phone: '+51987654321',
      },
      invoice: {
        kind: 'boleta',
        documentType: 'dni',
        documentNumber: '45678912',
        name: 'Ana Torres',
        fiscalAddress: null,
      },
      shipTo: {
        recipientName: 'Ana Torres',
        phone: '+51987654321',
        ubigeoCode: '150122',
        department: 'LIMA',
        province: 'LIMA',
        district: 'MIRAFLORES',
        addressLine1: 'Av. Larco 123',
        addressLine2: null,
        reference: null,
      },
      shipping: {
        methodCode: 'STANDARD',
        methodName: 'Envío estándar',
        priceCents: 1_000,
        discountCents: 0,
        estimatedFrom: '2026-12-17',
        estimatedTo: '2026-12-18',
      },
      totals: {
        itemsSubtotalCents: 5_980,
        itemsDiscountCents: 1_000,
        orderDiscountCents: 0,
        shippingCents: 1_000,
        shippingDiscountCents: 0,
        taxCents: 912,
        totalCents: 5_980,
      },
      payment: {
        paymentId: EVENT_ID,
        provider: 'culqi',
        method: 'card',
        chargeId: 'chr_test_1',
        amountCents: 5_980,
        cardBrand: 'Visa',
        cardLast4: '1111',
        installments: null,
        feeCents: 250,
      },
      lines: [
        {
          orderLineId: EVENT_ID,
          variantId: VARIANT_ID,
          sku: 'POLO-M',
          description: 'Polo básico — M',
          quantity: 2,
          unitPriceCents: 2_990,
          discountCents: 1_000,
          totalCents: 4_980,
          taxCategory: 'gravado',
          taxCents: 760,
          isGift: false,
          referenceUnitPriceCents: null,
        },
      ],
    });
    expect(paid.producer).toBe('ecommerce');
    expect(parseIntegrationEvent(paid).ok).toBe(true);
    expect(
      parseIntegrationEvent({
        ...paid,
        payload: { ...paid.payload, payment: { ...paid.payload.payment, cardLast4: '11' } },
      }),
    ).toMatchObject({ ok: false, reason: 'invalid' });
    expect(
      parseIntegrationEvent({
        ...paid,
        payload: { ...paid.payload, shipTo: { ...paid.payload.shipTo, ubigeoCode: '15' } },
      }),
    ).toMatchObject({ ok: false, reason: 'invalid' });

    const cancelled = createIntegrationEvent(orderCancelledV1, meta, {
      orderId: EVENT_ID,
      orderNumber: 10_001,
      reason: 'No se recibió el pago a tiempo',
      cancelledBy: 'system',
      cancelledAt: '2026-12-15T15:30:00.000Z',
      wasPaid: false,
    });
    expect(parseIntegrationEvent(cancelled).ok).toBe(true);
  });

  it('valida InvoiceIssued del ERP (comprobante y nota de crédito)', () => {
    const issued = createIntegrationEvent(invoiceIssuedV1, meta, {
      invoiceId: EVENT_ID,
      orderId: PRODUCT_ID,
      docType: 'boleta',
      series: 'B001',
      number: 12,
      issueDate: '2026-12-16',
      issuedAt: '2026-12-16T15:00:00.000Z',
      currency: 'PEN',
      totalCents: 5990,
      taxCents: 914,
      sunatStatus: 'accepted',
      pdfUrl: 'https://pse.example/b001-12.pdf',
      xmlUrl: null,
      reference: null,
      reason: null,
    });
    expect(parseIntegrationEvent(issued)).toMatchObject({
      ok: true,
      event: { eventType: 'InvoiceIssued', producer: 'erp' },
    });
    const note = {
      ...issued,
      payload: {
        ...issued.payload,
        docType: 'nota_credito',
        series: 'BC01',
        reference: { invoiceId: VARIANT_ID, docType: 'boleta', series: 'B001', number: 12 },
        reason: 'Anulación de la operación',
      },
    };
    expect(parseIntegrationEvent(note).ok).toBe(true);
    expect(parseIntegrationEvent({ ...issued, payload: { ...issued.payload, series: 'b1' } })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('valida ShipmentDispatched y ShipmentDelivered con la foto del despacho', () => {
    const shipment = {
      shipmentId: EVENT_ID,
      orderId: PRODUCT_ID,
      shipmentNumber: 'WEB-10004-1',
      status: 'dispatched' as const,
      carrier: { code: 'OLVA', name: 'Olva Courier' },
      trackingNumber: 'OLV123',
      trackingUrl: 'https://tracking.example/OLV123',
      dispatchedAt: '2026-12-16T15:00:00.000Z',
      deliveredAt: null,
      receivedBy: null,
      estimatedFrom: '2026-12-18',
      estimatedTo: '2026-12-21',
      items: [{ orderLineId: VARIANT_ID, sku: 'POLO-ROJ-M', quantity: 2 }],
      version: 0,
    };
    const dispatched = createIntegrationEvent(shipmentDispatchedV1, meta, shipment);
    expect(parseIntegrationEvent(dispatched)).toMatchObject({
      ok: true,
      event: { eventType: 'ShipmentDispatched', producer: 'erp' },
    });
    const delivered = createIntegrationEvent(shipmentDeliveredV1, meta, {
      ...shipment,
      status: 'delivered',
      deliveredAt: '2026-12-19T20:00:00.000Z',
      receivedBy: 'Ana Quispe',
      version: 1,
    });
    expect(parseIntegrationEvent(delivered).ok).toBe(true);
    // Un "entregado" sin fecha o un despacho sin ítems no cumplen el contrato.
    expect(
      parseIntegrationEvent({ ...delivered, payload: { ...delivered.payload, deliveredAt: null } }).ok,
    ).toBe(false);
    expect(parseIntegrationEvent({ ...dispatched, payload: { ...dispatched.payload, items: [] } }).ok).toBe(
      false,
    );
  });

  it('valida el ciclo de una devolución: ReturnRequested, ReturnInspected y RefundCompleted', () => {
    const requested = createIntegrationEvent(returnRequestedV1, meta, {
      returnId: EVENT_ID,
      returnNumber: 3,
      orderId: PRODUCT_ID,
      orderNumber: 10004,
      reason: {
        code: 'wrong_item',
        name: 'Producto equivocado',
        storePaysShipping: true,
        restockable: true,
        isDefect: false,
      },
      comment: null,
      customer: { name: 'Ana Quispe', email: 'ana@example.com' },
      items: [{ orderLineId: VARIANT_ID, sku: 'POLO-ROJ-M', quantity: 1, refundCents: 4990 }],
      shippingRefundCents: 1000,
      approvedAt: '2026-12-20T15:00:00.000Z',
    });
    expect(parseIntegrationEvent(requested)).toMatchObject({
      ok: true,
      event: { eventType: 'ReturnRequested', producer: 'ecommerce' },
    });
    expect(parseIntegrationEvent({ ...requested, payload: { ...requested.payload, items: [] } }).ok).toBe(
      false,
    );

    const inspected = createIntegrationEvent(returnInspectedV1, meta, {
      returnId: EVENT_ID,
      orderId: PRODUCT_ID,
      receiptNumber: 'DEV-3',
      receivedAt: '2026-12-22T15:00:00.000Z',
      inspectedAt: '2026-12-22T16:00:00.000Z',
      items: [{ orderLineId: VARIANT_ID, quantity: 1, condition: 'resellable', accepted: true, notes: null }],
    });
    expect(parseIntegrationEvent(inspected)).toMatchObject({ ok: true, event: { producer: 'erp' } });
    expect(
      parseIntegrationEvent({
        ...inspected,
        payload: { ...inspected.payload, items: [{ ...inspected.payload.items[0], condition: 'usado' }] },
      }).ok,
    ).toBe(false);

    const refunded = createIntegrationEvent(refundCompletedV1, meta, {
      refundId: VARIANT_ID,
      returnId: EVENT_ID,
      orderId: PRODUCT_ID,
      orderNumber: 10004,
      amountCents: 5990,
      refundedAt: '2026-12-23T15:00:00.000Z',
      items: [{ orderLineId: VARIANT_ID, quantity: 1, totalCents: 4990, taxCents: 761 }],
      shipping: { totalCents: 1000, taxCents: 153 },
      cancelsOrder: false,
    });
    expect(parseIntegrationEvent(refunded).ok).toBe(true);
    // Un reembolso en cero no genera nota de crédito.
    expect(parseIntegrationEvent({ ...refunded, payload: { ...refunded.payload, amountCents: 0 } }).ok).toBe(
      false,
    );
    // Un reembolso sin devolución (manual o por cancelación) solo ajusta la cuenta por cobrar.
    const manual = createIntegrationEvent(refundCompletedV1, meta, {
      ...refunded.payload,
      returnId: null,
      items: [],
      shipping: null,
    });
    expect(parseIntegrationEvent(manual).ok).toBe(true);
    // Sin `cancelsOrder` (eventos anteriores al campo) cuenta como que no cancela.
    const { cancelsOrder: _omitted, ...withoutFlag } = manual.payload;
    const parsed = parseIntegrationEvent({ ...manual, payload: withoutFlag });
    expect(
      parsed.ok && parsed.event.eventType === 'RefundCompleted' && parsed.event.payload.cancelsOrder,
    ).toBe(false);
  });

  it('valida ChargeDisputed y DisputeResolved', () => {
    const disputed = createIntegrationEvent(chargeDisputedV1, meta, {
      disputeId: EVENT_ID,
      orderId: PRODUCT_ID,
      orderNumber: 10004,
      paymentId: VARIANT_ID,
      provider: 'culqi',
      chargeId: 'chr_test_abc',
      providerDisputeId: null,
      amountCents: 5990,
      currency: 'PEN',
      reason: 'Cliente desconoce el cargo',
      openedAt: '2026-12-23T15:00:00.000Z',
    });
    expect(parseIntegrationEvent(disputed).ok).toBe(true);
    expect(parseIntegrationEvent({ ...disputed, payload: { ...disputed.payload, amountCents: 0 } }).ok).toBe(
      false,
    );
    const resolved = createIntegrationEvent(disputeResolvedV1, meta, {
      disputeId: EVENT_ID,
      orderId: PRODUCT_ID,
      orderNumber: 10004,
      provider: 'culqi',
      chargeId: 'chr_test_abc',
      amountCents: 5990,
      outcome: 'won',
      resolvedAt: '2027-01-10T15:00:00.000Z',
    });
    expect(parseIntegrationEvent(resolved).ok).toBe(true);
    expect(
      parseIntegrationEvent({ ...resolved, payload: { ...resolved.payload, outcome: 'pending' } }).ok,
    ).toBe(false);
  });

  it('valida SettingsChanged con valores JSON y fechas calendario', () => {
    const event = createIntegrationEvent(settingsChangedV1, meta, {
      changes: [
        { kind: 'tax_parameter', key: 'igv_rate', value: 0.18, validFrom: '2011-03-01', validTo: null },
        {
          kind: 'business_policy',
          key: 'invoice_match_tolerance',
          value: { percent: 1 },
          validFrom: '2026-01-01',
          validTo: null,
        },
      ],
    });
    expect(parseIntegrationEvent(event).ok).toBe(true);
  });

  it('lista las claves de configuración que la tienda copia', () => {
    expect(isEcommerceSettingKey('igv_rate')).toBe(true);
    expect(isEcommerceSettingKey('uit')).toBe(false);
    expect(ECOMMERCE_SETTING_KEYS).toContain('return_window_days');
  });

  it('valida CompanyProfileChanged con RUC de 11 dígitos y versión', () => {
    const payload = {
      ruc: '20131312956',
      legalName: 'Comercial Andina S.A.C.',
      tradeName: null,
      fiscalAddress: 'Av. Arequipa 123, Lima',
      email: 'contacto@andina.pe',
      phone: null,
      website: null,
      version: 1_766_000_000_000,
    };
    expect(parseIntegrationEvent(createIntegrationEvent(companyProfileChangedV1, meta, payload)).ok).toBe(
      true,
    );
    expect(
      parseIntegrationEvent({
        ...createIntegrationEvent(companyProfileChangedV1, meta, payload),
        payload: { ...payload, ruc: '123' },
      }).ok,
    ).toBe(false);
  });
});

describe('API de reserva de stock', () => {
  it('valida la solicitud', () => {
    const request = {
      orderId: EVENT_ID,
      channel: 'ecommerce',
      lines: [{ orderLineId: PRODUCT_ID, variantId: VARIANT_ID, quantity: 2 }],
    };
    expect(reserveStockRequestSchema.safeParse(request).success).toBe(true);
    expect(reserveStockRequestSchema.safeParse({ ...request, lines: [] }).success).toBe(false);
    expect(
      reserveStockRequestSchema.safeParse({ ...request, lines: [{ ...request.lines[0], quantity: 0 }] })
        .success,
    ).toBe(false);
  });

  it('distingue respuesta reservada y sin stock', () => {
    const reserved = reserveStockResponseSchema.parse({
      status: 'reserved',
      expiresAt: '2026-12-10T15:15:00Z',
      reservations: [{ orderLineId: PRODUCT_ID, reservationId: EVENT_ID }],
    });
    expect(reserved.status).toBe('reserved');
    const insufficient = reserveStockResponseSchema.parse({
      status: 'insufficient_stock',
      lines: [{ variantId: VARIANT_ID, requested: 3, available: 1 }],
    });
    expect(insufficient.status).toBe('insufficient_stock');
  });
});
