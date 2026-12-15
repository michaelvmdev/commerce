import { type ChargeRequest } from '../../application/ports';
import { chargeDetailsOf, CulqiPaymentGateway, DisabledPaymentGateway } from './culqi-payment-gateway';

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown> | null;
}

function fakeFetch(replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = ((url: URL, init: RequestInit) => {
    calls.push({
      url: url.toString(),
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    });
    const reply = replies.shift() ?? new Error('sin respuesta');
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const CHARGE = {
  object: 'charge',
  id: 'chr_test_HuVDSH10IoLKtYMa',
  amount: 10000,
  amount_refunded: 0,
  installments: 0,
  currency_code: 'PEN',
  source: {
    object: 'token',
    card_number: '41111111****1111',
    last_four: '1111',
    iin: { bin: '41111111', card_brand: 'Visa' },
  },
  outcome: { type: 'venta_exitosa', code: 'AUT0000', merchant_message: 'Autorizada' },
  total_fee: 399,
  metadata: { order_id: 'order-1', payment_id: 'pay-1', attempt_id: 'att-1', number: 7 },
};

const request: ChargeRequest = {
  amountCents: 10_000,
  currency: 'PEN',
  email: 'ana@example.com',
  sourceId: 'tkn_test_abc',
  installments: null,
  description: 'Pedido #10001',
  metadata: { order_id: 'order-1', order_number: '10001', payment_id: 'pay-1', attempt_id: 'att-1' },
  antifraud: {
    firstName: 'Ana',
    lastName: 'Torres',
    address: 'Av. Larco 123',
    addressCity: 'MIRAFLORES',
    countryCode: 'PE',
    phoneNumber: '987654321',
    deviceFingerprintId: null,
  },
  authentication3DS: null,
};

const settings = {
  secretKey: 'sk_test_secret',
  publicKey: 'pk_test_public',
  apiUrl: 'https://api.culqi.test',
  timeoutMs: 5_000,
};

function gateway(replies: (Response | Error)[]) {
  const fetch = fakeFetch(replies);
  return { gateway: new CulqiPaymentGateway(settings, fetch.fn), calls: fetch.calls };
}

describe('CulqiPaymentGateway: cargos', () => {
  it('envía el cargo con la llave secreta y traduce la venta exitosa', async () => {
    const { gateway: culqi, calls } = gateway([json(201, CHARGE)]);
    expect(culqi.enabled).toBe(true);
    expect(culqi.publicKey).toBe('pk_test_public');
    expect(await culqi.charge(request)).toEqual({
      kind: 'succeeded',
      charge: {
        chargeId: 'chr_test_HuVDSH10IoLKtYMa',
        amountCents: 10_000,
        currency: 'PEN',
        cardBrand: 'Visa',
        cardLast4: '1111',
        cardBin: '41111111',
        installments: null,
        feeCents: 399,
        amountRefundedCents: 0,
      },
    });
    expect(calls[0]).toMatchObject({
      url: 'https://api.culqi.test/v2/charges',
      method: 'POST',
      headers: { Authorization: 'Bearer sk_test_secret', 'Content-Type': 'application/json' },
      body: {
        amount: 10_000,
        currency_code: 'PEN',
        email: 'ana@example.com',
        source_id: 'tkn_test_abc',
        capture: true,
        description: 'Pedido #10001',
        metadata: { order_id: 'order-1', payment_id: 'pay-1' },
        antifraud_details: {
          first_name: 'Ana',
          last_name: 'Torres',
          address_city: 'MIRAFLORES',
          country_code: 'PE',
          phone_number: '987654321',
        },
      },
    });
    expect(calls[0]!.body).not.toHaveProperty('installments');
    expect(calls[0]!.body).not.toHaveProperty('authentication_3DS');
  });

  it('envía cuotas, huella del dispositivo y parámetros 3DS cuando los hay', async () => {
    const { gateway: culqi, calls } = gateway([json(201, CHARGE)]);
    const tds = {
      eci: '05',
      xid: 'x',
      cavv: 'c',
      protocolVersion: '2.1.0',
      directoryServerTransactionId: 'd',
    };
    await culqi.charge({
      ...request,
      installments: 3,
      antifraud: { ...request.antifraud, deviceFingerprintId: 'dev-1' },
      authentication3DS: tds,
    });
    expect(calls[0]!.body).toMatchObject({
      installments: 3,
      antifraud_details: { device_finger_print_id: 'dev-1' },
      authentication_3DS: tds,
    });
  });

  it('200 con REVIEW pide 3DS', async () => {
    const { gateway: culqi } = gateway([json(200, { action_code: 'REVIEW', user_message: 'Autentícate' })]);
    expect(await culqi.charge(request)).toEqual({
      kind: 'requires_authentication',
      userMessage: 'Autentícate',
    });
  });

  it('un cargo creado pero no aprobado es un rechazo', async () => {
    const { gateway: culqi } = gateway([
      json(201, { ...CHARGE, outcome: { type: 'venta_rechazada', code: 'DNGA', user_message: 'No' } }),
      json(201, { id: 'chr_test_X' }),
    ]);
    expect(await culqi.charge(request)).toMatchObject({ kind: 'declined', code: 'DNGA', userMessage: 'No' });
    expect(await culqi.charge(request)).toMatchObject({
      kind: 'declined',
      code: 'not_approved',
      merchantMessage: 'Cargo no aprobado',
    });
  });

  it('402 (tarjeta) y 422/400/404 (datos, token usado) son rechazos con el mensaje para el cliente', async () => {
    const { gateway: culqi } = gateway([
      json(402, {
        object: 'error',
        type: 'card_error',
        charge_id: 'chr_test_D',
        code: 'card_declined',
        decline_code: 'insufficient_funds',
        merchant_message: 'Fondos insuficientes',
        user_message: 'Tu tarjeta no tiene fondos',
      }),
      json(422, {
        type: 'parameter_error',
        merchant_message: 'email inválido',
        user_message: 'Revisa tu correo',
      }),
      json(400, { type: 'invalid_request_error', merchant_message: 'Token ya usado' }),
      new Response('no es json', { status: 404 }),
    ]);
    expect(await culqi.charge(request)).toEqual({
      kind: 'declined',
      chargeId: 'chr_test_D',
      code: 'insufficient_funds',
      merchantMessage: 'Fondos insuficientes',
      userMessage: 'Tu tarjeta no tiene fondos',
    });
    expect(await culqi.charge(request)).toMatchObject({
      code: 'parameter_error',
      userMessage: 'Revisa tu correo',
    });
    expect(await culqi.charge(request)).toMatchObject({
      code: 'invalid_request_error',
      userMessage: 'No pudimos procesar el pago en este momento. Intenta de nuevo en unos minutos.',
    });
    expect(await culqi.charge(request)).toMatchObject({
      code: 'http_404',
      merchantMessage: 'Culqi respondió 404',
    });
  });

  it('401 (llave inválida) no cobró: rechazo genérico', async () => {
    const { gateway: culqi } = gateway([
      json(401, { type: 'authentication_error', merchant_message: 'Llave' }),
    ]);
    expect(await culqi.charge(request)).toMatchObject({ kind: 'declined', code: 'authentication_error' });
  });

  it('429, 5xx o la red caída: resultado desconocido', async () => {
    const { gateway: culqi } = gateway([
      json(503, {}),
      json(429, {}),
      new Error('timeout'),
      new Response('', { status: 500 }),
    ]);
    expect(await culqi.charge(request)).toEqual({ kind: 'unavailable', message: 'Culqi respondió 503' });
    expect(await culqi.charge(request)).toEqual({ kind: 'unavailable', message: 'Culqi respondió 429' });
    expect(await culqi.charge(request)).toEqual({ kind: 'unavailable', message: 'timeout' });
    expect(await culqi.charge(request)).toEqual({ kind: 'unavailable', message: 'Culqi respondió 500' });
  });
});

describe('CulqiPaymentGateway: consulta y devoluciones', () => {
  it('consulta el cargo con su metadata (solo textos y números)', async () => {
    const { gateway: culqi, calls } = gateway([
      json(200, CHARGE),
      json(200, {
        ...CHARGE,
        outcome: { type: 'venta_rechazada', decline_code: 'stolen_card', merchant_message: 'Robada' },
      }),
      json(200, { ...CHARGE, outcome: {}, metadata: null }),
      json(404, {}),
    ]);
    expect(await culqi.getCharge('chr_test_1')).toMatchObject({
      kind: 'succeeded',
      metadata: { order_id: 'order-1', payment_id: 'pay-1', attempt_id: 'att-1', number: '7' },
    });
    expect(calls[0]).toMatchObject({ url: 'https://api.culqi.test/v2/charges/chr_test_1', method: 'GET' });
    expect(await culqi.getCharge('chr_test_2')).toEqual({
      kind: 'failed',
      chargeId: 'chr_test_2',
      code: 'stolen_card',
      message: 'Robada',
      metadata: { order_id: 'order-1', payment_id: 'pay-1', attempt_id: 'att-1', number: '7' },
    });
    expect(await culqi.getCharge('chr_test_3')).toMatchObject({
      kind: 'failed',
      code: 'not_approved',
      metadata: {},
    });
    expect(await culqi.getCharge('chr_test_4')).toEqual({ kind: 'not_found' });
  });

  it('una consulta sin respuesta útil falla (el webhook se reintenta)', async () => {
    const { gateway: culqi } = gateway([json(500, {}), new Error('ECONNRESET')]);
    await expect(culqi.getCharge('chr_test_1')).rejects.toThrow('Culqi respondió 500');
    await expect(culqi.getCharge('chr_test_1')).rejects.toThrow('Culqi no respondió: ECONNRESET');
  });

  it('devoluciones: completa o pendiente = hecha; rechazada o 4xx = fallida; 5xx o red = desconocida', async () => {
    const { gateway: culqi, calls } = gateway([
      json(201, { object: 'refund', id: 'ref_test_1', status: 'completa' }),
      json(201, { object: 'refund', id: 'ref_test_2', status: 'Pendiente' }),
      json(201, { object: 'refund', id: 'ref_test_3', status: 'Rechazado' }),
      json(400, { merchant_message: 'Monto mayor al cargo' }),
      json(404, {}),
      json(502, {}),
      new Error('timeout'),
    ]);
    const refund = () =>
      culqi.refund({ chargeId: 'chr_test_1', amountCents: 2_000, reason: 'solicitud_comprador' });
    expect(await refund()).toEqual({ kind: 'succeeded', refundId: 'ref_test_1' });
    expect(calls[0]).toMatchObject({
      url: 'https://api.culqi.test/v2/refunds',
      body: { amount: 2_000, charge_id: 'chr_test_1', reason: 'solicitud_comprador' },
    });
    expect(await refund()).toEqual({ kind: 'succeeded', refundId: 'ref_test_2' });
    expect(await refund()).toEqual({ kind: 'failed', message: 'Culqi rechazó la devolución' });
    expect(await refund()).toEqual({ kind: 'failed', message: 'Monto mayor al cargo' });
    expect(await refund()).toEqual({ kind: 'failed', message: 'Culqi respondió 404' });
    expect(await refund()).toEqual({ kind: 'unavailable', message: 'Culqi respondió 502' });
    expect(await refund()).toEqual({ kind: 'unavailable', message: 'timeout' });
  });
});

describe('chargeDetailsOf', () => {
  it('toma los últimos 4 del número enmascarado y descarta lo que no es válido', () => {
    expect(
      chargeDetailsOf({
        id: 'chr_test_1',
        amount: '5000',
        installments: '3',
        source: { card_number: '411111******2222', iin: { bin: '4111-11' } },
      }),
    ).toMatchObject({
      amountCents: 5_000,
      cardLast4: '2222',
      cardBin: '411111',
      installments: 3,
      cardBrand: null,
    });
    expect(chargeDetailsOf({ source: { last_four: 'abcd', iin: { bin: '--' } } })).toMatchObject({
      chargeId: '',
      amountCents: 0,
      currency: 'PEN',
      cardLast4: null,
      cardBin: null,
      feeCents: null,
    });
    expect(chargeDetailsOf({ source: null })).toMatchObject({ cardLast4: null, cardBin: null });
  });
});

describe('DisabledPaymentGateway', () => {
  it('no cobra ni devuelve sin llaves', async () => {
    const disabled = new DisabledPaymentGateway();
    expect(disabled).toMatchObject({ enabled: false, publicKey: null });
    expect(await disabled.charge()).toMatchObject({ kind: 'unavailable' });
    expect(await disabled.refund()).toMatchObject({ kind: 'unavailable' });
    await expect(disabled.getCharge()).rejects.toThrow('Pasarela no configurada');
  });
});
