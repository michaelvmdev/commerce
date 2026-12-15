import {
  Complaint,
  complaintCode,
  complaintYear,
  type ComplaintSheet,
  deadlineOf,
  responseDueOn,
  validateSheet,
} from './complaint';

const HOLIDAYS = new Set(['2026-12-25', '2027-01-01']);

function sheetInput(overrides: Partial<ComplaintSheet> = {}): ComplaintSheet {
  return {
    kind: 'claim',
    consumer: {
      name: '  Ana   Pérez ',
      documentType: 'dni',
      documentNumber: ' 12345678 ',
      address: 'Av. Arequipa 123, Lima',
      phone: '987 654 321',
      email: ' Ana@Example.com ',
      isMinor: false,
      guardianName: 'ignorado',
    },
    good: { type: 'product', description: 'Polo básico', amountClaimedCents: 4_990, orderNumber: '#10023' },
    detail: ' Llegó roto ',
    consumerRequest: 'Cambio del producto',
    responseChannel: 'email',
    ...overrides,
  };
}

function valid(overrides: Partial<ComplaintSheet> = {}): ComplaintSheet {
  const result = validateSheet(sheetInput(overrides));
  if (!result.ok) throw result.error;
  return result.value;
}

function filed(at = new Date('2026-12-15T15:00:00Z')): Complaint {
  return Complaint.file({
    id: 'c-1',
    sequence: 123,
    sheet: valid(),
    orderId: null,
    filedAt: at,
    holidays: HOLIDAYS,
    ip: '203.0.113.5',
    userAgent: 'jest',
  });
}

const errorCode = (overrides: Partial<ComplaintSheet>) => {
  const result = validateSheet(sheetInput(overrides));
  return result.ok ? null : result.error.code;
};

const consumer = (patch: Partial<ComplaintSheet['consumer']>) => ({
  consumer: { ...sheetInput().consumer, ...patch },
});
const good = (patch: Partial<ComplaintSheet['good']>) => ({ good: { ...sheetInput().good, ...patch } });

describe('validateSheet', () => {
  it('normaliza la hoja: espacios, correo, celular, número de pedido y apoderado', () => {
    const sheet = valid();
    expect(sheet.consumer).toEqual({
      name: 'Ana Pérez',
      documentType: 'dni',
      documentNumber: '12345678',
      address: 'Av. Arequipa 123, Lima',
      phone: '+51987654321',
      email: 'ana@example.com',
      isMinor: false,
      guardianName: null,
    });
    expect(sheet.good.orderNumber).toBe('10023');
    expect(sheet.detail).toBe('Llegó roto');
  });

  it('no exige teléfono, monto ni número de pedido', () => {
    const sheet = valid({
      ...consumer({ phone: '  ' }),
      ...good({ amountClaimedCents: null, orderNumber: ' ' }),
    });
    expect(sheet.consumer.phone).toBeNull();
    expect(sheet.good).toMatchObject({ amountClaimedCents: null, orderNumber: null });
    expect(valid(consumer({ phone: null })).consumer.phone).toBeNull();
    expect(valid(good({ orderNumber: null })).good.orderNumber).toBeNull();
  });

  it('acepta teléfonos fijos e internacionales tal como se escribieron', () => {
    expect(valid(consumer({ phone: '(01) 234-5678' })).consumer.phone).toBe('012345678');
    expect(valid(consumer({ phone: '+34 600 123 456' })).consumer.phone).toBe('+34600123456');
  });

  it('un menor de edad presenta la hoja con su apoderado', () => {
    expect(errorCode(consumer({ isMinor: true, guardianName: null }))).toBe(
      'complaints.invalid_guardian_name',
    );
    expect(valid(consumer({ isMinor: true, guardianName: ' Luis  Pérez ' })).consumer.guardianName).toBe(
      'Luis Pérez',
    );
  });

  it('valida el documento con las reglas de Perú', () => {
    expect(errorCode(consumer({ documentNumber: '1234' }))).toMatch(/^dni\./);
    expect(errorCode(consumer({ documentType: 'ruc', documentNumber: '20131312955' }))).toBeNull();
    expect(valid(consumer({ documentType: 'ce', documentNumber: 'ab1234567' })).consumer.documentNumber).toBe(
      'AB1234567',
    );
    expect(errorCode(consumer({ documentType: 'otro' as never }))).toBe('complaints.invalid_document_type');
  });

  it.each([
    [{ kind: 'otro' as never }, 'complaints.invalid_kind'],
    [consumer({ name: ' ' }), 'complaints.invalid_name'],
    [consumer({ name: 'x'.repeat(201) }), 'complaints.invalid_name'],
    [consumer({ address: '' }), 'complaints.invalid_address'],
    [consumer({ phone: '12' }), 'complaints.invalid_phone'],
    [consumer({ email: 'ana@' }), 'complaints.invalid_email'],
    [consumer({ email: `${'a'.repeat(250)}@x.pe` }), 'complaints.invalid_email'],
    [good({ type: 'otro' as never }), 'complaints.invalid_good_type'],
    [good({ description: '' }), 'complaints.invalid_good_description'],
    [good({ amountClaimedCents: -1 }), 'complaints.invalid_amount'],
    [good({ amountClaimedCents: 1.5 }), 'complaints.invalid_amount'],
    [good({ orderNumber: 'pedido 1' }), 'complaints.invalid_order_number'],
    [{ detail: '   ' }, 'complaints.invalid_detail'],
    [{ detail: 'x'.repeat(5_001) }, 'complaints.invalid_detail'],
    [{ consumerRequest: '' }, 'complaints.invalid_consumer_request'],
    [{ responseChannel: 'whatsapp' as never }, 'complaints.invalid_response_channel'],
  ])('rechaza datos inválidos (%#)', (overrides, code) => {
    expect(errorCode(overrides)).toBe(code);
  });

  it('acepta un monto de cero y la respuesta en el domicilio', () => {
    const sheet = valid({
      ...good({ amountClaimedCents: 0 }),
      responseChannel: 'address',
      kind: 'grievance',
    });
    expect(sheet).toMatchObject({
      kind: 'grievance',
      responseChannel: 'address',
      good: { amountClaimedCents: 0 },
    });
  });
});

