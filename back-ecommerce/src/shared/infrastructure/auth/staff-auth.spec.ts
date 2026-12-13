import { type ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { type AccessTokenVerifier, type AuthenticatedStaff } from '../../application/auth';
import { DomainErrorException } from '../http/problem-details';
import {
  AllowPendingSteps,
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuthGuard,
  type StaffRequest,
} from './staff-auth';

class Endpoints {
  @Public() open(): void {}
  closed(): void {}
  @AllowPendingSteps() setup(): void {}
  @RequirePermissions('erp:users.manage') manageUsers(): void {}
}

@RequirePermissions('erp:settings.manage')
class SecuredController {
  @RequirePermissions('erp:approvals.decide') approve(): void {}
}

const staff = (overrides: Partial<AuthenticatedStaff> = {}): AuthenticatedStaff => ({
  userId: 'u-1',
  email: 'ana@empresa.pe',
  name: 'Ana',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:users.manage'],
  ...overrides,
});

function run(
  handler: () => void,
  target: object,
  authorization: string | undefined,
  verified: AuthenticatedStaff | null,
) {
  const request = { headers: { authorization } } as StaffRequest;
  const context = {
    getHandler: () => handler,
    getClass: () => target,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const verifier: AccessTokenVerifier = { verify: async (token) => (token === 'valid' ? verified : null) };
  return { request, result: new StaffAuthGuard(new Reflector(), verifier).canActivate(context) };
}

async function rejection(promise: Promise<boolean>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainErrorException)
      return { code: error.domainError.code, details: error.domainError.details };
    throw error;
  }
  throw new Error('se esperaba un rechazo');
}

const { prototype: endpoints } = Endpoints;

describe('StaffAuthGuard', () => {
  it('deja pasar endpoints públicos sin token', async () => {
    expect(await run(endpoints.open, Endpoints, undefined, null).result).toBe(true);
  });

  it.each([
    [undefined, 'auth.missing_token'],
    ['Basic abc', 'auth.missing_token'],
    ['Bearer', 'auth.missing_token'],
    ['Bearer invalido', 'auth.invalid_token'],
  ])('rechaza Authorization=%s con %s', async (header, code) => {
    expect((await rejection(run(endpoints.closed, Endpoints, header, staff()).result)).code).toBe(code);
  });

  it('adjunta el personal autenticado a la request', async () => {
    const { request, result } = run(endpoints.closed, Endpoints, 'Bearer valid', staff());
    expect(await result).toBe(true);
    expect(request.staff?.userId).toBe('u-1');
  });

  it('con pasos pendientes solo permite los endpoints que los resuelven', async () => {
    const pending = staff({ pending: ['password_change'] });
    expect(await rejection(run(endpoints.closed, Endpoints, 'Bearer valid', pending).result)).toEqual({
      code: 'auth.pending_steps',
      details: { pending: ['password_change'] },
    });
    expect(await run(endpoints.setup, Endpoints, 'Bearer valid', pending).result).toBe(true);
  });

  it('exige los permisos del método y de la clase', async () => {
    expect(await run(endpoints.manageUsers, Endpoints, 'Bearer valid', staff()).result).toBe(true);

    const approve = SecuredController.prototype.approve;
    expect(await rejection(run(approve, SecuredController, 'Bearer valid', staff()).result)).toEqual({
      code: 'auth.missing_permissions',
      details: { missing: ['erp:approvals.decide', 'erp:settings.manage'] },
    });
    const both = staff({ permissions: ['erp:settings.manage', 'erp:approvals.decide'] });
    expect(await run(approve, SecuredController, 'Bearer valid', both).result).toBe(true);
  });
});

describe('@CurrentStaff', () => {
  class WithParam {
    handler(@CurrentStaff() _staff: AuthenticatedStaff): void {}
  }
  const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, WithParam, 'handler') as Record<
    string,
    { factory: (data: unknown, ctx: ExecutionContext) => AuthenticatedStaff }
  >;
  const factory = Object.values(metadata)[0]!.factory;
  const contextWith = (request: Partial<StaffRequest>) =>
    ({ switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;

  it('devuelve el personal autenticado y falla si el endpoint es público', () => {
    expect(factory(undefined, contextWith({ staff: staff() })).email).toBe('ana@empresa.pe');
    expect(() => factory(undefined, contextWith({}))).toThrow('CurrentStaff');
  });
});
