import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Promoción (doc 03): regla declarativa — a quién, cuándo, con qué condiciones y qué beneficio —
 * que evalúa el motor (`promotion-engine.ts`; las de envío, `shipping-promotions.ts`). Clases
 * `product`, `order` y `shipping`, disparo automático o por cupón. Regalos y packs vendrán después.
 */

export type PromotionClass = 'product' | 'order' | 'shipping';
export type PromotionTrigger = 'automatic' | 'coupon';
/**
 * Estado guardado; `scheduled`/`expired` se derivan de la vigencia (`effectiveStatus`).
 * `pending_approval`: se pidió activarla y espera la decisión del ERP (`approvals`, doc 17 §3.7).
 */
export type PromotionStatus = 'draft' | 'pending_approval' | 'active' | 'paused' | 'archived';
export type EffectiveStatus = PromotionStatus | 'scheduled' | 'expired';

export type PromotionAction =
  | { readonly type: 'percentage_off'; readonly percent: number }
  | { readonly type: 'amount_off_each'; readonly amountCents: number }
  | { readonly type: 'fixed_price'; readonly priceCents: number }
  | { readonly type: 'buy_x_get_y'; readonly buy: number; readonly get: number; readonly getPercent: number }
  | { readonly type: 'percentage_off_order'; readonly percent: number }
  | { readonly type: 'amount_off_order'; readonly amountCents: number }
  | { readonly type: 'tiered_order'; readonly tiers: readonly OrderTier[] }
  /** Envío gratis; `methodCodes` vacío = cualquier método (si no, solo esos: `standard`…). */
  | { readonly type: 'free_shipping'; readonly methodCodes: readonly string[] }
  | {
      readonly type: 'amount_off_shipping';
      readonly amountCents: number;
      readonly methodCodes: readonly string[];
    };

/** Escalón de pedido: desde `minSubtotalCents`, un monto fijo o un porcentaje (todos del mismo tipo). */
export interface OrderTier {
  readonly minSubtotalCents: number;
  readonly amountCents: number | null;
  readonly percent: number | null;
}

export type PromotionCondition =
  | { readonly type: 'min_subtotal'; readonly amountCents: number }
  | { readonly type: 'min_quantity'; readonly quantity: number };

export type TargetRole = 'apply' | 'buy' | 'get';
export type TargetKind = 'product' | 'variant' | 'category' | 'brand' | 'tag';

/** Filtro de productos: incluir o excluir por producto, variante, categoría (con subcategorías), marca o etiqueta. */
export interface PromotionTarget {
  readonly role: TargetRole;
  readonly kind: TargetKind;
  readonly refId: string;
  readonly exclude: boolean;
}

export interface PromotionEligibility {
  /** Solo clientes con cuenta. */
  readonly requiresAccount: boolean;
  /** Solo la primera compra pagada del cliente (implica cuenta). */
  readonly firstOrderOnly: boolean;
  /** Lista cerrada de clientes (vacía = todos). */
  readonly customerIds: readonly string[];
  /** Solo envíos a estos prefijos de Ubigeo (vacío = a todo el país). Solo promociones de envío. */
  readonly ubigeoPrefixes: readonly string[];
  /** Solo miembros de alguno de estos segmentos activos (vacío u omitido = todos; implica cuenta). */
  readonly segmentIds?: readonly string[];
}

