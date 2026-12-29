import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/problem';
import { order } from '@/test/cart-fixtures';
import { cookieJar, RedirectError } from '@/test/next-mocks';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new RedirectError('404');
  },
}));
vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn(), shopFetch: vi.fn(), publicGet: vi.fn() }));

const { publicGet, shopCall, shopFetch } = await import('@/lib/server/shop');
const support = await import('./support');
const supportActions = await import('./actions');
const { ticketRequest, ticketSchema } = await import('./schema');
const complaints = await import('@/features/complaints/actions');
const { complaintRequest, complaintSchema, EMPTY_COMPLAINT } = await import('@/features/complaints/schema');
const feedback = await import('@/features/feedback/feedback');
const { answerSurvey } = await import('@/features/feedback/actions');
const { unsubscribeInfo } = await import('@/features/marketing/unsubscribe');
const { unsubscribe } = await import('@/features/marketing/actions');
const content = await import('@/features/content/content');

const ID = '01a2c067-e222-74d5-8d5a-ef9fe4f45a75';
const KEY = '01a2c04f-160c-716b-a628-4404f824ed00';
const GUEST = '12.0123456789abcdef0123456789abcdef';
const SURVEY = 'abcdefghijklmnopqrstuvwxyz';
const TICKET = {
  guest: false,
  name: '',
  email: '',
  category: 'other' as const,
  subject: 'Hola',
  body: 'Una duda',
};
const COMPLAINT = {
  ...EMPTY_COMPLAINT,
  name: 'Rosa Quispe',
  documentNumber: '12345678',
  address: 'Av. Larco 456',
  email: 'Rosa@Example.com',
  goodDescription: 'Polo',
  detail: 'Llegó roto',
  consumerRequest: 'Cambio',
  confirm: true,
};
const notFound = expect.objectContaining({ location: '404' });

beforeEach(() => {
  jar.values.clear();
  vi.mocked(shopCall).mockReset();
  vi.mocked(shopFetch).mockReset();
  vi.mocked(publicGet).mockReset();
});

