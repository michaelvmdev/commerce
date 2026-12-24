import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * A quién se le puede enviar marketing (doc 09 §1, §4.1, §5). El marketing exige el
 * consentimiento `marketing_email` vigente (Ley 29733 y Ley 32323), respeta los temas del centro
 * de preferencias y el tope de frecuencia, y nunca sale a una dirección suprimida.
 */

/** Temas que eligen los flujos y las campañas. */
export const MARKETING_TOPICS = ['offers', 'news', 'recommendations'] as const;
export type MarketingTopic = (typeof MARKETING_TOPICS)[number];

/** Temas del centro de preferencias (las encuestas también se pueden apagar, doc 07). */
export const PREFERENCE_TOPICS = ['offers', 'news', 'recommendations', 'surveys'] as const;
export type PreferenceTopic = (typeof PREFERENCE_TOPICS)[number];

export const TOPIC_NAMES: Record<PreferenceTopic, string> = {
  offers: 'Ofertas y descuentos',
  news: 'Novedades y lanzamientos',
  recommendations: 'Recomendaciones para ti',
  surveys: 'Encuestas sobre tus compras',
};

/** Por qué no se le envía (o se posterga, con el tope). */
export type MarketingSkipReason =
  'customer_inactive' | 'no_consent' | 'topic_disabled' | 'suppressed' | 'frequency_cap';

export interface RecipientFacts {
  readonly customerActive: boolean;
  /** Último hecho de `marketing_email` es otorgado. */
  readonly marketingConsent: boolean;
  /** Sin preferencia guardada = habilitado (el consentimiento general ya lo autoriza). */
  readonly topicEnabled: boolean;
  readonly suppressed: boolean;
  /** Correos de marketing que salieron en los últimos 7 días. */
  readonly marketingSentLast7Days: number;
}

/** Motivo que impide el envío, o `null` si se puede enviar. El tope es lo último que se mira. */
export function marketingBlock(facts: RecipientFacts, weeklyCap: number): MarketingSkipReason | null {
  if (!facts.customerActive) return 'customer_inactive';
  if (!facts.marketingConsent) return 'no_consent';
  if (facts.suppressed) return 'suppressed';
  if (!facts.topicEnabled) return 'topic_disabled';
  if (facts.marketingSentLast7Days >= weeklyCap) return 'frequency_cap';
  return null;
}

export const WEEKLY_CAP_MAX = 20;

export function validateWeeklyCap(value: number): Result<number, DomainError> {
  if (!Number.isInteger(value) || value < 0 || value > WEEKLY_CAP_MAX) {
    return err(
      DomainError.validation(
        'marketing.invalid_settings',
        `El tope semanal va de 0 a ${WEEKLY_CAP_MAX} correos de marketing por cliente`,
        { field: 'weeklyCap' },
      ),
    );
  }
  return ok(value);
}

export function isMarketingTopic(value: string): value is MarketingTopic {
  return (MARKETING_TOPICS as readonly string[]).includes(value);
}

export function isPreferenceTopic(value: string): value is PreferenceTopic {
  return (PREFERENCE_TOPICS as readonly string[]).includes(value);
}

/** `'ana@x.pe'` → `'a**@x.pe'`: para mostrar en la página de baja sin exponer el correo. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const visible = local.slice(0, 1);
  return `${visible}${'*'.repeat(Math.max(2, local.length - 1))}@${domain}`;
}
