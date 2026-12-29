import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/problem';

const currentUser = vi.fn();
vi.mock('./backend', () => ({ currentUser: () => currentUser() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

const { loadOr, loadOrNotFound, loadOrProblem } = await import('./load');
const { requirePermission } = await import('./guard');

describe('loadOrNotFound', () => {
  it('devuelve el dato, o null ante 400/403/404', async () => {
    await expect(loadOrNotFound(async () => 1)).resolves.toBe(1);
    for (const status of [400, 403, 404]) {
      await expect(loadOrNotFound(() => Promise.reject(new ApiError({ status })))).resolves.toBeNull();
    }
  });

  it('propaga los demás errores y las redirecciones de Next', async () => {
    await expect(loadOrNotFound(() => Promise.reject(new ApiError({ status: 500 })))).rejects.toThrow();
    await expect(loadOrNotFound(() => Promise.reject(new Error('NEXT_REDIRECT')))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
  });
});

describe('loadOr', () => {
  it('usa el respaldo si falla, salvo una redirección', async () => {
    await expect(loadOr(async () => 'ok', 'x')).resolves.toBe('ok');
    await expect(loadOr(() => Promise.reject(new ApiError({ status: 403 })), 'x')).resolves.toBe('x');
    await expect(loadOr(() => Promise.reject(new Error('NEXT_REDIRECT')), 'x')).rejects.toThrow(
      'NEXT_REDIRECT',
    );
  });
});

describe('loadOrProblem', () => {
  it('devuelve el dato o el mensaje de un 422 y propaga lo demás', async () => {
    await expect(loadOrProblem(async () => 1)).resolves.toEqual({ ok: true, value: 1 });
    await expect(
      loadOrProblem(() => Promise.reject(new ApiError({ status: 422, detail: 'Rango inválido' }))),
    ).resolves.toEqual({ ok: false, message: 'Rango inválido' });
    await expect(loadOrProblem(() => Promise.reject(new ApiError({ status: 500 })))).rejects.toThrow();
  });
});

describe('requirePermission', () => {
  beforeEach(() => currentUser.mockResolvedValue({ id: 'u1', permissions: ['erp:a'] }));

  it('devuelve el usuario con el permiso y 404 sin él', async () => {
    await expect(requirePermission(['erp:b', 'erp:a'])).resolves.toMatchObject({ id: 'u1' });
    await expect(requirePermission('erp:b')).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