describe('atención al cliente', () => {
  it('valida el formulario: invitado con nombre y correo', () => {
    expect(ticketSchema.safeParse(TICKET).success).toBe(true);
    expect(ticketSchema.safeParse({ ...TICKET, guest: true }).success).toBe(false);
    expect(ticketSchema.safeParse({ ...TICKET, guest: true, name: 'Ana', email: 'no' }).success).toBe(false);
    expect(ticketSchema.safeParse({ ...TICKET, subject: 'ab' }).success).toBe(false);
    expect(
      ticketRequest(ticketSchema.parse({ ...TICKET, guest: true, name: 'Ana', email: 'ANA@x.pe' }), ID),
    ).toEqual({
      subject: 'Hola',
      category: 'other',
      body: 'Una duda',
      orderId: ID,
      name: 'Ana',
      email: 'ana@x.pe',
    });
  });

  it('abre la consulta con o sin sesión', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { id: ID, code: 'TCK-1', accessToken: null } });
    expect(await supportActions.openTicket(TICKET, null, KEY)).toMatchObject({ ok: true, data: { id: ID } });
    expect(shopCall).toHaveBeenLastCalledWith('/store/support/tickets', {
      method: 'POST',
      auth: 'optional',
      cartToken: null,
      idempotencyKey: KEY,
      body: { subject: 'Hola', category: 'other', body: 'Una duda' },
    });
    await supportActions.openTicket({ ...TICKET, guest: true, name: 'Ana', email: 'a@x.pe' }, ID, KEY);
    expect(shopCall).toHaveBeenLastCalledWith(
      '/store/support/tickets',
      expect.objectContaining({ auth: 'none' }),
    );
    for (const result of [
      await supportActions.openTicket({ ...TICKET, body: '' }, null, KEY),
      await supportActions.openTicket(TICKET, null, 'x'),
      await supportActions.openTicket(TICKET, 'x', KEY),
    ]) {
      expect(result.ok).toBe(false);
    }
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 429 } });
    expect(await supportActions.openTicket(TICKET, null, KEY)).toMatchObject({ ok: false });
  });

  it('responde como cliente o como invitado', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: undefined });
    expect(await supportActions.replyToTicket(ID, ' Gracias ')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/support/tickets/${ID}/messages`, {
      method: 'POST',
      auth: 'required',
      body: { body: 'Gracias' },
    });
    expect(await supportActions.replyAsGuest(GUEST, 'Gracias')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/store/support/tickets/access/${GUEST}/messages`, {
      method: 'POST',
      auth: 'none',
      cartToken: null,
      body: { body: 'Gracias' },
    });
    for (const result of [
      await supportActions.replyToTicket(ID, ' '),
      await supportActions.replyToTicket('x', 'hola'),
      await supportActions.replyAsGuest(GUEST, ''),
      await supportActions.replyAsGuest('x.y', 'hola'),
    ]) {
      expect(result.ok).toBe(false);
    }
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409, detail: 'Cerrada' } });
    expect(await supportActions.replyToTicket(ID, 'hola')).toMatchObject({ ok: false, message: 'Cerrada' });
    expect(await supportActions.replyAsGuest(GUEST, 'hola')).toMatchObject({ ok: false, message: 'Cerrada' });
  });

  it('lee las consultas y responde 404 si no existen', async () => {
    vi.mocked(shopFetch).mockResolvedValue({ items: [] });
    await support.myTickets(2);
    expect(shopFetch).toHaveBeenLastCalledWith('/customers/me/support/tickets?page=2&pageSize=20', {
      auth: 'required',
    });
    await support.myTicket(ID);
    await support.guestTicket(GUEST);
    expect(shopFetch).toHaveBeenLastCalledWith(`/store/support/tickets/access/${GUEST}`, {
      auth: 'none',
      cartToken: null,
    });
    await expect(support.myTicket('x')).rejects.toEqual(notFound);
    await expect(support.guestTicket('x')).rejects.toEqual(notFound);
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 404 }));
    await expect(support.myTicket(ID)).rejects.toEqual(notFound);
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 502 }));
    await expect(support.guestTicket(GUEST)).rejects.toBeInstanceOf(ApiError);
  });

  it('el pedido de `?pedido=` solo si se puede ver', async () => {
    expect(await support.orderForTicket(undefined)).toBeNull();
    expect(await support.orderForTicket(order().id)).toBeNull();
    jar.values.set('sf_access', 'jwt');
    vi.mocked(shopFetch).mockResolvedValue(order());
    expect(await support.orderForTicket(order().id)).toEqual({ id: order().id, number: order().number });
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 404 }));
    expect(await support.orderForTicket(order().id)).toBeNull();
    vi.mocked(shopFetch).mockRejectedValue(new TypeError('bug'));
    await expect(support.orderForTicket(order().id)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('Libro de Reclamaciones', () => {
  it('valida la hoja', () => {
    expect(complaintSchema.safeParse(COMPLAINT).success).toBe(true);
    for (const change of [
      { documentNumber: '123' },
      { phone: '123' },
      { isMinor: true },
      { amount: 'mucho' },
      { confirm: false },
      { email: 'no' },
    ]) {
      expect(complaintSchema.safeParse({ ...COMPLAINT, ...change }).success).toBe(false);
    }
  });

  it('arma la hoja sin los opcionales vacíos', () => {
    expect(complaintRequest(complaintSchema.parse(COMPLAINT))).toEqual({
      kind: 'claim',
      consumer: {
        name: 'Rosa Quispe',
        documentType: 'dni',
        documentNumber: '12345678',
        address: 'Av. Larco 456',
        phone: null,
        email: 'rosa@example.com',
        isMinor: false,
        guardianName: null,
      },
      good: { type: 'product', description: 'Polo', amountClaimedCents: null, orderNumber: null },
      detail: 'Llegó roto',
      consumerRequest: 'Cambio',
      responseChannel: 'email',
    });
    const full = complaintRequest(
      complaintSchema.parse({
        ...COMPLAINT,
        phone: '987654321',
        isMinor: true,
        guardianName: 'Luis Quispe',
        amount: '49,9',
        orderNumber: '10003',
      }),
    );
    expect(full.consumer).toMatchObject({ phone: '987654321', guardianName: 'Luis Quispe' });
    expect(full.good).toMatchObject({ amountClaimedCents: 4990, orderNumber: '10003' });
  });

  it('registra y consulta sin sesión', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { code: '2026-000003' } });
    expect(await complaints.fileComplaint(COMPLAINT, KEY)).toMatchObject({
      ok: true,
      data: { code: '2026-000003' },
    });
    expect(shopCall).toHaveBeenLastCalledWith(
      '/store/complaints',
      expect.objectContaining({ method: 'POST', auth: 'none', cartToken: null, idempotencyKey: KEY }),
    );
    expect(
      await complaints.lookupComplaint({ code: '2026-000003', email: 'Rosa@Example.com' }),
    ).toMatchObject({ ok: true });
    expect(shopCall).toHaveBeenLastCalledWith('/store/complaints/lookup', {
      method: 'POST',
      auth: 'none',
      cartToken: null,
      body: { code: '2026-000003', email: 'rosa@example.com' },
    });
    for (const result of [
      await complaints.fileComplaint({ ...COMPLAINT, confirm: false }, KEY),
      await complaints.fileComplaint(COMPLAINT, 'x'),
      await complaints.lookupComplaint({ code: '123', email: 'rosa@example.com' }),
    ]) {
      expect(result.ok).toBe(false);
    }
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 404, detail: 'No encontramos esa hoja' },
    });
    expect(await complaints.lookupComplaint({ code: '2026-000003', email: 'r@x.pe' })).toEqual({
      ok: false,
      message: 'No encontramos esa hoja',
    });
    expect(await complaints.fileComplaint(COMPLAINT, KEY)).toMatchObject({ ok: false });
  });
});

