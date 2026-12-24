import { type MarketingTopic, type PreferenceTopic, type RecipientFacts } from '../domain/audience';
import { type CampaignStatus, type MarketingCampaign } from '../domain/campaign';
import {
  type ExitFacts,
  type FlowExitReason,
  type FlowStep,
  type FlowTrigger,
  type MarketingFlow,
} from '../domain/flow';

// ─── Ajustes ──────────────────────────────────────────────────────────────────

export interface MarketingSettings {
  readonly weeklyCap: number;
  readonly version: number;
  readonly updatedAt: Date;
}

export interface MarketingSettingsStore {
  get(): Promise<MarketingSettings>;
  /** `false` si la versión cambió. */
  save(weeklyCap: number, expectedVersion: number, staffId: string): Promise<boolean>;
}

// ─── Flujos y campañas (agregados) ────────────────────────────────────────────

export interface FlowRepository {
  findById(id: string): Promise<MarketingFlow | null>;
  /** `false` si el código ya existe. */
  create(flow: MarketingFlow): Promise<boolean>;
  /** Lanza `ConcurrencyConflictError` si la versión cambió. */
  save(flow: MarketingFlow, expectedVersion: number): Promise<void>;
}

export interface CampaignRepository {
  findById(id: string): Promise<MarketingCampaign | null>;
  /** Crea la campaña y su plantilla `campaign_<código>` con la primera versión. `false` si el código ya existe. */
  create(campaign: MarketingCampaign, staffId: string): Promise<boolean>;
  /** Guarda; si el contenido cambió, agrega y activa una versión nueva de su plantilla. */
  save(campaign: MarketingCampaign, expectedVersion: number, staffId: string): Promise<void>;
}

export type PromotionCheck = 'ok' | 'not_found' | 'not_coupon' | 'managed';

/** Lo que el flujo o la campaña referencia en otros módulos. */
export interface MarketingReferences {
  /** Categoría de cada plantilla que existe (las que no, no vienen). */
  templateCategories(codes: readonly string[]): Promise<Map<string, 'transactional' | 'marketing'>>;
  /** La promoción del cupón de un paso: por cupón y no administrada por el sistema. */
  checkPromotion(id: string): Promise<PromotionCheck>;
  segmentExists(id: string): Promise<boolean>;
}

// ─── Ejecución de los flujos ──────────────────────────────────────────────────

export interface ActiveFlow {
  readonly id: string;
  readonly code: string;
  readonly trigger: FlowTrigger;
  readonly segmentId: string | null;
  readonly inactivityDays: number | null;
  readonly activatedAt: Date;
  readonly firstDelayMinutes: number;
}

export interface DueEnrollment {
  readonly id: string;
  readonly flowId: string;
  readonly flowCode: string;
  readonly trigger: FlowTrigger;
  readonly flowActive: boolean;
  readonly topic: MarketingTopic;
  readonly customerId: string | null;
  readonly email: string;
  readonly contextType: string | null;
  readonly contextId: string | null;
  /** Pasos ya enviados (0 = ninguno). */
  readonly currentStep: number;
  readonly enrolledAt: Date;
  readonly steps: readonly FlowStep[];
}

export type EnrollmentPatch =
  | { readonly kind: 'advanced'; readonly currentStep: number; readonly nextRunAt: Date }
  | { readonly kind: 'completed'; readonly currentStep: number; readonly at: Date }
  | { readonly kind: 'exited'; readonly reason: FlowExitReason; readonly at: Date }
  | { readonly kind: 'postponed'; readonly nextRunAt: Date };

export interface CartLineSummary {
  readonly title: string;
  readonly details: string;
  readonly quantity: number;
}

export interface FlowRuntime {
  activeFlows(): Promise<ActiveFlow[]>;
  /** Inscribe a quien cumple el disparador y aún no está (una vez por carrito, pedido o periodo). */
  enroll(flow: ActiveFlow, now: Date, limit: number): Promise<number>;
  /**
   * Inscripciones con el paso vencido, de mayor a menor prioridad del flujo, tomadas hasta
   * `leaseUntil` (dos corridas a la vez no envían dos veces).
   */
  due(now: Date, limit: number, leaseUntil: Date): Promise<DueEnrollment[]>;
  exitFacts(enrollment: DueEnrollment): Promise<ExitFacts>;
  advance(enrollmentId: string, patch: EnrollmentPatch): Promise<void>;
  cartLines(cartId: string): Promise<CartLineSummary[]>;
  orderNumber(orderId: string): Promise<string | null>;
}

