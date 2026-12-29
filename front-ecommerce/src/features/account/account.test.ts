import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cookieJar, RedirectError } from '@/test/next-mocks';

const jar = cookieJar();
vi.mock('next/headers', () => ({
  cookies: async () => jar,
  headers: async () => new Headers({ 'user-agent': 'UA' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (location: string) => {
    throw new RedirectError(location);
  },
}));
vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn() }));
vi.mock('@/lib/server/customer-auth', () => ({
  customerLogin: vi.fn(),
  customerRegister: vi.fn(),
  customerLogout: vi.fn(),
  customerChangePassword: vi.fn(),
}));

const { shopCall } = await import('@/lib/server/shop');
const auth = await import('@/lib/server/customer-auth');
const { requestPasswordReset, resetPassword, signIn, signOut, signUp, verifyEmail } =
  await import('./auth-actions');
const account = await import('./account-actions');
const { addressRequest, addressSchema, blankToNull, profileSchema } = await import('./schemas');

const SESSION = {
  accessToken: 'new-jwt',
  accessTokenExpiresAt: new Date('2026-12-29T15:15:00Z'),
  refreshToken: 'refresh',
  refreshTokenExpiresAt: null,
  csrfToken: 'csrf',
};
const ADDRESS = '01a2b5ae-5c61-76af-bcb7-fadb0a8e7001';
const REGISTER = {
  firstName: 'Rosa',
  lastName: 'Quispe',
  email: ' Rosa@Example.com ',
  phone: '',
  password: 'lluvia en miraflores',
  acceptTerms: true,
  acceptPrivacy: true,
  marketingEmail: false,
};
const ADDRESS_FORM = {
  label: '',
  recipientName: 'Rosa Quispe',
  phone: '912345678',
  ubigeoCode: '150122',
  addressLine1: 'Av. Larco 456',
  addressLine2: '',
  reference: 'Frente al parque',
  makeDefaultShipping: true,
};

beforeEach(() => {
  jar.values.clear();
  vi.mocked(shopCall).mockReset();
  vi.mocked(shopCall).mockResolvedValue({ ok: true, value: {} });
});

describe('ingresar y registrarse', () => {
  it('abre la sesión, fusiona el carrito de invitado y vuelve a `next`', async () => {
    jar.values.set('sf_cart', 'guest-cart-token-0001');
    vi.mocked(auth.customerLogin).mockResolvedValue({ ok: true, value: SESSION });
    expect(await signIn({ email: 'ROSA@example.com', password: 'x' }, '/checkout')).toEqual({
      ok: true,
      data: { next: '/checkout' },
    });
    expect(auth.customerLogin).toHaveBeenCalledWith(
      { email: 'rosa@example.com', password: 'x' },
      { ip: null, userAgent: 'UA' },
    );
    expect(jar.values.get('sf_access')).toBe('new-jwt');
    expect(shopCall).toHaveBeenCalledWith('/store/cart/merge', {
      method: 'POST',
      auth: 'none',
      cartToken: 'guest-cart-token-0001',
      headers: { authorization: 'Bearer new-jwt' },
    });
    expect(jar.values.has('sf_cart')).toBe(false);
  });

  it('sin carrito de invitado no fusiona; `next` externo vuelve a la cuenta', async () => {
    vi.mocked(auth.customerLogin).mockResolvedValue({ ok: true, value: SESSION });
    expect(await signIn({ email: 'rosa@example.com', password: 'x' }, '//malo.com')).toEqual({
      ok: true,
      data: { next: '/cuenta' },
    });
    expect(shopCall).not.toHaveBeenCalled();
  });

  it('credenciales incorrectas no piden «iniciar sesión»', async () => {
    vi.mocked(auth.customerLogin).mockResolvedValue({
      ok: false,
      problem: { status: 401, detail: 'Correo o contraseña incorrectos' },
    });
    expect(await signIn({ email: 'rosa@example.com', password: 'x' })).toEqual({
      ok: false,
      message: 'Correo o contraseña incorrectos',
    });
    expect(await signIn({ email: 'no', password: '' })).toMatchObject({ ok: false });
  });

  it('registro con consentimientos; el celular vacío no se envía', async () => {
    vi.mocked(auth.customerRegister).mockResolvedValue({ ok: true, value: SESSION });
    expect(await signUp(REGISTER)).toEqual({ ok: true, data: { next: '/cuenta' } });
    expect(auth.customerRegister).toHaveBeenCalledWith(
      {
        firstName: 'Rosa',
        lastName: 'Quispe',
        email: 'rosa@example.com',
        password: 'lluvia en miraflores',
        acceptTerms: true,
        acceptPrivacy: true,
        marketingEmail: false,
      },
      expect.anything(),
    );
    await signUp({ ...REGISTER, phone: '987654321' });
    expect(auth.customerRegister).toHaveBeenLastCalledWith(
      expect.objectContaining({ phone: '987654321' }),
      expect.anything(),
    );
    expect(await signUp({ ...REGISTER, acceptPrivacy: false })).toMatchObject({
      ok: false,
      message: expect.stringContaining('privacidad'),
    });
    expect(await signUp({ ...REGISTER, password: 'corta' })).toMatchObject({ ok: false });
    vi.mocked(auth.customerRegister).mockResolvedValue({
      ok: false,
      problem: { status: 409, code: 'customers.email_taken', detail: 'Ya existe' },
    });
    expect(await signUp(REGISTER)).toMatchObject({ ok: false, code: 'customers.email_taken' });
  });

  it('cerrar sesión revoca en el backend y borra las cookies', async () => {
    jar.values.set('sf_access', 'jwt');
    jar.values.set('sf_refresh', 'r');
    jar.values.set('sf_csrf', 'c');
    await expect(signOut()).rejects.toMatchObject({ location: '/' });
    expect(auth.customerLogout).toHaveBeenCalledWith(
      { refreshToken: 'r', csrfToken: 'c' },
      expect.anything(),
    );
    expect(jar.values.size).toBe(0);
    vi.mocked(auth.customerLogout).mockClear();
    await expect(signOut()).rejects.toMatchObject({ location: '/' });
    expect(auth.customerLogout).not.toHaveBeenCalled();
  });
});

