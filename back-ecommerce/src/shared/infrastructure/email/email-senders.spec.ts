import { LogEmailSender, MailpitEmailSender, parseAddress, ResendEmailSender } from './email-senders';

const message = { to: 'ana@correo.pe', subject: 'Hola', text: 'texto', html: '<p>html</p>' };

describe('email senders', () => {
  const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();

  beforeEach(() => {
    fetchMock.mockReset();
    jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
  });

  afterEach(() => jest.restoreAllMocks());

  it('Mailpit usa su API de envío', async () => {
    fetchMock.mockResolvedValue(new Response('{"ID":"mp-1"}', { status: 200 }));
    const receipt = await new MailpitEmailSender('http://localhost:8025', 'Tienda <no-reply@tienda.pe>').send(
      message,
    );
    expect(receipt).toEqual({ messageId: 'mp-1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:8025/api/v1/send');
    expect(JSON.parse(String(init?.body))).toEqual({
      From: { Email: 'no-reply@tienda.pe', Name: 'Tienda' },
      To: [{ Email: 'ana@correo.pe' }],
      Subject: 'Hola',
      Text: 'texto',
      HTML: '<p>html</p>',
    });
    fetchMock.mockResolvedValue(new Response('no json', { status: 200 }));
    expect(await new MailpitEmailSender('http://localhost:8025', 'x@y.pe').send(message)).toEqual({
      messageId: null,
    });
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(new MailpitEmailSender('http://localhost:8025', 'x@y.pe').send(message)).rejects.toThrow(
      /500/,
    );
  });

  it('Resend autentica con la API key y envía la clave idempotente', async () => {
    fetchMock.mockResolvedValue(new Response('{"id":"1"}', { status: 200 }));
    const sender = new ResendEmailSender('re_123', 'Tienda <hola@tienda.pe>');
    expect(sender.provider).toBe('resend');
    expect(await sender.send({ ...message, idempotencyKey: 'log-1' })).toEqual({ messageId: '1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer re_123');
    expect((init?.headers as Record<string, string>)['idempotency-key']).toBe('log-1');
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await sender.send(message)).toEqual({ messageId: null });
    expect(
      (fetchMock.mock.calls[1]![1]?.headers as Record<string, string>)['idempotency-key'],
    ).toBeUndefined();
    expect(JSON.parse(String(init?.body))).toMatchObject({
      from: 'Tienda <hola@tienda.pe>',
      to: ['ana@correo.pe'],
    });
    fetchMock.mockResolvedValue(new Response('', { status: 422 }));
    await expect(new ResendEmailSender('re_123', 'x@y.pe').send(message)).rejects.toThrow(/422/);
  });

  it('log no envía nada', async () => {
    expect(await new LogEmailSender().send(message)).toEqual({ messageId: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('interpreta remitentes con y sin nombre', () => {
    expect(parseAddress('"Mi Tienda" <a@b.pe>')).toEqual({ name: 'Mi Tienda', email: 'a@b.pe' });
    expect(parseAddress(' a@b.pe ')).toEqual({ name: '', email: 'a@b.pe' });
  });
});
