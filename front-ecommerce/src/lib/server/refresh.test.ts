import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AuthResult } from './customer-auth';
import { isSessionGone, refreshSession, resetRefreshCache } from './refresh';
import { type CustomerSession } from './session';

const client = { ip: null, userAgent: null };
const session: CustomerSession = {
  accessToken: 'nuevo',
  accessTokenExpiresAt: new Date(),
  refreshToken: 'r2',
  refreshTokenExpiresAt: null,
  csrfToken: 'c2',
};
const ok: AuthResult<CustomerSession> = { ok: true, value: session };

beforeEach(() => resetRefreshCache());

describe('refreshSession', () => {
  it('dos renovaciones simultáneas con el mismo token llaman una sola vez al backend', async () => {
    const refresher = vi.fn().mockResolvedValue(ok);
    const [a, b] = await Promise.all([
      refreshSession('r1', 'c1', client, Date.now, refresher),
      refreshSession('r1', 'c1', client, Date.now, refresher),
    ]);
    expect(a).toBe(ok);
    expect(b).toBe(ok);
    expect(refresher).toHaveBeenCalledOnce();
    expect(refresher).toHaveBeenCalledWith({ refreshToken: 'r1', csrfToken: 'c1' }, client);
  });

  it('recuerda el resultado 30 s para quien llega con el token viejo', async () => {
    let now = 1_000;
    const clock = () => now;
    const refresher = vi.fn().mockResolvedValue(ok);
    await refreshSession('r1', 'c1', client, clock, refresher);
    now += 29_000;
    await refreshSession('r1', 'c1', client, clock, refresher);
    expect(refresher).toHaveBeenCalledOnce();
    now += 2_000;
    await refreshSession('r1', 'c1', client, clock, refresher);
    expect(refresher).toHaveBeenCalledTimes(2);
  });

  it('recuerda que la sesión ya no existe (401)', async () => {
    const gone: AuthResult<CustomerSession> = {
      ok: false,
      problem: { status: 401, code: 'customers.session_reused' },
    };
    const refresher = vi.fn().mockResolvedValue(gone);
    await refreshSession('r1', 'c1', client, Date.now, refresher);
    expect(await refreshSession('r1', 'c1', client, Date.now, refresher)).toBe(gone);
    expect(refresher).toHaveBeenCalledOnce();
  });

  it('no recuerda un error pasajero del backend', async () => {
    const down: AuthResult<CustomerSession> = { ok: false, problem: { status: 503 } };
    const refresher = vi.fn().mockResolvedValueOnce(down).mockResolvedValueOnce(ok);
    expect(await refreshSession('r1', 'c1', client, Date.now, refresher)).toBe(down);
    expect(await refreshSession('r1', 'c1', client, Date.now, refresher)).toBe(ok);
  });

  it('401 y 403 significan sesión terminada', () => {
    expect(isSessionGone(401)).toBe(true);
    expect(isSessionGone(403)).toBe(true);
    expect(isSessionGone(503)).toBe(false);
  });
});