describe('contraseña y correo', () => {
  it('recuperar, restablecer y verificar', async () => {
    expect(await requestPasswordReset('no')).toMatchObject({ ok: false });
    expect(await requestPasswordReset('rosa@example.com')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith('/customers/auth/password/forgot', {
      method: 'POST',
      auth: 'none',
      cartToken: null,
      body: { email: 'rosa@example.com' },
    });
    jar.values.set('sf_access', 'jwt');
    expect(
      await resetPassword('token-largo-123', {
        password: 'nueva clave segura',
        confirm: 'nueva clave segura',
      }),
    ).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(
      '/customers/auth/password/reset',
      expect.objectContaining({ body: { token: 'token-largo-123', newPassword: 'nueva clave segura' } }),
    );
    expect(jar.values.has('sf_access')).toBe(false);
    expect(
      await resetPassword('token-largo-123', { password: 'nueva clave segura', confirm: 'otra' }),
    ).toMatchObject({ ok: false, message: 'Las contraseñas no coinciden.' });
    expect(
      await resetPassword('x', { password: 'nueva clave segura', confirm: 'nueva clave segura' }),
    ).toMatchObject({ ok: false });
    expect(await verifyEmail('x')).toMatchObject({ ok: false });
    expect(await verifyEmail('token-largo-123')).toEqual({ ok: true, data: null });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 410, detail: 'El enlace venció' },
    });
    expect(await verifyEmail('token-largo-123')).toMatchObject({ ok: false, message: 'El enlace venció' });
    expect(
      await resetPassword('token-largo-123', {
        password: 'nueva clave segura',
        confirm: 'nueva clave segura',
      }),
    ).toMatchObject({ ok: false });
    expect(await requestPasswordReset('rosa@example.com')).toMatchObject({ ok: false });
  });

  it('cambiar la contraseña guarda la sesión nueva', async () => {
    const form = { currentPassword: 'actual', password: 'nueva clave segura', confirm: 'nueva clave segura' };
    expect(await account.changePassword(form)).toMatchObject({ ok: false, loginRequired: true });
    jar.values.set('sf_access', 'jwt');
    vi.mocked(auth.customerChangePassword).mockResolvedValue({ ok: true, value: SESSION });
    expect(await account.changePassword(form)).toEqual({ ok: true, data: null });
    expect(auth.customerChangePassword).toHaveBeenCalledWith(
      'jwt',
      { currentPassword: 'actual', newPassword: 'nueva clave segura' },
      expect.anything(),
    );
    expect(jar.values.get('sf_access')).toBe('new-jwt');
    vi.mocked(auth.customerChangePassword).mockResolvedValue({
      ok: false,
      problem: { status: 422, detail: 'La contraseña actual no coincide' },
    });
    expect(await account.changePassword(form)).toMatchObject({
      ok: false,
      message: 'La contraseña actual no coincide',
    });
    expect(await account.changePassword({ ...form, confirm: 'x' })).toMatchObject({ ok: false });
  });
});

