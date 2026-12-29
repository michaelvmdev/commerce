'use server';

import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { type ActionResult, failure, invalid, loginRequired, ok } from '@/lib/action-result';
import { clientInfoOf } from '@/lib/server/client-info';
import { customerChangePassword } from '@/lib/server/customer-auth';
import { secureCookies } from '@/lib/server/env';
import { clearSession, readSession, writeSession } from '@/lib/server/session';
import { shopCall } from '@/lib/server/shop';
import { type AddressResponseDto, type ProfileResponseDto } from '@/generated/store/model';
import {
  type AddressForm,
  addressRequest,
  addressSchema,
  blankToNull,
  type ChangePasswordForm,
  changePasswordSchema,
  type ProfileForm,
  profileSchema,
} from './schemas';

/** Cambios de «Mi cuenta» (perfil, contraseña, direcciones, consentimientos, preferencias, ARCO). */
const id = z.uuid();
const OPTIONAL_PURPOSES = [
  'marketing_email',
  'marketing_whatsapp',
  'marketing_sms',
  'profiling',
  'third_party_sharing',
] as const;
const TOPICS = ['offers', 'news', 'recommendations', 'surveys'] as const;

export async function updateProfile(
  form: ProfileForm,
  version: number,
): Promise<ActionResult<ProfileResponseDto>> {
  const parsed = profileSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  const values = parsed.data;
  const result = await shopCall<ProfileResponseDto>('/customers/me', {
    method: 'PATCH',
    auth: 'required',
    body: {
      version,
      firstName: values.firstName,
      lastName: values.lastName,
      phone: blankToNull(values.phone),
      document:
        values.documentType === '' ? null : { type: values.documentType, number: values.documentNumber },
    },
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

export async function changePassword(form: ChangePasswordForm): Promise<ActionResult> {
  const parsed = changePasswordSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la contraseña.');
  const jar = await cookies();
  const bearer = readSession(jar).accessToken;
  if (bearer === null) return loginRequired();
  const result = await customerChangePassword(
    bearer,
    { currentPassword: parsed.data.currentPassword, newPassword: parsed.data.password },
    clientInfoOf(await headers()),
  );
  if (!result.ok) return failure(result.problem);
  writeSession(jar, result.value, secureCookies());
  return ok(null);
}

export async function resendVerification(): Promise<ActionResult> {
  const result = await shopCall('/customers/me/email-verification', { method: 'POST', auth: 'required' });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function setConsent(purpose: string, granted: boolean): Promise<ActionResult> {
  if (!(OPTIONAL_PURPOSES as readonly string[]).includes(purpose))
    return invalid('Consentimiento no válido.');
  const result = await shopCall(`/customers/me/consents/${purpose}`, {
    method: 'PUT',
    auth: 'required',
    body: { granted },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function savePreferences(topics: Record<string, boolean>): Promise<ActionResult> {
  const picked = Object.fromEntries(
    Object.entries(topics).filter(([topic]) => (TOPICS as readonly string[]).includes(topic)),
  );
  if (Object.keys(picked).length === 0) return invalid('Nada que guardar.');
  const result = await shopCall('/customers/me/notification-preferences', {
    method: 'PUT',
    auth: 'required',
    body: { topics: picked },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function saveAddress(
  form: AddressForm,
  addressId?: string,
): Promise<ActionResult<AddressResponseDto>> {
  const parsed = addressSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la dirección.');
  if (addressId !== undefined && !id.safeParse(addressId).success) return invalid('Dirección no válida.');
  const result = await shopCall<AddressResponseDto>(
    addressId === undefined ? '/customers/me/addresses' : `/customers/me/addresses/${addressId}`,
    { method: addressId === undefined ? 'POST' : 'PUT', auth: 'required', body: addressRequest(parsed.data) },
  );
  return result.ok ? ok(result.value) : failure(result.problem);
}

export async function deleteAddress(addressId: string): Promise<ActionResult> {
  if (!id.safeParse(addressId).success) return invalid('Dirección no válida.');
  const result = await shopCall(`/customers/me/addresses/${addressId}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function makeDefaultAddress(addressId: string): Promise<ActionResult> {
  if (!id.safeParse(addressId).success) return invalid('Dirección no válida.');
  const result = await shopCall(`/customers/me/addresses/${addressId}/default`, {
    method: 'POST',
    auth: 'required',
    body: { shipping: true },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

/** Derecho de cancelación (ARCO): anonimiza la cuenta y cierra todas las sesiones. */
export async function deleteAccount(password: string, reason: string): Promise<ActionResult> {
  if (password.length < 1 || password.length > 128) return invalid('Escribe tu contraseña.');
  const trimmed = reason.trim().slice(0, 500);
  const result = await shopCall('/customers/me/deletion', {
    method: 'POST',
    auth: 'required',
    body: { password, ...(trimmed === '' ? {} : { reason: trimmed }) },
  });
  if (!result.ok) return failure(result.problem);
  clearSession(await cookies());
  return ok(null);
}

export async function deleteProductAlert(kind: string, alertId: string): Promise<ActionResult> {
  if (!['back-in-stock', 'price-drop'].includes(kind) || !id.safeParse(alertId).success)
    return invalid('Aviso no válido.');
  const result = await shopCall(`/customers/me/product-alerts/${kind}/${alertId}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}
