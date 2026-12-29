'use server';

import { z } from 'zod';
import { type FiledComplaintResponseDto, type PublicComplaintResponseDto } from '@/generated/store/model';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import {
  type ComplaintForm,
  complaintRequest,
  complaintSchema,
  type LookupForm,
  lookupSchema,
} from './schema';

const KEY = z.uuid();

/** Registra la hoja (sin sesión: nunca se exige cuenta). La constancia llega al correo. */
export async function fileComplaint(
  form: ComplaintForm,
  idempotencyKey: string,
): Promise<ActionResult<FiledComplaintResponseDto>> {
  const parsed = complaintSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  if (!KEY.safeParse(idempotencyKey).success) return invalid('Actualiza la página e intenta de nuevo.');
  const result = await shopCall<FiledComplaintResponseDto>('/store/complaints', {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    idempotencyKey,
    body: complaintRequest(parsed.data),
  });
  return result.ok ? ok(result.value) : failure(result.problem, { session: false });
}

/** Estado y respuesta de una hoja con su número y el correo con que se registró. */
export async function lookupComplaint(form: LookupForm): Promise<ActionResult<PublicComplaintResponseDto>> {
  const parsed = lookupSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  const result = await shopCall<PublicComplaintResponseDto>('/store/complaints/lookup', {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: { code: parsed.data.code, email: parsed.data.email.toLowerCase() },
  });
  return result.ok ? ok(result.value) : failure(result.problem, { session: false });
}