describe('perfil, direcciones y consentimientos', () => {
  it('perfil con documento validado', async () => {
    const form = {
      firstName: 'Rosa',
      lastName: 'Quispe',
      phone: '',
      documentType: 'dni' as const,
      documentNumber: '12345678',
    };
    await account.updateProfile(form, 3);
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me', {
      method: 'PATCH',
      auth: 'required',
      body: {
        version: 3,
        firstName: 'Rosa',
        lastName: 'Quispe',
        phone: null,
        document: { type: 'dni', number: '12345678' },
      },
    });
    await account.updateProfile({ ...form, documentType: '', documentNumber: '' }, 4);
    expect(shopCall).toHaveBeenLastCalledWith(
      '/customers/me',
      expect.objectContaining({ body: expect.objectContaining({ document: null }) }),
    );
    expect(await account.updateProfile({ ...form, documentNumber: '1' }, 1)).toMatchObject({ ok: false });
    expect(profileSchema.safeParse({ ...form, documentType: '', documentNumber: '123' }).success).toBe(false);
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409 } });
    expect(await account.updateProfile(form, 1)).toMatchObject({ ok: false });
  });

  it('direcciones: crear, editar, borrar y principal', async () => {
    expect(addressRequest(addressSchema.parse(ADDRESS_FORM))).toEqual({
      label: null,
      recipientName: 'Rosa Quispe',
      phone: '912345678',
      ubigeoCode: '150122',
      addressLine1: 'Av. Larco 456',
      addressLine2: null,
      reference: 'Frente al parque',
      makeDefaultShipping: true,
    });
    expect(blankToNull('x')).toBe('x');
    await account.saveAddress(ADDRESS_FORM);
    expect(shopCall).toHaveBeenLastCalledWith(
      '/customers/me/addresses',
      expect.objectContaining({ method: 'POST' }),
    );
    await account.saveAddress(ADDRESS_FORM, ADDRESS);
    expect(shopCall).toHaveBeenLastCalledWith(
      `/customers/me/addresses/${ADDRESS}`,
      expect.objectContaining({ method: 'PUT' }),
    );
    await account.deleteAddress(ADDRESS);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/addresses/${ADDRESS}`, {
      method: 'DELETE',
      auth: 'required',
    });
    await account.makeDefaultAddress(ADDRESS);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/addresses/${ADDRESS}/default`, {
      method: 'POST',
      auth: 'required',
      body: { shipping: true },
    });
    for (const result of [
      await account.saveAddress({ ...ADDRESS_FORM, ubigeoCode: '' }),
      await account.saveAddress(ADDRESS_FORM, 'x'),
      await account.deleteAddress('x'),
      await account.makeDefaultAddress('x'),
    ]) {
      expect(result.ok).toBe(false);
    }
  });

  it('consentimientos, temas, avisos y verificación', async () => {
    await account.setConsent('marketing_email', true);
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me/consents/marketing_email', {
      method: 'PUT',
      auth: 'required',
      body: { granted: true },
    });
    expect(await account.setConsent('terms', false)).toMatchObject({ ok: false });
    await account.savePreferences({ offers: false, inventado: true });
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me/notification-preferences', {
      method: 'PUT',
      auth: 'required',
      body: { topics: { offers: false } },
    });
    expect(await account.savePreferences({ inventado: true })).toMatchObject({ ok: false });
    await account.deleteProductAlert('price-drop', ADDRESS);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/product-alerts/price-drop/${ADDRESS}`, {
      method: 'DELETE',
      auth: 'required',
    });
    expect(await account.deleteProductAlert('otro', ADDRESS)).toMatchObject({ ok: false });
    expect(await account.resendVerification()).toEqual({ ok: true, data: null });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 429, detail: 'Espera un momento' },
    });
    for (const result of [
      await account.resendVerification(),
      await account.setConsent('profiling', true),
      await account.savePreferences({ news: true }),
      await account.deleteProductAlert('back-in-stock', ADDRESS),
      await account.deleteAddress(ADDRESS),
      await account.makeDefaultAddress(ADDRESS),
      await account.saveAddress(ADDRESS_FORM),
    ]) {
      expect(result).toMatchObject({ ok: false, message: 'Espera un momento' });
    }
  });

  it('eliminar la cuenta borra la sesión', async () => {
    jar.values.set('sf_access', 'jwt');
    expect(await account.deleteAccount('', '')).toMatchObject({ ok: false });
    expect(await account.deleteAccount('clave', ' ya no compro ')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me/deletion', {
      method: 'POST',
      auth: 'required',
      body: { password: 'clave', reason: 'ya no compro' },
    });
    expect(jar.values.has('sf_access')).toBe(false);
    await account.deleteAccount('clave', '');
    expect(shopCall).toHaveBeenLastCalledWith(
      '/customers/me/deletion',
      expect.objectContaining({ body: { password: 'clave' } }),
    );
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 409, code: 'customers.cancellation_blocked', detail: 'Tienes pedidos en curso' },
    });
    expect(await account.deleteAccount('clave', '')).toMatchObject({
      ok: false,
      code: 'customers.cancellation_blocked',
    });
  });
});