describe('encuestas y baja', () => {
  it('lee la encuesta y el puntaje del correo', async () => {
    expect(await feedback.surveyByToken(undefined)).toBeNull();
    expect(await feedback.surveyByToken('corto')).toBeNull();
    vi.mocked(shopFetch).mockResolvedValue({ status: 'open' });
    expect(await feedback.surveyByToken(SURVEY)).toEqual({ status: 'open' });
    expect(shopFetch).toHaveBeenLastCalledWith(`/store/surveys/${SURVEY}`, { auth: 'none', cartToken: null });
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 404 }));
    expect(await feedback.surveyByToken(SURVEY)).toBeNull();
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 502 }));
    await expect(feedback.surveyByToken(SURVEY)).rejects.toBeInstanceOf(ApiError);
    const nps = { min: 0, max: 10 };
    expect(feedback.presetScore('9', nps)).toBe(9);
    expect(feedback.presetScore('0', nps)).toBe(0);
    expect(feedback.presetScore('11', nps)).toBeNull();
    expect(feedback.presetScore('0', { min: 1, max: 5 })).toBeNull();
    expect(feedback.presetScore('x', nps)).toBeNull();
    expect(feedback.presetScore(undefined, nps)).toBeNull();
    expect(feedback.scaleLabels('nps').min).toBe('Nada probable');
    expect(feedback.scaleLabels('ces').max).toBe('Muy fácil');
    expect(feedback.scaleLabels('csat').min).toBe('Nada satisfecho');
  });

  it('responde la encuesta una vez', async () => {
    vi.mocked(shopCall).mockResolvedValue({
      ok: true,
      value: { npsCategory: 'promoter', nextStep: 'review' },
    });
    expect(await answerSurvey(SURVEY, 10, ' ')).toMatchObject({ ok: true, data: { nextStep: 'review' } });
    expect(shopCall).toHaveBeenLastCalledWith(`/store/surveys/${SURVEY}/response`, {
      method: 'POST',
      auth: 'none',
      cartToken: null,
      body: { score: 10 },
    });
    await answerSurvey(SURVEY, 3, 'Demoró');
    expect(shopCall).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ body: { score: 3, comment: 'Demoró' } }),
    );
    expect(await answerSurvey('x', 3, '')).toMatchObject({ ok: false });
    expect(await answerSurvey(SURVEY, 3.5, '')).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 409, detail: 'Ya respondiste esta encuesta. ¡Gracias!' },
    });
    expect(await answerSurvey(SURVEY, 3, '')).toMatchObject({
      ok: false,
      message: 'Ya respondiste esta encuesta. ¡Gracias!',
    });
  });

  it('baja con el token del enlace', async () => {
    expect(await unsubscribeInfo(undefined)).toBeNull();
    expect(await unsubscribeInfo('x'.repeat(201))).toBeNull();
    vi.mocked(shopFetch).mockResolvedValue({ email: 'r***@x.pe', subscribed: true });
    expect(await unsubscribeInfo('a b')).toEqual({ email: 'r***@x.pe', subscribed: true });
    expect(shopFetch).toHaveBeenLastCalledWith('/store/unsubscribe?token=a%20b', {
      auth: 'none',
      cartToken: null,
    });
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 422 }));
    expect(await unsubscribeInfo('t')).toBeNull();
    vi.mocked(shopFetch).mockRejectedValue(new ApiError({ status: 503 }));
    await expect(unsubscribeInfo('t')).rejects.toBeInstanceOf(ApiError);
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { email: 'r***@x.pe', subscribed: false } });
    expect(await unsubscribe('t')).toMatchObject({ ok: true, data: { subscribed: false } });
    expect(shopCall).toHaveBeenLastCalledWith('/store/unsubscribe?token=t', {
      method: 'POST',
      auth: 'none',
      cartToken: null,
    });
    expect(await unsubscribe('')).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 422 } });
    expect(await unsubscribe('t')).toMatchObject({ ok: false });
  });
});