export interface RecipientProfile {
  readonly customerId: string;
  readonly email: string;
  readonly firstName: string;
  readonly facts: RecipientFacts;
}

export interface Audience {
  /** `null` si el cliente no existe o está anonimizado. */
  recipient(customerId: string, topic: MarketingTopic, now: Date): Promise<RecipientProfile | null>;
}

export interface IssuedCoupon {
  readonly code: string;
  readonly description: string;
  readonly expiresAt: Date;
}

export interface FlowCoupons {
  /**
   * Crea (o devuelve, si ya existe) el código personal en la promoción. `null` si la promoción ya
   * no está activa, no es por cupón o venció.
   */
  issue(input: {
    readonly promotionId: string;
    readonly customerId: string;
    readonly code: string;
    readonly validDays: number;
    readonly now: Date;
  }): Promise<IssuedCoupon | null>;
}

export interface MarketingCrypto {
  /** SHA-256 de una semilla (código del cupón de un paso). */
  digest(seed: string): Uint8Array;
  /** Token firmado (con el id del cliente, no su correo) para la baja en un clic; `null` sin secreto. */
  unsubscribeToken(customerId: string): string | null;
  /** El cliente del token, o `null` si es inválido. */
  verifyUnsubscribe(token: string): string | null;
}

// ─── Campañas en envío ────────────────────────────────────────────────────────

export interface SendingCampaign {
  readonly id: string;
  readonly code: string;
  readonly topic: MarketingTopic;
}

export interface CampaignRecipient {
  readonly customerId: string;
  readonly email: string;
}

export interface CampaignRuntime {
  /** Programadas cuya hora llegó: fija los destinatarios y pasa a `sending`. Devuelve cuántas. */
  startDue(now: Date): Promise<number>;
  sending(): Promise<SendingCampaign[]>;
  pending(campaignId: string, limit: number): Promise<CampaignRecipient[]>;
  mark(
    campaignId: string,
    customerId: string,
    outcome: {
      readonly status: 'sent' | 'skipped';
      readonly reason: string | null;
      readonly logId: string | null;
    },
    now: Date,
  ): Promise<void>;
  /** Sin pendientes → `sent`. */
  finishIfDone(campaignId: string, now: Date): Promise<boolean>;
}

// ─── Preferencias y baja ──────────────────────────────────────────────────────

export interface PreferencesView {
  readonly marketingConsent: boolean;
  readonly consentUpdatedAt: Date | null;
  readonly topics: Readonly<Record<PreferenceTopic, boolean>>;
}

export interface PreferenceStore {
  get(customerId: string): Promise<PreferencesView | null>;
  setTopics(customerId: string, topics: Partial<Record<PreferenceTopic, boolean>>): Promise<void>;
  /**
   * Retira el consentimiento de marketing del cliente (un hecho nuevo en `consents`, canal
   * `unsubscribe_link`) y lo saca de los flujos. `null` si la cuenta no existe o se anonimizó.
   */
  unsubscribe(
    customerId: string,
    now: Date,
    meta: { readonly ip: string | null; readonly userAgent: string | null },
  ): Promise<{ readonly email: string; readonly alreadyUnsubscribed: boolean } | null>;
  /** Correo y si recibe marketing hoy (para la página de baja); `null` sin cuenta. */
  subscription(customerId: string): Promise<{ readonly email: string; readonly subscribed: boolean } | null>;
}

// ─── Avisos pedidos por el cliente ────────────────────────────────────────────

export type AlertKind = 'back_in_stock' | 'price_drop';

export interface VariantOffer {
  readonly variantId: string;
  readonly productTitle: string;
  readonly details: string;
  readonly slug: string;
  /** Precio vigente con IGV, o `null` sin precio. */
  readonly priceCents: number | null;
  readonly purchasable: boolean;
}

export interface AlertSubscription {
  readonly id: string;
  readonly kind: AlertKind;
  readonly variantId: string;
  readonly productTitle: string;
  readonly details: string;
  readonly slug: string;
  readonly priceAtSubscriptionCents: number | null;
  readonly thresholdCents: number | null;
  readonly createdAt: Date;
  readonly notifiedAt: Date | null;
}

export interface DueAlert {
  readonly id: string;
  readonly kind: AlertKind;
  readonly email: string;
  readonly customerId: string | null;
  readonly offer: VariantOffer;
  readonly priceAtSubscriptionCents: number | null;
}

export type SubscribeOutcome = 'created' | 'exists' | 'limit';

