import {
  type ArgumentsHost,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConcurrencyConflictError, DomainError, err, ok } from '@commerce/kernel';
import {
  DomainErrorException,
  ProblemDetailsFilter,
  RateLimitExceededException,
  RequestValidationException,
  unwrapOrThrow,
  type ProblemDetails,
} from './problem-details';

function run(
  exception: unknown,
  request: Record<string, unknown> = { originalUrl: '/api/v1/x', id: 'corr-1' },
) {
  const sent: { status?: number; type?: string; body?: ProblemDetails; headers: Record<string, string> } = {
    headers: {},
  };
  const response = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    setHeader(name: string, value: string) {
      sent.headers[name] = value;
    },
    type(value: string) {
      sent.type = value;
      return this;
    },
    json(body: ProblemDetails) {
      sent.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
  new ProblemDetailsFilter().catch(exception, host);
  return sent;
}

describe('ProblemDetailsFilter', () => {
  it.each([
    ['not_found', 404, DomainError.notFound('x.missing', 'No existe')],
    ['validation', 422, DomainError.validation('x.invalid', 'Inválido')],
    ['business_rule', 422, DomainError.businessRule('x.rule', 'Regla')],
    ['conflict', 409, DomainError.conflict('x.conflict', 'Conflicto')],
    ['unauthorized', 401, DomainError.unauthorized('x.unauthorized', 'No autenticado')],
    ['forbidden', 403, DomainError.forbidden('x.forbidden', 'Prohibido')],
  ])('traduce errores de dominio %s a %i con código estable', (_kind, status, error) => {
    const sent = run(new DomainErrorException(error));
    expect(sent.status).toBe(status);
    expect(sent.type).toBe('application/problem+json');
    expect(sent.body).toMatchObject({
      type: `urn:problem:${error.code}`,
      status,
      code: error.code,
      detail: error.message,
      instance: '/api/v1/x',
      correlationId: 'corr-1',
    });
  });

  it('traduce un conflicto de concurrencia optimista a 409 sin filtrar detalles', () => {
    const sent = run(new ConcurrencyConflictError('Order', 'o-1'));
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({ code: 'concurrency.conflict', status: 409 });
    expect(sent.body?.detail).not.toContain('o-1');
  });

  it('en un 401 indica el esquema Bearer (RFC 6750)', () => {
    expect(run(new DomainErrorException(DomainError.unauthorized('x', 'y'))).headers).toEqual({
      'WWW-Authenticate': 'Bearer',
    });
    expect(run(new DomainErrorException(DomainError.forbidden('x', 'y'))).headers).toEqual({});
  });

  it('traduce el límite por IP a 429 con Retry-After', () => {
    const sent = run(new RateLimitExceededException(42));
    expect(sent.status).toBe(429);
    expect(sent.headers).toEqual({ 'Retry-After': '42' });
    expect(sent.body).toMatchObject({
      type: 'urn:problem:rate_limit.exceeded',
      code: 'rate_limit.exceeded',
      status: 429,
      details: { retryAfterSeconds: 42 },
    });
  });

  it('incluye los detalles del error de dominio', () => {
    const sent = run(new DomainErrorException(DomainError.notFound('x', 'y', { key: 'uit' })));
    expect(sent.body?.details).toEqual({ key: 'uit' });
  });

  it('traduce errores de validación de la solicitud con detalle por campo (anidados)', () => {
    const exception = RequestValidationException.fromValidationErrors([
      { property: 'date', constraints: { matches: 'formato' }, children: [] },
      {
        property: 'address',
        children: [{ property: 'ubigeo', constraints: { length: '6 dígitos' }, children: [] }],
      },
    ]);
    const sent = run(exception);
    expect(sent.status).toBe(422);
    expect(sent.body?.code).toBe('request.validation');
    expect(sent.body?.errors).toEqual([
      { field: 'date', messages: ['formato'] },
      { field: 'address.ubigeo', messages: ['6 dígitos'] },
    ]);
  });

  it('traduce HttpException con mensaje de texto, objeto o lista', () => {
    expect(run(new NotFoundException('Cannot GET /x')).body).toMatchObject({
      status: 404,
      detail: 'Cannot GET /x',
    });
    expect(run(new ForbiddenException()).body?.status).toBe(403);
    expect(run(new HttpException({ message: ['a', 'b'] }, 400)).body?.detail).toBe('a; b');
    expect(run(new HttpException('texto', 418)).body?.detail).toBe('texto');
  });

  it('oculta los detalles de errores inesperados y los registra', () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const sent = run(new Error('password=secreto en la consulta'), { url: '/y' });
    expect(sent.status).toBe(500);
    expect(JSON.stringify(sent.body)).not.toContain('secreto');
    expect(sent.body?.instance).toBe('/y');
    expect(sent.body?.correlationId).toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('unwrapOrThrow', () => {
  it('devuelve el valor o lanza DomainErrorException', () => {
    expect(unwrapOrThrow(ok(5))).toBe(5);
    expect(() => unwrapOrThrow(err(DomainError.notFound('a', 'b')))).toThrow(DomainErrorException);
  });
});