describe('textos legales y páginas', () => {
  it('pide el texto vigente o una versión y responde 404 si no está', async () => {
    vi.mocked(publicGet).mockResolvedValue({ code: 'terms' });
    await content.legalText('terms');
    expect(publicGet).toHaveBeenLastCalledWith('/store/legal/terms', { tags: ['content', 'legal:terms'] });
    await content.legalText('terms', 2);
    expect(publicGet).toHaveBeenLastCalledWith('/store/legal/terms/versions/2', expect.anything());
    await content.storePage('faq');
    expect(publicGet).toHaveBeenLastCalledWith('/store/pages/faq', { tags: ['content', 'page:faq'] });
    await expect(content.legalText('../x')).rejects.toEqual(notFound);
    await expect(content.legalText('terms', 0)).rejects.toEqual(notFound);
    await expect(content.storePage('A B')).rejects.toEqual(notFound);
    vi.mocked(publicGet).mockRejectedValue(new ApiError({ status: 404 }));
    await expect(content.legalText('terms')).rejects.toEqual(notFound);
    vi.mocked(publicGet).mockRejectedValue(new ApiError({ status: 502 }));
    await expect(content.storePage('faq')).rejects.toBeInstanceOf(ApiError);
  });

  it('JSON-LD de preguntas frecuentes', () => {
    expect(content.faqJsonLd([{ type: 'text', markdown: 'Hola' }])).toBeNull();
    expect(
      content.faqJsonLd([{ type: 'faq', items: [{ question: '¿Envío?', answer: 'Sí' }] }]),
    ).toMatchObject({
      '@type': 'FAQPage',
      mainEntity: [
        { '@type': 'Question', name: '¿Envío?', acceptedAnswer: { '@type': 'Answer', text: 'Sí' } },
      ],
    });
  });
});
