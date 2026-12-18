import { type Request } from 'express';
import { clientIpMiddleware, clientIpOf, normalizeIp, resolveClientIp } from './client-ip';

const SECRET = 's'.repeat(32);

function req(headers: Record<string, string> = {}, remoteAddress = '::ffff:10.1.2.3'): Request {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    header: (name: string) => lower[name.toLowerCase()],
    socket: { remoteAddress },
    ip: remoteAddress,
  } as unknown as Request;
}

describe('IP del cliente', () => {
  const none = { trustVercel: false, proxySecret: null };
  const bff = { trustVercel: false, proxySecret: SECRET };
  const vercel = { trustVercel: true, proxySecret: null };

  it('normaliza IPv4 mapeada en IPv6 y las IPv6 a minúsculas', () => {
    expect(normalizeIp(' ::ffff:203.0.113.7 ')).toBe('203.0.113.7');
    expect(normalizeIp('2001:DB8::1')).toBe('2001:db8::1');
  });

  it('sin proxy de confianza usa el socket e ignora X-Forwarded-For', () => {
    expect(resolveClientIp(req({ 'X-Forwarded-For': '1.1.1.1' }), none)).toBe('10.1.2.3');
    expect(resolveClientIp(req({}, 'no-es-ip'), none)).toBeNull();
  });

  it('acepta X-Client-IP del BFF solo con el secreto correcto y una IP válida', () => {
    expect(resolveClientIp(req({ 'X-BFF-Secret': SECRET, 'X-Client-IP': '203.0.113.7' }), bff)).toBe(
      '203.0.113.7',
    );
    expect(resolveClientIp(req({ 'X-BFF-Secret': 'otro', 'X-Client-IP': '203.0.113.7' }), bff)).toBe(
      '10.1.2.3',
    );
    expect(resolveClientIp(req({ 'X-BFF-Secret': SECRET, 'X-Client-IP': 'x' }), bff)).toBe('10.1.2.3');
    expect(resolveClientIp(req({ 'X-Client-IP': '203.0.113.7' }), bff)).toBe('10.1.2.3');
    // Sin secreto configurado, la cabecera del BFF no vale.
    expect(resolveClientIp(req({ 'X-BFF-Secret': SECRET, 'X-Client-IP': '203.0.113.7' }), none)).toBe(
      '10.1.2.3',
    );
  });

  it('en Vercel toma el primer valor de x-vercel-forwarded-for', () => {
    expect(resolveClientIp(req({ 'x-vercel-forwarded-for': '198.51.100.4, 10.0.0.1' }), vercel)).toBe(
      '198.51.100.4',
    );
    expect(resolveClientIp(req({ 'x-vercel-forwarded-for': 'basura' }), vercel)).toBe('10.1.2.3');
    expect(resolveClientIp(req(), vercel)).toBe('10.1.2.3');
  });

  it('el middleware la resuelve una vez y clientIpOf la lee (o cae al socket)', () => {
    const request = req({ 'X-BFF-Secret': SECRET, 'X-Client-IP': '203.0.113.9' });
    const next = jest.fn();
    clientIpMiddleware(bff)(request, {} as never, next);
    expect(next).toHaveBeenCalled();
    expect(clientIpOf(request)).toBe('203.0.113.9');
    expect(clientIpOf(req())).toBe('10.1.2.3');
  });
});
