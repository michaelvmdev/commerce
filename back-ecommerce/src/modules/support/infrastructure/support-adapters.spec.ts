import { type AppConfig } from '../../../config/app-config';
import {
  decodeHtml,
  HmacSupportLinks,
  parseReceivedEmail,
  ResendInboundEmailReader,
} from './support-adapters';

const configWith = (tokenSecret: string | null) =>
  ({ customerAuth: { tokenSecret } }) as unknown as AppConfig;

describe('HmacSupportLinks', () => {
  const links = new HmacSupportLinks(configWith('x'.repeat(40)));

  it('firma y verifica el enlace del invitado y el token del Reply-To', () => {
    const access = links.accessToken(123)!;
    expect(access).toMatch(/^123\.[0-9a-f]{32}$/);
    expect(links.verifyAccess(access)).toBe(123);
    expect(links.verifyAccess(access.replace(/^123/, '124'))).toBeNull();
    expect(links.verifyAccess('123.' + '0'.repeat(32))).toBeNull();
    expect(links.verifyAccess('basura')).toBeNull();

    const reply = links.replyToken(42)!;
    expect(reply).toMatch(/^t42-[0-9a-f]{20}$/);
    // Hay servidores que cambian mayúsculas de la parte local.
    expect(links.verifyReply(reply.toUpperCase())).toBe(42);
    expect(links.verifyReply(`t0-${'0'.repeat(20)}`)).toBeNull();
    // El token del Reply-To no sirve como enlace de acceso ni al revés.
    expect(links.verifyAccess(`42.${reply.slice(4)}`)).toBeNull();
  });

  it('sin secreto no hay enlaces', () => {
    const none = new HmacSupportLinks(configWith(null));
    expect(none.enabled).toBe(false);
    expect(none.accessToken(1)).toBeNull();
    expect(none.replyToken(1)).toBeNull();
    expect(none.verifyAccess(`1.${'0'.repeat(32)}`)).toBeNull();
    expect(none.verifyReply(`t1-${'0'.repeat(20)}`)).toBeNull();
  });
});

describe('Correo recibido de Resend', () => {
  it('decodifica el HTML en data URI', () => {
    expect(decodeHtml('<p>Hola</p>')).toBe('<p>Hola</p>');
    expect(decodeHtml(`data:text/html;base64,${Buffer.from('<p>Olá</p>').toString('base64')}`)).toBe(
      '<p>Olá</p>',
    );
    expect(decodeHtml('data:text/html,%3Cb%3Ehola%3C%2Fb%3E')).toBe('<b>hola</b>');
    expect(decodeHtml('data:text/html,%E0%A4%A')).toBeNull();
    expect(decodeHtml(null)).toBeNull();
  });

  it('traduce la respuesta de la API: remitente con nombre, destinatarios y autenticación', () => {
    const email = parseReceivedEmail('em_1', {
      from: 'ana@correo.pe',
      headers: { from: 'Ana Pérez <ana@correo.pe>' },
      to: ['soporte+t1-abc@inbound.tienda.pe'],
      cc: ['otro@correo.pe'],
      received_for: ['soporte+t1-abc@inbound.tienda.pe'],
      subject: 'Re: hola',
      text: 'Gracias',
      html: null,
      authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      attachments: [{ filename: 'foto.jpg', size: 2048 }, { size: 'x' }, null],
      created_at: '2027-01-04T15:00:00Z',
    });
    expect(email).toEqual({
      providerEmailId: 'em_1',
      from: 'Ana Pérez <ana@correo.pe>',
      to: ['soporte+t1-abc@inbound.tienda.pe', 'otro@correo.pe'],
      subject: 'Re: hola',
      text: 'Gracias',
      html: null,
      authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      attachments: [
        { filename: 'foto.jpg', size: 2048 },
        { filename: 'adjunto', size: null },
      ],
      receivedAt: new Date('2027-01-04T15:00:00Z'),
    });
    const minimal = parseReceivedEmail('em_2', { from: 'x@y.pe', created_at: 'no es fecha' })!;
    expect(minimal).toMatchObject({ to: [], subject: null, authentication: null, attachments: [] });
    expect(minimal.receivedAt).toBeInstanceOf(Date);
    expect(parseReceivedEmail('em_3', {})).toBeNull();
    expect(parseReceivedEmail('em_4', null)).toBeNull();
  });

  describe('ResendInboundEmailReader', () => {
    const resend = {
      email: { transport: 'resend', from: 'x', resendApiKey: 're_test' },
    } as unknown as AppConfig;
    const realFetch = global.fetch;
    afterEach(() => {
      global.fetch = realFetch;
    });
    const respond = (status: number, body: unknown) => {
      const calls: { url: string; init: RequestInit }[] = [];
      global.fetch = (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
      return calls;
    };

    it('pide el correo con la llave y traduce la respuesta; 404 = no existe; otro error lanza', async () => {
      const reader = new ResendInboundEmailReader(resend);
      expect(reader.enabled).toBe(true);
      const calls = respond(200, { from: 'ana@correo.pe', to: [] });
      expect(await reader.read('em/1')).toMatchObject({ providerEmailId: 'em/1', from: 'ana@correo.pe' });
      expect(calls[0]!.url).toBe('https://api.resend.com/emails/receiving/em%2F1');
      expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');
      respond(404, {});
      expect(await reader.read('em_x')).toBeNull();
      respond(500, {});
      await expect(reader.read('em_x')).rejects.toThrow('500');
    });

    it('sin Resend como transporte está apagado', async () => {
      const reader = new ResendInboundEmailReader({
        email: { transport: 'log', from: 'x' },
      } as unknown as AppConfig);
      expect(reader.enabled).toBe(false);
      expect(await reader.read('em_1')).toBeNull();
    });
  });
});