export interface PromotionDefinition {
  /** Código interno único (MAYÚSCULAS): `CYBER-POLOS-2026`. */
  readonly code: string;
  readonly name: string;
  /** Nombre que ve el cliente en el carrito. */
  readonly publicName: string;
  readonly description: string | null;
  readonly promotionClass: PromotionClass;
  readonly trigger: PromotionTrigger;
  /** Orden de evaluación (mayor primero); a igual prioridad, la de mayor beneficio. */
  readonly priority: number;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly exclusive: boolean;
  readonly stopFurtherRules: boolean;
  readonly combinesWithProduct: boolean;
  readonly combinesWithOrder: boolean;
  readonly usageLimitTotal: number | null;
  readonly usageLimitPerCustomer: number | null;
  readonly maxApplicationsPerOrder: number | null;
  readonly maxDiscountCents: number | null;
  readonly budgetCents: number | null;
  /** DL 1044: unidades mínimas disponibles que se anuncian con la promoción. */
  readonly minimumUnitsAvailable: number | null;
  /** Versión publicada de sus términos y condiciones (módulo `content`). */
  readonly termsVersionId: string | null;
  /** No aplicar a productos ya rebajados (con precio tachado). */
  readonly excludeDiscountedItems: boolean;
  readonly conditionLogic: 'all' | 'any';
  readonly conditions: readonly PromotionCondition[];
  readonly action: PromotionAction;
  readonly targets: readonly PromotionTarget[];
  readonly eligibility: PromotionEligibility;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

/**
 * Última solicitud de aprobación (motor `approvals` del ERP). Vale para la definición vigente:
 * editar la promoción la descarta y hay que aprobarla de nuevo.
 */
export interface PromotionApproval {
  readonly requestId: string;
  readonly status: ApprovalStatus;
  /** Comentario de quien decidió (obligatorio al rechazar) o motivo del retiro. */
  readonly comment: string | null;
  /** Nombre de quien decidió (null si fue automática o se retiró). */
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
}

/** ¿Pide aprobación? Lo decide la aplicación con las políticas sincronizadas del ERP. */
export type ApprovalGate =
  { readonly required: false } | { readonly required: true; readonly requestId: string };

export type ApprovalOutcome = 'approved' | 'rejected' | 'cancelled';

/** Qué hizo la decisión: `stale` si no corresponde a la solicitud pendiente (repetida o reemplazada). */
export type DecisionEffect = 'activated' | 'approved_but_ended' | 'returned_to_draft' | 'stale';

export interface PromotionProps extends PromotionDefinition {
  readonly id: string;
  readonly status: PromotionStatus;
  readonly approval: PromotionApproval | null;
  /** Contadores de canjes (los mueve el checkout): usados, reservados y presupuesto consumido. */
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly budgetUsedCents: number;
  readonly createdByStaffId: string | null;
  /** Promoción del sistema (`loyalty`: canje de puntos): el backoffice no la edita. */
  readonly managedBy?: string | null;
  readonly version: number;
}

export const PROMOTION_LIMITS = {
  code: 60,
  name: 160,
  description: 2_000,
  priority: 1_000,
  conditions: 5,
  targets: 200,
  customers: 500,
  tiers: 10,
  bxgyGroup: 20,
  methodCodes: 20,
  ubigeoPrefixes: 200,
  segments: 20,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]*$/;
const PRODUCT_ACTIONS = new Set(['percentage_off', 'amount_off_each', 'fixed_price', 'buy_x_get_y']);
const SHIPPING_ACTIONS = new Set(['free_shipping', 'amount_off_shipping']);
const METHOD_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;

const classOf = (action: PromotionAction): PromotionClass =>
  PRODUCT_ACTIONS.has(action.type) ? 'product' : SHIPPING_ACTIONS.has(action.type) ? 'shipping' : 'order';

/** Prefijo de Ubigeo: departamento (2), provincia (4) o distrito (6), sin «00» intermedios. */
export function isUbigeoPrefix(prefix: string): boolean {
  if (!/^\d{2}(\d{2}){0,2}$/.test(prefix)) return false;
  const department = Number(prefix.slice(0, 2));
  return department >= 1 && department <= 25 && !/^(\d{2})*00/.test(prefix.slice(2));
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const positiveInt = (value: number | null) => value === null || (Number.isSafeInteger(value) && value > 0);
const percent = (value: number) => Number.isInteger(value) && value >= 1 && value <= 100;
const cents = (value: number, allowZero = false) =>
  Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0);

/** Normaliza y valida una definición completa (alta o reemplazo). */
export function validateDefinition(input: PromotionDefinition): Result<PromotionDefinition, DomainError> {
  const code = input.code.trim().toUpperCase();
  if (code.length < 2 || code.length > PROMOTION_LIMITS.code || !CODE_PATTERN.test(code)) {
    return invalid(
      'promotions.invalid_code',
      'El código interno usa letras, números, guion o guion bajo (2–60)',
      {
        field: 'code',
      },
    );
  }
  const name = input.name.trim();
  const publicName = input.publicName.trim();
  if (name.length === 0 || name.length > PROMOTION_LIMITS.name) {
    return invalid('promotions.invalid_name', 'El nombre es obligatorio (máx. 160)', { field: 'name' });
  }
  if (publicName.length === 0 || publicName.length > PROMOTION_LIMITS.name) {
    return invalid('promotions.invalid_name', 'El nombre público es obligatorio (máx. 160)', {
      field: 'publicName',
    });
  }
  const description = input.description?.trim() || null;
  if (description !== null && description.length > PROMOTION_LIMITS.description) {
    return invalid('promotions.invalid_description', 'La descripción admite hasta 2 000 caracteres');
  }
  if (!Number.isInteger(input.priority) || Math.abs(input.priority) > PROMOTION_LIMITS.priority) {
    return invalid('promotions.invalid_priority', 'La prioridad va de -1000 a 1000');
  }
  if (input.endsAt !== null && input.endsAt <= input.startsAt) {
    return invalid('promotions.invalid_dates', 'La fecha de fin debe ser posterior al inicio');
  }
  const limits = {
    usageLimitTotal: input.usageLimitTotal,
    usageLimitPerCustomer: input.usageLimitPerCustomer,
    maxApplicationsPerOrder: input.maxApplicationsPerOrder,
    maxDiscountCents: input.maxDiscountCents,
    budgetCents: input.budgetCents,
    minimumUnitsAvailable: input.minimumUnitsAvailable,
  };
  for (const [field, value] of Object.entries(limits)) {
    if (!positiveInt(value)) {
      return invalid('promotions.invalid_limit', 'Los límites deben ser enteros positivos', { field });
    }
  }

  const action = validateAction(input.action, input.promotionClass);
  if (!action.ok) return action;
  const conditions = validateConditions(input.conditions);
  if (!conditions.ok) return conditions;
  if (input.promotionClass === 'shipping' && input.targets.length > 0) {
    return invalid('promotions.invalid_target', 'Las promociones de envío no llevan filtros de productos');
  }
  const targets = validateTargets(input.targets, action.value);
  if (!targets.ok) return targets;

  const customerIds = [...new Set(input.eligibility.customerIds)];
  if (customerIds.length > PROMOTION_LIMITS.customers) {
    return invalid('promotions.too_many_customers', 'Hasta 500 clientes por promoción');
  }
  const ubigeoPrefixes = [...new Set(input.eligibility.ubigeoPrefixes.map((prefix) => prefix.trim()))].sort();
  if (ubigeoPrefixes.length > 0 && input.promotionClass !== 'shipping') {
    return invalid(
      'promotions.invalid_eligibility',
      'La restricción por destino (Ubigeo) es solo para promociones de envío',
    );
  }
  if (ubigeoPrefixes.length > PROMOTION_LIMITS.ubigeoPrefixes || !ubigeoPrefixes.every(isUbigeoPrefix)) {
    return invalid(
      'promotions.invalid_eligibility',
      'Hasta 200 prefijos de Ubigeo de 2 (departamento), 4 (provincia) o 6 dígitos (distrito)',
    );
  }

  const segmentIds = [
    ...new Set((input.eligibility.segmentIds ?? []).map((id) => id.trim().toLowerCase())),
  ].sort();
  if (segmentIds.length > PROMOTION_LIMITS.segments || !segmentIds.every((id) => UUID.test(id))) {
    return invalid(
      'promotions.invalid_eligibility',
      `Hasta ${PROMOTION_LIMITS.segments} segmentos de clientes (por id)`,
    );
  }

  return ok({
    ...input,
    code,
    name,
    publicName,
    description,
    action: action.value,
    conditions: conditions.value,
    targets: targets.value,
    eligibility: {
      firstOrderOnly: input.eligibility.firstOrderOnly,
      // La primera compra, la lista de clientes y los segmentos solo se pueden verificar con cuenta.
      requiresAccount:
        input.eligibility.requiresAccount ||
        input.eligibility.firstOrderOnly ||
        customerIds.length > 0 ||
        segmentIds.length > 0,
      customerIds,
      ubigeoPrefixes,
      segmentIds,
    },
  });
}

function validateAction(
  action: PromotionAction,
  promotionClass: PromotionClass,
): Result<PromotionAction, DomainError> {
  if (classOf(action) !== promotionClass) {
    return invalid(
      'promotions.action_class_mismatch',
      `La acción ${action.type} no corresponde a la clase ${promotionClass}`,
    );
  }
  switch (action.type) {
    case 'percentage_off':
    case 'percentage_off_order':
      return percent(action.percent)
        ? ok(action)
        : invalid('promotions.invalid_action', 'El porcentaje va de 1 a 100');
    case 'amount_off_each':
    case 'amount_off_order':
      return cents(action.amountCents)
        ? ok(action)
        : invalid('promotions.invalid_action', 'El monto debe ser mayor a 0');
    case 'fixed_price':
      return cents(action.priceCents, true)
        ? ok(action)
        : invalid('promotions.invalid_action', 'El precio fijo no puede ser negativo');
    case 'buy_x_get_y': {
      const valid =
        Number.isInteger(action.buy) &&
        Number.isInteger(action.get) &&
        action.buy >= 1 &&
        action.get >= 1 &&
        action.buy + action.get <= PROMOTION_LIMITS.bxgyGroup &&
        percent(action.getPercent);
      return valid
        ? ok(action)
        : invalid(
            'promotions.invalid_action',
            'Compra X lleva Y: buy y get ≥ 1 (grupo de hasta 20) y 1–100 %',
          );
    }
    case 'tiered_order':
      return validateTiers(action.tiers).ok ? ok(action) : invalidTiers();
    case 'free_shipping':
    case 'amount_off_shipping': {
      const methodCodes = [...new Set(action.methodCodes.map((code) => code.trim().toLowerCase()))].sort();
      if (
        methodCodes.length > PROMOTION_LIMITS.methodCodes ||
        !methodCodes.every((c) => METHOD_CODE_PATTERN.test(c))
      ) {
        return invalid('promotions.invalid_action', 'Hasta 20 códigos de método de envío (p. ej. standard)');
      }
      if (action.type === 'amount_off_shipping' && !cents(action.amountCents)) {
        return invalid('promotions.invalid_action', 'El descuento en el envío debe ser un monto positivo');
      }
      return ok({ ...action, methodCodes });
    }
  }
}

const invalidTiers = () =>
  invalid(
    'promotions.invalid_action',
    'Escalones: de 1 a 10, mínimos crecientes y todos con monto o todos con porcentaje',
  );

function validateTiers(tiers: readonly OrderTier[]): Result<void, DomainError> {
  if (tiers.length === 0 || tiers.length > PROMOTION_LIMITS.tiers) return invalidTiers();
  const byAmount = tiers[0]!.amountCents !== null;
  let previous = -1;
  for (const tier of tiers) {
    const kindOk = byAmount
      ? tier.amountCents !== null && tier.percent === null && cents(tier.amountCents)
      : tier.percent !== null && tier.amountCents === null && percent(tier.percent);
    if (!kindOk || !cents(tier.minSubtotalCents) || tier.minSubtotalCents <= previous) return invalidTiers();
    previous = tier.minSubtotalCents;
  }
  return ok(undefined);
}

function validateConditions(
  conditions: readonly PromotionCondition[],
): Result<readonly PromotionCondition[], DomainError> {
  if (conditions.length > PROMOTION_LIMITS.conditions) {
    return invalid('promotions.invalid_condition', 'Hasta 5 condiciones por promoción');
  }
  for (const condition of conditions) {
    const valid =
      condition.type === 'min_subtotal' ? cents(condition.amountCents) : positiveInt(condition.quantity);
    if (!valid)
      return invalid('promotions.invalid_condition', 'Las condiciones exigen montos y cantidades positivos');
  }
  return ok(conditions);
}

function validateTargets(
  targets: readonly PromotionTarget[],
  action: PromotionAction,
): Result<readonly PromotionTarget[], DomainError> {
  if (targets.length > PROMOTION_LIMITS.targets) {
    return invalid('promotions.invalid_target', 'Hasta 200 filtros de productos por promoción');
  }
  const normalized: PromotionTarget[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    if (target.role !== 'apply' && action.type !== 'buy_x_get_y') {
      return invalid(
        'promotions.invalid_target',
        'Los conjuntos «compra» y «lleva» son solo para compra X lleva Y',
      );
    }
    const refId = target.kind === 'tag' ? target.refId.trim().toLowerCase() : target.refId.trim();
    if (refId.length === 0 || refId.length > 120) {
      return invalid('promotions.invalid_target', 'Cada filtro necesita su referencia (máx. 120)');
    }
    const key = `${target.role}:${target.kind}:${refId}:${target.exclude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ ...target, refId });
  }
  return ok(normalized);
}

const notEditable = () =>
  DomainError.conflict('promotions.not_editable', 'Solo se edita una promoción en borrador o pausada');

export class Promotion extends AggregateRoot {
  private constructor(private props: PromotionProps) {
    super(props.id);
  }

  static create(input: {
    id: string;
    definition: PromotionDefinition;
    staffId: string;
  }): Result<Promotion, DomainError> {
    const definition = validateDefinition(input.definition);
    if (!definition.ok) return definition;
    return ok(
      new Promotion({
        ...definition.value,
        id: input.id,
        status: 'draft',
        approval: null,
        usedCount: 0,
        reservedCount: 0,
        budgetUsedCents: 0,
        createdByStaffId: input.staffId,
        version: 0,
      }),
    );
  }

  static restore(props: PromotionProps): Promotion {
    return new Promotion(props);
  }

  get code(): string {
    return this.props.code;
  }
  get status(): PromotionStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get termsVersionId(): string | null {
    return this.props.termsVersionId;
  }
  get approval(): PromotionApproval | null {
    return this.props.approval;
  }

  snapshot(): PromotionProps {
    return this.props;
  }

  /** Reemplaza la definición (borrador o pausada: una activa se pausa antes de cambiar sus reglas). */
  update(definition: PromotionDefinition): Result<void, DomainError> {
    if (this.props.status !== 'draft' && this.props.status !== 'paused') return err(notEditable());
    if (definition.trigger !== this.props.trigger) {
      return err(
        DomainError.businessRule(
          'promotions.trigger_locked',
          'No se cambia entre automática y por cupón: crea otra promoción',
        ),
      );
    }
    const validated = validateDefinition(definition);
    if (!validated.ok) return validated;
    const { usedCount, reservedCount, budgetUsedCents } = this.props;
    const { usageLimitTotal, budgetCents } = validated.value;
    if (
      (usageLimitTotal !== null && usageLimitTotal < usedCount + reservedCount) ||
      (budgetCents !== null && budgetCents < budgetUsedCents)
    ) {
      return err(
        DomainError.businessRule(
          'promotions.limit_below_usage',
          'El límite de usos o el presupuesto no puede quedar por debajo de lo ya usado',
          { used: usedCount + reservedCount, budgetUsedCents },
        ),
      );
    }
    // Lo aprobado (o rechazado) era otra definición: la próxima activación se evalúa de nuevo.
    this.props = { ...this.props, ...validated.value, approval: null };
    return ok(undefined);
  }

  /**
   * Activa (o reanuda). Toda promoción es temporal: exige fecha de fin futura (DL 1044); las
   * automáticas se anuncian en la tienda, así que además exigen términos y condiciones.
   */
  activate(now: Date, gate: ApprovalGate = { required: false }): Result<PromotionStatus, DomainError> {
    if (this.props.status === 'active') return ok('active');
    if (this.props.status === 'archived') {
      return err(DomainError.conflict('promotions.archived', 'Una promoción archivada no se reactiva'));
    }
    if (this.props.status === 'pending_approval') {
      return err(
        DomainError.conflict(
          'promotions.approval_pending',
          'La promoción espera aprobación; retira la solicitud para cambiarla',
        ),
      );
    }
    const missing: string[] = [];
    if (this.props.endsAt === null) missing.push('ends_at');
    if (this.props.trigger === 'automatic' && this.props.termsVersionId === null) missing.push('terms');
    if (missing.length > 0) {
      return err(
        DomainError.businessRule(
          'promotions.activation_requirements',
          'Para activar se necesita fecha de fin y, si es automática, términos y condiciones',
          { missing },
        ),
      );
    }
    if (this.props.endsAt! <= now) {
      return err(DomainError.businessRule('promotions.already_ended', 'La fecha de fin ya pasó'));
    }
    if (gate.required && this.props.approval?.status !== 'approved') {
      this.props = {
        ...this.props,
        status: 'pending_approval',
        approval: {
          requestId: gate.requestId,
          status: 'pending',
          comment: null,
          decidedBy: null,
          decidedAt: null,
        },
      };
      return ok('pending_approval');
    }
    this.props = { ...this.props, status: 'active' };
    return ok('active');
  }

  /** Retira la solicitud pendiente y vuelve a borrador. Devuelve el id de la solicitud retirada. */
  withdrawApproval(reason: string | null): Result<string, DomainError> {
    const approval = this.props.approval;
    if (this.props.status !== 'pending_approval' || approval === null) {
      return err(DomainError.conflict('promotions.no_pending_approval', 'La promoción no espera aprobación'));
    }
    this.props = {
      ...this.props,
      status: 'draft',
      approval: { ...approval, status: 'withdrawn', comment: reason, decidedBy: null, decidedAt: null },
    };
    return ok(approval.requestId);
  }

  /**
   * Aplica la decisión del ERP sobre la solicitud pendiente. Aprobada: se activa, salvo que la
   * fecha de fin ya haya pasado (queda en borrador, aprobada, para corregirla). Rechazada o
   * cancelada: vuelve a borrador con el comentario.
   */
  applyApprovalDecision(decision: {
    requestId: string;
    outcome: ApprovalOutcome;
    decidedBy: string | null;
    comment: string | null;
    decidedAt: Date;
    now: Date;
  }): DecisionEffect {
    const approval = this.props.approval;
    if (
      this.props.status !== 'pending_approval' ||
      approval?.requestId !== decision.requestId ||
      approval.status !== 'pending'
    ) {
      return 'stale';
    }
    const decided: PromotionApproval = {
      requestId: decision.requestId,
      status:
        decision.outcome === 'approved'
          ? 'approved'
          : decision.outcome === 'rejected'
            ? 'rejected'
            : 'withdrawn',
      comment: decision.comment,
      decidedBy: decision.decidedBy,
      decidedAt: decision.decidedAt,
    };
    if (decision.outcome === 'approved' && this.props.endsAt !== null && this.props.endsAt > decision.now) {
      this.props = { ...this.props, status: 'active', approval: decided };
      return 'activated';
    }
    this.props = { ...this.props, status: 'draft', approval: decided };
    return decision.outcome === 'approved' ? 'approved_but_ended' : 'returned_to_draft';
  }

  pause(): Result<void, DomainError> {
    if (this.props.status === 'paused') return ok(undefined);
    if (this.props.status !== 'active') {
      return err(DomainError.conflict('promotions.not_active', 'Solo se pausa una promoción activa'));
    }
    this.props = { ...this.props, status: 'paused' };
    return ok(undefined);
  }

  /**
   * Archivar es definitivo (los canjes y pedidos la siguen referenciando). Si esperaba aprobación,
   * la solicitud se retira: devuelve su id para avisar al ERP.
   */
  archive(): Result<string | null, DomainError> {
    const approval = this.props.approval;
    const withdrawn =
      this.props.status === 'pending_approval' && approval !== null ? approval.requestId : null;
    this.props = {
      ...this.props,
      status: 'archived',
      approval:
        withdrawn === null || approval === null
          ? approval
          : {
              ...approval,
              status: 'withdrawn',
              comment: 'Promoción archivada',
              decidedBy: null,
              decidedAt: null,
            },
    };
    return ok(withdrawn);
  }
}

/** Estado que ve el personal: una activa antes de empezar está programada; después del fin, vencida. */
export function effectiveStatus(
  promotion: Pick<PromotionProps, 'status' | 'startsAt' | 'endsAt'>,
  now: Date,
): EffectiveStatus {
  if (promotion.status !== 'active') return promotion.status;
  if (now < promotion.startsAt) return 'scheduled';
  if (promotion.endsAt !== null && now >= promotion.endsAt) return 'expired';
  return 'active';
}
