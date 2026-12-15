import { parseResendEvent, signSvix, verifySvixSignature } from './resend-webhook';

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const NOW = new Date('2027-01-07T15:00:00Z');
const TS = Math.floor(NOW.getTime() / 1000);
const BODY = '{"type":"email.delivered"}';

describe('firma Svix del webhook de Resend', () => {
  const headers = (over: Partial<Record<'id' | 'timestamp' | 'signature', string | undefined>> = {}) => ({
    id: 'msg_1',
    timestamp: String(TS),
    signature: signSvix(SECRET, 'msg_1', TS, BODY),
    ...over,
  });

  it('acepta la firma correcta, también entre varias', () => {
    expect(verifySvixSignature(SECRET, headers(), Buffer.from(BODY), NOW)).toBe(true);
    const several = `v1,AAAA ${signSvix(SECRET, 'msg_1', TS, BODY)}`;
    expect(verifySvixSignature(SECRET, headers({ signature: several }), Buffer.from(BODY), NOW)).toBe(true);
  });

  it('rechaza cuerpo alterado, otro secreto, cabeceras faltantes o una marca de tiempo vieja', () => {
    expect(verifySvixSignature(SECRET, headers(), Buffer.from(`${BODY} `), NOW)).toBe(false);
    expect(verifySvixSignature('whsec_b3Rybw==', headers(), Buffer.from(BODY), NOW)).toBe(false);
    expect(verifySvixSignature(SECRET, headers({ id: undefined }), Buffer.from(BODY), NOW)).toBe(false);
    expect(verifySvixSignature(SECRET, headers({ timestamp: 'abc' }), Buffer.from(BODY), NOW)).toBe(false);
    expect(verifySvixSignature(SECRET, headers({ signature: 'v2,xyz' }), Buffer.from(BODY), NOW)).toBe(false);
    expect(verifySvixSignature(SECRET, headers({ signature: 'v1' }), Buffer.from(BODY), NOW)).toBe(false);
    const late = new Date(NOW.getTime() + 6 * 60_000);
    expect(verifySvixSignature(SECRET, headers(), Buffer.from(BODY), late)).toBe(false);
  });
});

describe('eventos de Resend', () => {
  const base = {
    created_at: '2027-01-07T15:01:00.000Z',
    data: { email_id: 'em_1', to: ['ana@correo.pe', 3] },
  };

  it('rebote duro con su detalle', () => {
    expect(
      parseResendEvent({
        ...base,
        type: 'email.bounced',
        data: { ...base.data, bounce: { type: 'Permanent', subType: 'General', message: 'No existe' } },
      }),
    ).toEqual({
      messageId: 'em_1',
      recipients: ['ana@correo.pe'],
      event: {
        type: 'bounced',
        permanent: true,
        occurredAt: new Date('2027-01-07T15:01:00.000Z'),
        detail: 'Permanent · General · No existe',
      },
    });
    expect(
      parseResendEvent({ ...base, type: 'email.bounced', data: { email_id: 'x' } })?.event,
    ).toMatchObject({
      permanent: false,
      detail: null,
    });
  });

  it('entregado, fallido con motivo y fecha inválida', () => {
    expect(parseResendEvent({ ...base, type: 'email.delivered' })?.event.type).toBe('delivered');
    const failed = parseResendEvent({
      type: 'email.failed',
      created_at: 'no es fecha',
      data: { email_id: 'em_2', failed: { reason: 'Dominio no verificado' } },
    });
    expect(failed).toMatchObject({
      recipients: [],
      event: { type: 'failed', detail: 'Dominio no verificado' },
    });
    expect(Number.isNaN(failed!.event.occurredAt.getTime())).toBe(false);
  });

  it('ignora lo que no interesa o no se entiende', () => {
    for (const payload of [
      null,
      'texto',
      { type: 'email.sent', data: { email_id: 'x' } },
      { type: 'email.delivered' },
      { type: 'email.delivered', data: { email_id: '' } },
      { type: 7, data: {} },
    ]) {
      expect(parseResendEvent(payload)).toBeNull();
    }
  });
});