describe('correlativo y plazo', () => {
  it('arma el código con el año y seis dígitos', () => {
    expect(complaintCode(2026, 123)).toBe('2026-000123');
    expect(complaintCode(2027, 1_234_567)).toBe('2027-1234567');
  });

  it('el año es el de Lima: la noche del 31 de diciembre sigue siendo el año anterior', () => {
    expect(complaintYear(new Date('2027-01-01T04:59:59Z'))).toBe(2026);
    expect(complaintYear(new Date('2027-01-01T05:00:00Z'))).toBe(2027);
  });

  it('vence a los 15 días hábiles, sin fines de semana ni feriados', () => {
    expect(responseDueOn(new Date('2026-12-15T15:00:00Z'), HOLIDAYS)).toBe('2027-01-07');
    expect(responseDueOn(new Date('2026-12-15T15:00:00Z'), new Set())).toBe('2027-01-05');
    // 22:00 del lunes en Lima: cuenta desde el martes.
    expect(responseDueOn(new Date('2026-12-15T03:00:00Z'), new Set())).toBe('2027-01-04');
  });

  it('semáforo: a tiempo, por vencer, vencido y respondido a tiempo o tarde', () => {
    const due = '2027-01-07';
    expect(deadlineOf(due, null, new Date('2026-12-20T15:00:00Z'))).toEqual({
      state: 'on_time',
      daysLeft: 18,
    });
    expect(deadlineOf(due, null, new Date('2027-01-04T15:00:00Z'))).toEqual({
      state: 'due_soon',
      daysLeft: 3,
    });
    expect(deadlineOf(due, null, new Date('2027-01-07T23:00:00Z'))).toEqual({
      state: 'due_soon',
      daysLeft: 0,
    });
    expect(deadlineOf(due, null, new Date('2027-01-08T15:00:00Z'))).toEqual({
      state: 'overdue',
      daysLeft: -1,
    });
    expect(deadlineOf(due, new Date('2027-01-08T04:00:00Z'), new Date('2027-02-01T00:00:00Z'))).toEqual({
      state: 'answered_on_time',
      daysLeft: null,
    });
    expect(deadlineOf(due, new Date('2027-01-08T15:00:00Z'), new Date())).toEqual({
      state: 'answered_late',
      daysLeft: null,
    });
  });
});

