import {
  anonymizedEmail,
  arcoDueOn,
  DataSubjectRequest,
  ensureCanAnonymize,
  isOverdue,
} from './data-subject-request';

// Miércoles 16/12/2026, 10:00 en Lima.
const RECEIVED = new Date('2026-12-16T15:00:00Z');
const HOLIDAYS = new Set(['2026-12-25']);

function receive(overrides: Partial<Parameters<typeof DataSubjectRequest.receive>[0]> = {}) {
  return DataSubjectRequest.receive({
    id: 'req-1',
    customerId: 'cus-1',
    email: '  Ana.Torres@Correo.PE ',
    type: 'cancellation',
    channel: 'staff',
    details: '  Llegó por correo  ',
    receivedAt: RECEIVED,
    holidays: HOLIDAYS,
    ...overrides,
  });
}

describe('DataSubjectRequest (derechos ARCO)', () => {
  it('cuenta el plazo legal en días hábiles desde el día siguiente, sin feriados', () => {
    // 10 hábiles: 17, 18, 21, 22, 23, 24, 28, 29, 30, 31 (25 es feriado).
    expect(arcoDueOn(RECEIVED, 'cancellation', HOLIDAYS)).toBe('2026-12-31');
    expect(arcoDueOn(RECEIVED, 'access', HOLIDAYS)).toBe('2027-01-14');
  });

  it('nace recibida con el correo normalizado, el detalle recortado y su plazo', () => {
    const request = receive();
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    expect(request.value.snapshot()).toMatchObject({
      email: 'ana.torres@correo.pe',
      details: 'Llegó por correo',
      status: 'received',
      dueOn: '2026-12-31',
      version: 0,
    });
    expect(receive({ details: '   ' })).toMatchObject({ ok: true, value: { props: { details: null } } });
  });

  it('rechaza un correo inválido o un detalle demasiado largo', () => {
    expect(receive({ email: 'ana@' })).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_email' },
    });
    expect(receive({ details: 'x'.repeat(2_001) })).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_request_details' },
    });
  });

  it('se atiende o se deniega una sola vez, con una respuesta de largo válido', () => {
    const request = receive();
    if (!request.ok) throw new Error('esperaba una solicitud');
    const r = request.value;
    expect(r.start('staff-1')).toEqual({ ok: true, value: undefined });
    expect(r.start('staff-1')).toMatchObject({ ok: false, error: { code: 'customers.request_not_open' } });
    expect(r.complete('ok', null, RECEIVED)).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_request_response' },
    });
    expect(r.complete('  Datos anonimizados  ', null, RECEIVED).ok).toBe(true);
    expect(r.snapshot()).toMatchObject({
      status: 'completed',
      response: 'Datos anonimizados',
      handledByStaffId: 'staff-1',
      completedAt: RECEIVED,
    });
    expect(r.reject('No procede', 'staff-2', RECEIVED)).toMatchObject({
      ok: false,
      error: { code: 'customers.request_not_open' },
    });
    r.persistedAs(3);
    expect(r.version).toBe(3);
  });

  it('una denegada guarda quién la denegó', () => {
    const request = receive({ type: 'access' });
    if (!request.ok) throw new Error('esperaba una solicitud');
    expect(request.value.reject('No se pudo verificar la identidad', 'staff-9', RECEIVED).ok).toBe(true);
    expect(request.value.snapshot()).toMatchObject({ status: 'rejected', handledByStaffId: 'staff-9' });
  });

  it('vencida = abierta con la fecha límite pasada', () => {
    expect(isOverdue({ status: 'received', dueOn: '2026-12-31' }, '2027-01-01')).toBe(true);
    expect(isOverdue({ status: 'in_progress', dueOn: '2026-12-31' }, '2026-12-31')).toBe(false);
    expect(isOverdue({ status: 'completed', dueOn: '2026-12-01' }, '2027-01-01')).toBe(false);
  });

  it('no se anonimiza con pedidos o devoluciones en curso', () => {
    expect(ensureCanAnonymize({ unpaidOrders: [], ordersInProgress: [], returnsInProgress: [] }).ok).toBe(
      true,
    );
    expect(
      ensureCanAnonymize({ unpaidOrders: [10_001], ordersInProgress: [10_002], returnsInProgress: ['7'] }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'customers.cancellation_blocked',
        details: { unpaidOrders: [10_001], ordersInProgress: [10_002], returnsInProgress: ['7'] },
      },
    });
    expect(anonymizedEmail('cus-1')).toBe('anonimizado+cus-1@anonimizado.invalid');
  });
});