export interface AlertSubscriptions {
  /** Variante a la venta en una ficha publicada; `null` si no existe o no se muestra. */
  variantOffer(variantId: string): Promise<VariantOffer | null>;
  subscribe(input: {
    readonly id: string;
    readonly kind: AlertKind;
    readonly variantId: string;
    readonly customerId: string | null;
    readonly email: string;
    readonly priceAtSubscriptionCents: number | null;
    readonly thresholdCents: number | null;
    readonly now: Date;
  }): Promise<SubscribeOutcome>;
  /** Correo de la cuenta activa, o `null`. */
  customerEmail(customerId: string): Promise<string | null>;
  mine(customerId: string): Promise<AlertSubscription[]>;
  remove(customerId: string, kind: AlertKind, id: string): Promise<boolean>;
  /** Pendientes que ya se cumplen: con stock (y precio) o con el precio bajo. */
  due(kind: AlertKind, limit: number): Promise<DueAlert[]>;
  markNotified(kind: AlertKind, id: string, now: Date): Promise<void>;
}

// ─── Consultas del backoffice ─────────────────────────────────────────────────

export interface SendStats {
  readonly sent: number;
  readonly delivered: number;
  readonly opened: number;
  readonly clicked: number;
  readonly bounced: number;
  readonly complained: number;
  readonly suppressed: number;
  readonly failed: number;
  /** Pedidos pagados por los destinatarios hasta 5 días después de un envío. */
  readonly attributedOrders: number;
  readonly attributedRevenueCents: number;
}

export interface FlowSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly trigger: FlowTrigger;
  readonly priority: number;
  readonly topic: MarketingTopic;
  readonly segmentId: string | null;
  readonly inactivityDays: number | null;
  readonly isActive: boolean;
  readonly activatedAt: Date | null;
  readonly version: number;
  readonly steps: readonly FlowStep[];
  readonly enrollments: { readonly active: number; readonly completed: number; readonly exited: number };
  readonly updatedAt: Date;
}

export interface FlowDetail extends FlowSummary {
  readonly exitReasons: Readonly<Record<string, number>>;
  readonly stats: SendStats;
}

export interface CampaignSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly topic: MarketingTopic;
  readonly segmentId: string | null;
  readonly segmentName: string | null;
  readonly status: CampaignStatus;
  readonly scheduledAt: Date | null;
  readonly startedAt: Date | null;
  readonly sentAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly recipientsCount: number;
  readonly version: number;
  readonly updatedAt: Date;
}

export interface CampaignDetail extends CampaignSummary {
  readonly content: { readonly subject: string; readonly bodyHtml: string; readonly bodyText: string };
  readonly templateCode: string;
  readonly recipients: { readonly pending: number; readonly sent: number; readonly skipped: number };
  readonly skipReasons: Readonly<Record<string, number>>;
  readonly stats: SendStats;
}

export interface CampaignFilter {
  readonly status: CampaignStatus | null;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface MarketingQueries {
  listFlows(): Promise<FlowSummary[]>;
  flowDetail(id: string): Promise<FlowDetail | null>;
  listCampaigns(
    filter: CampaignFilter,
  ): Promise<{ readonly items: CampaignSummary[]; readonly total: number }>;
  campaignDetail(id: string): Promise<CampaignDetail | null>;
  /** Cuántos recibirían hoy una campaña de ese segmento y tema (consentimiento, tema, supresión). */
  audienceSize(segmentId: string | null, topic: MarketingTopic): Promise<number>;
}

export const MARKETING_SETTINGS = Symbol('MarketingSettingsStore');
export const FLOW_REPOSITORY = Symbol('FlowRepository');
export const CAMPAIGN_REPOSITORY = Symbol('CampaignRepository');
export const MARKETING_REFERENCES = Symbol('MarketingReferences');
export const FLOW_RUNTIME = Symbol('FlowRuntime');
export const AUDIENCE = Symbol('Audience');
export const FLOW_COUPONS = Symbol('FlowCoupons');
export const MARKETING_CRYPTO = Symbol('MarketingCrypto');
export const CAMPAIGN_RUNTIME = Symbol('CampaignRuntime');
export const PREFERENCE_STORE = Symbol('PreferenceStore');
export const ALERT_SUBSCRIPTIONS = Symbol('AlertSubscriptions');
export const MARKETING_QUERIES = Symbol('MarketingQueries');

export interface MarketingLinks {
  /** Base de los enlaces (`STOREFRONT_URL`): carrito, preferencias y la página de baja. */
  readonly storefrontUrl: string;
}

export const MARKETING_LINKS = Symbol('MarketingLinks');
