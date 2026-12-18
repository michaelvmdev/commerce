import { STATUS_CODES } from 'node:http';
import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  type ValidationError,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import {
  ConcurrencyConflictError,
  type DomainError,
  type DomainErrorKind,
  type Result,
} from '@commerce/kernel';

/** Cuerpo de error RFC 9457 (Problem Details). */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  code?: string;
  errors?: { field: string; messages: string[] }[];
  details?: Record<string, unknown>;
  correlationId?: string;
}

const STATUS_BY_KIND: Record<DomainErrorKind, number> = {
  validation: HttpStatus.UNPROCESSABLE_ENTITY,
  business_rule: HttpStatus.UNPROCESSABLE_ENTITY,
  not_found: HttpStatus.NOT_FOUND,
  conflict: HttpStatus.CONFLICT,
  unauthorized: HttpStatus.UNAUTHORIZED,
  forbidden: HttpStatus.FORBIDDEN,
};

/** Error de dominio que cruza la capa HTTP (lo lanzan los controllers con `unwrapOrThrow`). */
export class DomainErrorException extends Error {
  constructor(readonly domainError: DomainError) {
    super(domainError.message);
  }
}

/** En un controller: devuelve el valor o convierte el error de dominio en respuesta HTTP. */
export function unwrapOrThrow<T>(result: Result<T, DomainError>): T {
  if (result.ok) return result.value;
  throw new DomainErrorException(result.error);
}

/** Límite por IP superado (`@RateLimit`): 429 con `Retry-After`. */
export class RateLimitExceededException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      'Demasiadas solicitudes. Espera un momento antes de volver a intentarlo.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** Errores de class-validator → 422 con detalle por campo. */
export class RequestValidationException extends BadRequestException {
  constructor(readonly fieldErrors: { field: string; messages: string[] }[]) {
    super('La solicitud tiene datos inválidos');
  }

  static fromValidationErrors(errors: ValidationError[], parent = ''): RequestValidationException {
    return new RequestValidationException(flatten(errors, parent));
  }
}

function flatten(errors: ValidationError[], parent: string): { field: string; messages: string[] }[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own = error.constraints ? [{ field, messages: Object.values(error.constraints) }] : [];
    return [...own, ...flatten(error.children ?? [], field)];
  });
}

/** Traduce TODA excepción a `application/problem+json`. Nunca filtra detalles internos en 5xx. */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string }>();
    const response = http.getResponse<Response>();
    const problem = this.toProblem(exception);
    problem.instance = request.originalUrl ?? request.url;
    if (request.id !== undefined) problem.correlationId = String(request.id);

    if (problem.status >= 500) this.logger.error(exception);
    // RFC 6750: un 401 indica el esquema de autenticación esperado.
    if (problem.status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
    if (exception instanceof RateLimitExceededException) {
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    }
    response.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(exception: unknown): ProblemDetails {
    if (exception instanceof DomainErrorException) {
      const error = exception.domainError;
      const status = STATUS_BY_KIND[error.kind];
      return {
        type: `urn:problem:${error.code}`,
        title: STATUS_CODES[status] ?? 'Error',
        status,
        detail: error.message,
        code: error.code,
        ...(error.details ? { details: { ...error.details } } : {}),
      };
    }
    if (exception instanceof ConcurrencyConflictError) {
      return {
        type: 'urn:problem:concurrency.conflict',
        title: STATUS_CODES[409]!,
        status: HttpStatus.CONFLICT,
        detail: 'Otra operación modificó este recurso al mismo tiempo. Vuelve a intentarlo.',
        code: 'concurrency.conflict',
      };
    }
    if (exception instanceof RequestValidationException) {
      return {
        type: 'urn:problem:request.validation',
        title: STATUS_CODES[422]!,
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        detail: exception.message,
        code: 'request.validation',
        errors: exception.fieldErrors,
      };
    }
    if (exception instanceof RateLimitExceededException) {
      return {
        type: 'urn:problem:rate_limit.exceeded',
        title: STATUS_CODES[429]!,
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: exception.message,
        code: 'rate_limit.exceeded',
        details: { retryAfterSeconds: exception.retryAfterSeconds },
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message = typeof body === 'string' ? body : (body as { message?: unknown }).message;
      return {
        type: 'about:blank',
        title: STATUS_CODES[status] ?? 'Error',
        status,
        detail: Array.isArray(message) ? message.join('; ') : String(message ?? exception.message),
      };
    }
    return {
      type: 'about:blank',
      title: STATUS_CODES[500]!,
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'Ocurrió un error inesperado. Si persiste, comparte el correlationId con soporte.',
    };
  }
}
