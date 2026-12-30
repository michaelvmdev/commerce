import type { SelectablePolicy } from '@commerce/contracts';

import type { OutboxMessage } from '../../../shared/application/outbox';
import type { CouponCodeRecord, CouponKind, Shopper } from '../domain/eligibility';
import type {
  EffectiveStatus,
  Promotion,
  PromotionClass,
  PromotionProps,
  PromotionTrigger,
} from '../domain/promotion';
import type { PromotionTermsRef } from '../domain/public-promotion';

/** Persistencia del agregado `Promotion` (concurrencia optimista con `version`). */
export interface PromotionRepository {
  findById(id: string): Promise<Promotion | null>;
  /**
   * Alta (`expectedVersion` null) o reemplazo con la versión leída (si cambió:
   * `ConcurrencyConflictError`). `code_taken` si el código interno ya existe.
   */
  save(
    promotion: Promotion,
    expectedVersion: number | null,
    outbox?: readonly OutboxMessage[],
  ): Promise<'saved' | 'code_taken'>;
  /** La promoción cuya última solicitud de aprobación es `requestId`. */
  findByApprovalRequest(requestId: string): Promise<Promotion | null>;
}

/**
 * Políticas de aprobación de promociones: copia local de las del ERP (`ApprovalPoliciesChanged`),
 * para decidir al activar si hay que pedir aprobación sin llamar al ERP.
 */
export interface PromotionApprovalPolicies {
  current(): Promise<SelectablePolicy[]>;
  /** Reemplaza la copia; `false` si `version` no es más nueva que la guardada. */
  replace(policies: readonly SelectablePolicy[], version: number): Promise<boolean>;
}

export const PROMOTION_APPROVAL_POLICIES = Symbol('PromotionApprovalPolicies');

export interface NewCouponCode {
  readonly couponId: string;
  readonly codeId: string;
  readonly promotionId: string;
  readonly kind: CouponKind;
  readonly code: string;
  readonly customerId: string | null;
  readonly usageLimitPerCode: number | null;
  readonly expiresAt: Date | null;
}

/** Códigos de cupón (un cupón con un código por alta; los lotes de únicos llegarán después). */
export interface CouponCodeRepository {
  /** `code_taken` si el código ya existe (único global). */
  create(code: NewCouponCode): Promise<'created' | 'code_taken'>;
  /** false si el código no es de esa promoción. */
  setActive(promotionId: string, codeId: string, isActive: boolean): Promise<boolean>;
}

/** Datos del producto que usan los filtros de las promociones. */
export interface ProductFacts {
  /** Categorías asignadas **y sus ancestros**. */
  readonly categoryIds: readonly string[];
  readonly brandId: string | null;
  readonly tags: readonly string[];
}

/** Cliente con cuenta, o invitado identificado solo por el correo que da en el checkout. */
export interface ShopperIdentity {
  readonly customerId: string | null;
  readonly email: string | null;
}

export interface PromotionSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly promotionClass: PromotionClass;
  readonly trigger: PromotionTrigger;
  readonly status: EffectiveStatus;
  readonly priority: number;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly usedCount: number;
  readonly version: number;
}

export interface CouponCodeView {
  readonly id: string;
  readonly code: string;
  readonly kind: CouponKind;
  readonly customerId: string | null;
  readonly usageLimitPerCode: number | null;
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly isActive: boolean;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
}

export interface PromotionListFilter {
  readonly text: string | null;
  /** Estado guardado (los derivados `scheduled`/`expired` se ven en cada fila). */
  readonly status: PromotionProps['status'] | null;
  readonly page: number;
  readonly pageSize: number;
}

/** Lecturas del motor y del backoffice. */
export interface PromotionQueries {
  /** Automáticas en estado `active` cuya vigencia incluye `now`. */
  activeAutomatic(now: Date): Promise<PromotionProps[]>;
  /** Códigos existentes (normalizados) con su promoción. */
  couponCodes(codes: readonly string[]): Promise<{ code: CouponCodeRecord; promotion: PromotionProps }[]>;
  /**
   * Pedidos pagados y canjes (reservados o confirmados) por promoción: del cliente o, para un
   * invitado en el checkout, de su correo (doc 03 §4.3).
   */
  shopper(who: ShopperIdentity, promotionIds: readonly string[]): Promise<Shopper>;
  productFacts(productIds: readonly string[]): Promise<Map<string, ProductFacts>>;
  list(filter: PromotionListFilter, now: Date): Promise<{ items: PromotionSummary[]; total: number }>;
  couponCodesOf(promotionId: string): Promise<CouponCodeView[]>;
  /** ¿Existe y está publicada esa versión de un texto legal (T&C de la promoción)? */
  publishedTermsExist(termsVersionId: string): Promise<boolean>;
  customerExists(customerId: string): Promise<boolean>;
  /** Los ids que no son segmentos (para la elegibilidad por segmento). */
  missingSegments(segmentIds: readonly string[]): Promise<string[]>;
}

/** Una promoción con la versión publicada de sus T&C (null si no tiene). */
export interface PublicPromotionRecord {
  readonly promotion: PromotionProps;
  readonly terms: PromotionTermsRef | null;
}

/** Lecturas de la tienda (`/promociones`): la aplicación decide qué se anuncia y qué se muestra. */
export interface StorePromotionQueries {
  /** Automáticas en estado `active` cuya vigencia incluye `now`. */
  activeAutomaticWithTerms(now: Date): Promise<PublicPromotionRecord[]>;
  publicRecord(promotionId: string): Promise<PublicPromotionRecord | null>;
}

export const PROMOTION_REPOSITORY = Symbol('PromotionRepository');
export const COUPON_CODE_REPOSITORY = Symbol('CouponCodeRepository');
export const PROMOTION_QUERIES = Symbol('PromotionQueries');
export const STORE_PROMOTION_QUERIES = Symbol('StorePromotionQueries');
