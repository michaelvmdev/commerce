import { ComplaintCase, deadlineOf, type FiledSheet, shiftDate } from './complaint-case';

const NOW = new Date('2026-12-16T15:00:00.000Z');
const ANA = { userId: 'u-ana', name: 'Ana Ramos' };
const LUIS = { userId: 'u-luis', name: 'Luis Soto' };

const sheet: FiledSheet = {
  complaintId: '0193a1b2-c3d4-7e5f-8a6b-000000c00001',
  code: '2026-000001',
  kind: 'claim',
  consumer: {
    name: 'Rosa Díaz',
    email: 'rosa@example.com',
    documentType: 'dni',
    documentNumber: '45678912',
    phone: null,
    isMinor: false,
  },
  good: {
    type: 'product',
    description: 'Polo',
    amountClaimedCents: 4_990,
    orderNumber: '10023',
    orderId: null,
  },
  detail: 'Llegó roto',
  consumerRequest: 'Cambio',
  responseChannel: 'email',
  filedAt: NOW,
  dueOn: '2027-01-08',
};

const open = () => ComplaintCase.open({ id: 'case-1', sheet, now: NOW });
let n = 0;
const at = () => ({ actionId: `a-${++n}`, now: NOW });

describe('complaints: plazo', () => {
  it('semáforo por días calendario hasta la fecha límite y respondida a tiempo o tarde', () => {
    expect(deadlineOf('2026-12-24', null, NOW)).toEqual({ state: 'on_time', daysLeft: 8 });
    expect(deadlineOf('2026-12-19', null, NOW)).toEqual({ state: 'due_soon', daysLeft: 3 });
    expect(deadlineOf('2026-12-16', null, NOW)).toEqual({ state: 'due_soon', daysLeft: 0 });
    expect(deadlineOf('2026-12-15', null, NOW)).toEqual({ state: 'overdue', daysLeft: -1 });
    expect(deadlineOf('2026-12-16', NOW, NOW)).toEqual({ state: 'answered_on_time', daysLeft: null });
    expect(deadlineOf('2026-12-15', NOW, NOW)).toEqual({ state: 'answered_late', daysLeft: null });
    // 23:30 del 16 en Lima ya es 17 en UTC: cuenta la fecha de Lima.
    expect(deadlineOf('2026-12-16', new Date('2026-12-17T04:30:00.000Z'), NOW).state).toBe(
      'answered_on_time',
    );
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('complaints: gestión interna', () => {
  it('nace abierta, sin responsable ni acciones, en la versión 0', () => {
    const c = open();
    expect(c.snapshot()).toMatchObject({
      status: 'open',
      sourceVersion: 0,
      assignee: null,
      actions: [],
      version: 0,
    });
    expect(c.deadline(NOW)).toEqual({ state: 'on_time', daysLeft: 23 });
  });

  it('proyecta el estado de la tienda por versión y anota los cambios sin autor', () => {
    const c = open();
    expect(
      c.syncFromStore(
        { status: 'in_review', response: null, respondedAt: null, closedAt: null, version: 2 },
        at(),
      ),
    ).toBe('applied');
    expect(
      c.syncFromStore(
        { status: 'in_review', response: null, respondedAt: null, closedAt: null, version: 2 },
        at(),
      ),
    ).toBe('duplicate');
    const answered = {
      status: 'answered' as const,
      response: 'Le enviamos otro',
      respondedAt: NOW,
      closedAt: null,
      version: 4,
    };
    expect(c.syncFromStore(answered, at())).toBe('applied');
    // Llega tarde la de la versión 3: se descarta.
    expect(c.syncFromStore({ ...answered, status: 'in_review', response: null, version: 3 }, at())).toBe(
      'stale',
    );
    // Misma etapa en otra versión (p. ej. se envió el correo): sin acción nueva.
    expect(c.syncFromStore({ ...answered, version: 5 }, at())).toBe('applied');
    expect(c.snapshot()).toMatchObject({
      status: 'answered',
      sourceVersion: 5,
      response: 'Le enviamos otro',
    });
    expect(c.snapshot().actions.map((a) => [a.kind, a.note, a.by])).toEqual([
      ['status', 'En revisión en la tienda', null],
      ['status', 'Respondida en la tienda', null],
    ]);
    expect(c.pullNewActions()).toHaveLength(2);
    expect(c.pullNewActions()).toHaveLength(0);
    expect(c.deadline(NOW).state).toBe('answered_on_time');
  });

  it('asigna, reasigna y quita el responsable; repetir no cambia nada; cerrada no se reasigna', () => {
    const c = open();
    expect(c.assign(ANA, { ...at(), by: LUIS })).toEqual({ ok: true, value: true });
    expect(c.assign(ANA, { ...at(), by: LUIS })).toEqual({ ok: true, value: false });
    expect(c.assign(LUIS, { ...at(), by: LUIS })).toEqual({ ok: true, value: true });
    expect(c.assign(null, { ...at(), by: LUIS })).toEqual({ ok: true, value: true });
    expect(c.snapshot()).toMatchObject({ assignee: null, assignedAt: null });
    expect(c.snapshot().actions.map((a) => a.note)).toEqual([
      'Asignada a Ana Ramos',
      'Asignada a Luis Soto',
      'Sin responsable',
    ]);
    c.syncFromStore(
      { status: 'closed', response: 'Listo', respondedAt: NOW, closedAt: NOW, version: 6 },
      at(),
    );
    expect(c.assign(ANA, { ...at(), by: LUIS })).toMatchObject({
      ok: false,
      error: { code: 'complaints.case_closed', kind: 'conflict' },
    });
  });

  it('registra notas, contactos y remedios con autor; valida el texto y el tipo', () => {
    const c = open();
    expect(
      c.addAction({ id: 'x1', kind: 'contact', note: '  Llamé a la clienta  ', by: ANA, now: NOW }),
    ).toEqual({
      ok: true,
      value: { id: 'x1', kind: 'contact', note: 'Llamé a la clienta', by: ANA, at: NOW },
    });
    expect(c.addAction({ id: 'x2', kind: 'note', note: 'ok', by: ANA, now: NOW })).toMatchObject({
      ok: false,
      error: { code: 'complaints.invalid_action', details: { field: 'note' } },
    });
    expect(
      c.addAction({ id: 'x3', kind: 'status' as 'note', note: 'Inventado', by: ANA, now: NOW }),
    ).toMatchObject({ ok: false, error: { details: { field: 'kind' } } });
    expect(c.addAction({ id: 'x4', kind: 'note', note: 'x'.repeat(2_001), by: ANA, now: NOW }).ok).toBe(
      false,
    );
    expect(c.snapshot().actions).toHaveLength(1);
  });
});
