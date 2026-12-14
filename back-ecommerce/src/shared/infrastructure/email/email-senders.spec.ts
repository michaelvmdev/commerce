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
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    await new MailpitEmailSender('http://localhost:8025', 'Tienda <no-reply@tienda.pe>').send(message);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://localhost:8025/api/v1/send');
    expect(JSON.parse(String(init?.body))).toEqual({
      From: { Email: 'no-reply@tienda.pe', Name: 'Tienda' },
      To: [{ Email: 'ana@correo.pe' }],
      Subject: 'Hola',
      Text: 'texto',
      HTML: '<p>html</p>',
    });
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(new MailpitEmailSender('http://localhost:8025', 'x@y.pe').send(message)).rejects.toThrow(
      /500/,
    );
  });

  it('Resend autentica con la API key', async () => {
    fetchMock.mockResolvedValue(new Response('{"id":"1"}', { status: 200 }));
    await new ResendEmailSender('re_123', 'Tienda <hola@tienda.pe>').send(message);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer re_123');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      from: 'Tienda <hola@tienda.pe>',
      to: ['ana@correo.pe'],
    });
    fetchMock.mockResolvedValue(new Response('', { status: 422 }));
    await expect(new ResendEmailSender('re_123', 'x@y.pe').send(message)).rejects.toThrow(/422/);
  });

  it('log no envía nada', async () => {
    await new LogEmailSender().send(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('interpreta remitentes con y sin nombre', () => {
    expect(parseAddress('"Mi Tienda" <a@b.pe>')).toEqual({ name: 'Mi Tienda', email: 'a@b.pe' });
    expect(parseAddress(' a@b.pe ')).toEqual({ name: '', email: 'a@b.pe' });
  });
});