describe('Complaint', () => {
  it('nace registrada con su correlativo, plazo y datos del cliente', () => {
    const complaint = filed();
    expect(complaint.snapshot).toMatchObject({
      id: 'c-1',
      year: 2026,
      sequence: 123,
      code: '2026-000123',
      status: 'filed',
      dueOn: '2027-01-07',
      acknowledgmentSentAt: null,
      response: null,
      version: 0,
      ip: '203.0.113.5',
    });
    expect(complaint.code).toBe('2026-000123');
    expect(complaint.version).toBe(0);
    expect(complaint.respondsByEmail).toBe(true);
    expect(complaint.deadline(new Date('2027-01-06T15:00:00Z'))).toEqual({ state: 'due_soon', daysLeft: 1 });
  });

  it('solo el correo de la hoja puede consultarla', () => {
    const complaint = filed();
    expect(complaint.belongsTo(' ANA@example.com')).toBe(true);
    expect(complaint.belongsTo('otro@example.com')).toBe(false);
  });

  it('registra el envío de la constancia', () => {
    const complaint = filed();
    complaint.markAcknowledged(new Date('2026-12-15T15:00:01Z'));
    expect(complaint.snapshot.acknowledgmentSentAt).toEqual(new Date('2026-12-15T15:00:01Z'));
  });

  it('recorre registrada → en revisión → respondida → cerrada', () => {
    const complaint = filed();
    expect(complaint.startReview()).toEqual({ ok: true, value: undefined });
    expect(complaint.status).toBe('in_review');
    expect(
      complaint.respond('  Le cambiamos el producto  ', 'staff-1', new Date('2026-12-20T15:00:00Z')).ok,
    ).toBe(true);
    expect(complaint.snapshot).toMatchObject({
      status: 'answered',
      response: 'Le cambiamos el producto',
      respondedByStaffId: 'staff-1',
      respondedAt: new Date('2026-12-20T15:00:00Z'),
    });
    complaint.markResponseSent(new Date('2026-12-20T15:00:02Z'));
    expect(complaint.snapshot.responseSentAt).toEqual(new Date('2026-12-20T15:00:02Z'));
    expect(complaint.deadline(new Date('2027-03-01T00:00:00Z')).state).toBe('answered_on_time');
    expect(complaint.close(new Date('2026-12-21T15:00:00Z')).ok).toBe(true);
    expect(complaint.snapshot).toMatchObject({
      status: 'closed',
      closedAt: new Date('2026-12-21T15:00:00Z'),
    });
  });

  it('se puede responder sin pasar por revisión, también fuera de plazo', () => {
    const complaint = filed();
    expect(complaint.respond('Respuesta', 'staff-1', new Date('2027-02-01T15:00:00Z')).ok).toBe(true);
    expect(complaint.deadline(new Date('2027-02-02T00:00:00Z')).state).toBe('answered_late');
  });

  it('protege las transiciones', () => {
    const complaint = filed();
    expect(complaint.close(new Date())).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_answered' },
    });
    expect(complaint.respond('   ', 'staff-1', new Date())).toMatchObject({
      ok: false,
      error: { code: 'complaints.invalid_response' },
    });
    expect(complaint.respond('x'.repeat(10_001), 'staff-1', new Date()).ok).toBe(false);
    complaint.respond('Respuesta', 'staff-1', new Date());
    expect(complaint.startReview()).toMatchObject({ ok: false, error: { code: 'complaints.not_filed' } });
    expect(complaint.respond('Otra', 'staff-2', new Date())).toMatchObject({
      ok: false,
      error: { code: 'complaints.already_answered', kind: 'conflict' },
    });
  });

  it('restaura una hoja guardada y respeta el medio de respuesta', () => {
    const restored = Complaint.restore({
      ...filed().snapshot,
      sheet: valid({ responseChannel: 'address' }),
      version: 4,
    });
    expect(restored.version).toBe(4);
    expect(restored.respondsByEmail).toBe(false);
  });
});
