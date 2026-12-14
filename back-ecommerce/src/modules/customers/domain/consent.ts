import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Consentimientos (Ley 29733, doc 08 §2.1): cada uno es un HECHO que no se sobrescribe
 * (la tabla `consents` es solo inserción). Estado actual = último hecho por finalidad.
 */

export const CONSENT_PURPOSES = [
  'terms',
  'privacy',
  'marketing_email',
  'marketing_whatsapp',
  'marketing_sms',
  'profiling',
  'analytics_cookies',
  'third_party_sharing',
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/** Las que el cliente puede dar o retirar libremente (no condicionan la cuenta). */
export const OPTIONAL_PURPOSES = [
  'marketing_email',
  'marketing_whatsapp',
  'marketing_sms',
  'profiling',
  'third_party_sharing',
] as const satisfies readonly ConsentPurpose[];
export type OptionalPurpose = (typeof OPTIONAL_PURPOSES)[number];

/** Texto legal que respalda cada finalidad (código en `legal_documents`). */
export const LEGAL_DOCUMENT_FOR: Partial<Record<ConsentPurpose, string>> = {
  terms: 'terms',
  privacy: 'privacy',
  marketing_email: 'privacy',
  marketing_whatsapp: 'privacy',
  marketing_sms: 'privacy',
  profiling: 'privacy',
  third_party_sharing: 'privacy',
};

export interface ConsentEvent {
  readonly id: string;
  readonly customerId: string;
  readonly purpose: ConsentPurpose;
  readonly action: 'granted' | 'revoked';
  /** Versión del texto legal vigente (null mientras el abogado no publique la primera). */
  readonly legalDocumentVersionId: string | null;
  readonly channel: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly occurredAt: Date;
}

export interface ConsentState {
  readonly purpose: ConsentPurpose;
  readonly granted: boolean;
  readonly updatedAt: Date | null;
}

/** Estado actual por finalidad a partir de los hechos (sin hecho = no otorgado). */
export function currentConsents(events: readonly ConsentEvent[]): ConsentState[] {
  const latest = new Map<ConsentPurpose, ConsentEvent>();
  for (const event of events) {
    const previous = latest.get(event.purpose);
    if (previous === undefined || previous.occurredAt <= event.occurredAt) latest.set(event.purpose, event);
  }
  return CONSENT_PURPOSES.filter((purpose) => purpose !== 'analytics_cookies').map((purpose) => {
    const event = latest.get(purpose);
    return { purpose, granted: event?.action === 'granted', updatedAt: event?.occurredAt ?? null };
  });
}

/** Al registrarse: términos y privacidad son obligatorios; el marketing, separado y no premarcado. */
export function registrationConsents(input: {
  acceptTerms: boolean;
  acceptPrivacy: boolean;
  marketingEmail: boolean;
}): Result<ConsentPurpose[], DomainError> {
  if (!input.acceptTerms || !input.acceptPrivacy) {
    return err(
      DomainError.validation(
        'customers.consent_required',
        'Debes aceptar los términos y condiciones y la política de privacidad',
      ),
    );
  }
  return ok(['terms', 'privacy', ...(input.marketingEmail ? (['marketing_email'] as const) : [])]);
}
