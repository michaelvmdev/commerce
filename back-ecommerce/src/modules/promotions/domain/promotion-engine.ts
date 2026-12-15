import { Money, roundHalfUpDiv } from '@commerce/peru';

import type {
  PromotionAction,
  PromotionClass,
  PromotionCondition,
  PromotionProps,
  PromotionTarget,
} from './promotion';

/**
 * Motor de promociones (doc 03 §6): puro y determinista. Recibe las líneas del carrito con su
 * precio vigente y las promociones candidatas, y devuelve el descuento de cada línea con su
 * detalle por promoción, lo aplicado, lo rechazado (con motivo) y los avisos de progreso.
 *
 * Reglas de resolución (doc 12 §6, decisión 1):
 * - Se evalúa por clase (producto → pedido) y, dentro de la clase, por prioridad (mayor primero).
 *   Entre promociones de **igual prioridad** que compiten por las mismas unidades gana la de mayor
 *   beneficio (empate: el código interno). Así el resultado no depende del orden del carrito.
 * - Dos promociones de producto se acumulan en una unidad solo si **ambas** `combinesWithProduct`;
 *   una de pedido aplica sobre una unidad con descuento de producto solo si la de producto
 *   `combinesWithOrder` y la de pedido `combinesWithProduct`; dos de pedido, si ambas `combinesWithOrder`.
 * - `stopFurtherRules` corta las de menor prioridad; `exclusive` no se combina con nada: se compara
 *   su resultado con el del resto y se queda el de mayor descuento para el cliente.
 * - Todo descuento termina prorrateado en **unidades** (y la suma, en líneas) con el método del
 *   resto mayor (doc 03 §7): el 2x1 se reparte entre las unidades del grupo (decisión 3) y el de
 *   pedido entre las unidades de su base, en proporción a su importe.
 */

export interface EngineLine {
  readonly lineId: string;
  readonly variantId: string;
  readonly productId: string;
  /** Categorías del producto **con sus ancestros** (un filtro por categoría incluye las subcategorías). */
  readonly categoryIds: readonly string[];
  readonly brandId: string | null;
  readonly tags: readonly string[];
  /** Precio unitario vigente con IGV, en céntimos. */
  readonly unitPriceCents: number;
  readonly quantity: number;
  /** Ya rebajado (tiene precio tachado): excluido de las promociones que lo indiquen. */
  readonly discounted: boolean;
}

/** Promoción candidata: activa y vigente, ya filtrada por elegibilidad y límites (ver `candidateProblem`). */
export interface EngineCandidate {
  readonly promotion: PromotionProps;
  /** Código de cupón con el que se activó (null = automática). */
  readonly couponCode: string | null;
  /** Descuento máximo que aún admite (presupuesto restante y tope por pedido); null = sin tope. */
  readonly capCents: number | null;
}

export interface LineAdjustment {
  readonly promotionId: string;
  readonly couponCode: string | null;
  readonly amountCents: number;
}

export interface LineDiscount {
  readonly lineId: string;
  /** Descuento de cada unidad de la línea (para devoluciones parciales: doc 03 §8). */
  readonly unitDiscountsCents: readonly number[];
  readonly discountCents: number;
  readonly adjustments: readonly LineAdjustment[];
}

export interface AppliedPromotion {
  readonly promotionId: string;
  readonly code: string;
  readonly publicName: string;
  readonly promotionClass: PromotionClass;
  readonly couponCode: string | null;
  readonly discountCents: number;
}

export interface RejectedPromotion {
  readonly promotionId: string;
  readonly couponCode: string | null;
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Aviso de progreso: «te faltan S/ 23.10 para …». Solo promociones automáticas de pedido. */
export interface PromotionHint {
  readonly promotionId: string;
  readonly publicName: string;
  readonly missingCents: number;
  readonly message: string;
}

export interface EngineResult {
  readonly lines: readonly LineDiscount[];
  readonly applied: readonly AppliedPromotion[];
  readonly rejected: readonly RejectedPromotion[];
  readonly hints: readonly PromotionHint[];
  readonly discountCents: number;
}

interface Unit {
  readonly line: number;
  readonly priceCents: number;
  netCents: number;
  /**
   * Neto después de los descuentos de **producto**: base de las condiciones y de los escalones
   * (doc 03 §2.2: el mínimo se mide sobre el subtotal después de las promociones de línea).
   */
  conditionNetCents: number;
  /** Promociones que ya descontaron esta unidad. */
  readonly claims: PromotionProps[];
}

interface Evaluation {
  /** Descuento por índice de unidad. */
  readonly discounts: ReadonlyMap<number, number>;
  readonly total: number;
  /** Escalonada: cuánto falta para el tramo siguiente (null si no hay otro). */
  readonly nextTierMissingCents: number | null;
}

type Outcome =
  | { ok: true; evaluation: Evaluation }
  | { ok: false; rejection: Omit<RejectedPromotion, 'promotionId' | 'couponCode'>; missingCents?: number };

const money = (cents: number) => Money.cents(cents).format();

const reject = (
  code: string,
  message: string,
  details?: Record<string, unknown>,
  missingCents?: number,
): Outcome => ({
  ok: false,
  rejection: { code, message, ...(details ? { details } : {}) },
  ...(missingCents !== undefined ? { missingCents } : {}),
});

export function evaluatePromotions(
  lines: readonly EngineLine[],
  all: readonly EngineCandidate[],
): EngineResult {
  // Las de envío van después, con el destino y los métodos (`shipping-promotions.ts`).
  const candidates = all.filter((c) => c.promotion.promotionClass !== 'shipping');
  const ordinary = candidates.filter((c) => !c.promotion.exclusive);
  const exclusives = candidates.filter((c) => c.promotion.exclusive);

  let best = run(lines, ordinary);
  let winner: EngineCandidate | null = null;
  const alone = new Map<string, EngineResult>();
  for (const exclusive of [...exclusives].sort(byPriorityThenCode)) {
    const result = run(lines, [exclusive]);
    alone.set(exclusive.promotion.id, result);
    if (result.discountCents > best.discountCents) {
      best = result;
      winner = exclusive;
    }
  }

  // Lo que quedó fuera por exclusividad se informa con su propio motivo o con el de la exclusiva.
  const rejected = [...best.rejected];
  const hints = [...best.hints];
  const handled = new Set([...best.applied.map((a) => a.promotionId), ...rejected.map((r) => r.promotionId)]);
  for (const candidate of candidates) {
    if (handled.has(candidate.promotion.id)) continue;
    const own = alone.get(candidate.promotion.id);
    if (own !== undefined && own.applied.length === 0) {
      rejected.push(...own.rejected);
      if (winner === null) hints.push(...own.hints);
      continue;
    }
    rejected.push({
      promotionId: candidate.promotion.id,
      couponCode: candidate.couponCode,
      code: 'promotions.not_combinable',
      message:
        winner !== null
          ? `No se puede combinar con la promoción ${winner.promotion.publicName}`
          : 'No se combina con otras promociones, y las ya aplicadas te dan un mayor descuento',
    });
  }
  return { ...best, rejected, hints };
}

const byPriorityThenCode = (a: EngineCandidate, b: EngineCandidate) =>
  b.promotion.priority - a.promotion.priority || a.promotion.code.localeCompare(b.promotion.code);

function run(lines: readonly EngineLine[], candidates: readonly EngineCandidate[]): EngineResult {
  const units: Unit[] = lines.flatMap((line, index) =>
    Array.from({ length: line.quantity }, () => ({
      line: index,
      priceCents: line.unitPriceCents,
      netCents: line.unitPriceCents,
      conditionNetCents: line.unitPriceCents,
      claims: [],
    })),
  );
  const adjustments = new Map<number, Map<string, { candidate: EngineCandidate; cents: number }>>();
  const applied: AppliedPromotion[] = [];
  const rejected: RejectedPromotion[] = [];
  const hints: PromotionHint[] = [];
  let stopBelow: number | null = null;

  for (const promotionClass of ['product', 'order'] as const) {
    const byPriority = new Map<number, EngineCandidate[]>();
    for (const candidate of candidates) {
      if (candidate.promotion.promotionClass !== promotionClass) continue;
      const tier = byPriority.get(candidate.promotion.priority) ?? [];
      tier.push(candidate);
      byPriority.set(candidate.promotion.priority, tier);
    }
    const priorities = [...byPriority.keys()].sort((a, b) => b - a);

    for (const priority of priorities) {
      let pending = [...byPriority.get(priority)!].sort((a, b) =>
        a.promotion.code.localeCompare(b.promotion.code),
      );
      if (stopBelow !== null && priority < stopBelow) {
        for (const candidate of pending) {
          rejected.push(
            rejection(candidate, {
              code: 'promotions.not_combinable',
              message: 'No se puede combinar con la promoción ya aplicada',
            }),
          );
        }
        continue;
      }
      // Igual prioridad: aplicar primero la de mayor beneficio y volver a evaluar el resto.
      while (pending.length > 0) {
        const outcomes = pending.map((candidate) => ({
          candidate,
          outcome: evaluate(candidate, lines, units, applied, candidates),
        }));
        const viable = outcomes.flatMap(({ candidate, outcome }) =>
          outcome.ok && outcome.evaluation.total > 0 ? [{ candidate, evaluation: outcome.evaluation }] : [],
        );
        if (viable.length === 0) {
          for (const { candidate, outcome } of outcomes) {
            const failure = outcome.ok
              ? {
                  code: 'promotions.no_benefit',
                  message: 'Este código no da descuento sobre tu carrito actual',
                }
              : outcome.rejection;
            rejected.push(rejection(candidate, failure));
            const missing = outcome.ok ? undefined : outcome.missingCents;
            if (candidate.couponCode === null && missing !== undefined) {
              hints.push(hint(candidate, missing, 'para obtener'));
            }
          }
          break;
        }
        // A igual beneficio queda la primera por código interno (orden de `pending`).
        const chosen = viable.reduce((a, b) => (b.evaluation.total > a.evaluation.total ? b : a));
        const { evaluation } = chosen;
        for (const [index, cents] of evaluation.discounts) {
          if (cents === 0) continue;
          const unit = units[index]!;
          unit.netCents -= cents;
          if (promotionClass === 'product') unit.conditionNetCents -= cents;
          unit.claims.push(chosen.candidate.promotion);
          const perUnit = adjustments.get(index) ?? new Map();
          const current = perUnit.get(chosen.candidate.promotion.id);
          perUnit.set(chosen.candidate.promotion.id, {
            candidate: chosen.candidate,
            cents: (current?.cents ?? 0) + cents,
          });
          adjustments.set(index, perUnit);
        }
        applied.push({
          promotionId: chosen.candidate.promotion.id,
          code: chosen.candidate.promotion.code,
          publicName: chosen.candidate.promotion.publicName,
          promotionClass,
          couponCode: chosen.candidate.couponCode,
          discountCents: evaluation.total,
        });
        // Escalonada automática con un tramo mejor por alcanzar: avisar cuánto falta.
        if (chosen.candidate.couponCode === null && evaluation.nextTierMissingCents !== null) {
          hints.push(hint(chosen.candidate, evaluation.nextTierMissingCents, 'para el siguiente nivel de'));
        }
        if (chosen.candidate.promotion.stopFurtherRules) stopBelow = priority;
        pending = pending.filter((c) => c !== chosen.candidate);
      }
    }
  }

  const lineDiscounts: LineDiscount[] = lines.map((line, lineIndex) => {
    const unitDiscountsCents: number[] = [];
    const byPromotion = new Map<string, LineAdjustment>();
    units.forEach((unit, index) => {
      if (unit.line !== lineIndex) return;
      unitDiscountsCents.push(unit.priceCents - unit.netCents);
      for (const { candidate, cents } of adjustments.get(index)?.values() ?? []) {
        const previous = byPromotion.get(candidate.promotion.id);
        byPromotion.set(candidate.promotion.id, {
          promotionId: candidate.promotion.id,
          couponCode: candidate.couponCode,
          amountCents: (previous?.amountCents ?? 0) + cents,
        });
      }
    });
    return {
      lineId: line.lineId,
      unitDiscountsCents,
      discountCents: unitDiscountsCents.reduce((sum, cents) => sum + cents, 0),
      adjustments: [...byPromotion.values()],
    };
  });

  return {
    lines: lineDiscounts,
    applied,
    rejected,
    hints,
    discountCents: lineDiscounts.reduce((sum, line) => sum + line.discountCents, 0),
  };
}

function hint(candidate: EngineCandidate, missingCents: number, phrase: string): PromotionHint {
  return {
    promotionId: candidate.promotion.id,
    publicName: candidate.promotion.publicName,
    missingCents,
    message: `Te faltan ${money(missingCents)} ${phrase} ${candidate.promotion.publicName}`,
  };
}

function rejection(
  candidate: EngineCandidate,
  failure: Omit<RejectedPromotion, 'promotionId' | 'couponCode'>,
): RejectedPromotion {
  return { promotionId: candidate.promotion.id, couponCode: candidate.couponCode, ...failure };
}

// ── Filtros de productos ─────────────────────────────────────────────────────

function matchesTarget(line: EngineLine, target: PromotionTarget): boolean {
  switch (target.kind) {
    case 'product':
      return line.productId === target.refId;
    case 'variant':
      return line.variantId === target.refId;
    case 'category':
      return line.categoryIds.includes(target.refId);
    case 'brand':
      return line.brandId === target.refId;
    case 'tag':
      return line.tags.some((tag) => tag.toLowerCase() === target.refId);
  }
}

/** ¿La línea pertenece al conjunto `role`? Sin inclusiones del rol, el conjunto es todo el carrito. */
function inSet(line: EngineLine, promotion: PromotionProps, role: 'apply' | 'buy' | 'get'): boolean {
  if (promotion.excludeDiscountedItems && line.discounted) return false;
  const own = promotion.targets.filter((t) => t.role === role);
  // En compra X lleva Y, «compra» sin filtros propios usa los generales y «lleva» usa los de «compra».
  const fallback =
    role === 'get' && own.length === 0 ? 'buy' : role === 'buy' && own.length === 0 ? 'apply' : null;
  if (fallback !== null) return inSet(line, promotion, fallback) && !excludedBy(line, promotion, role);
  const includes = own.filter((t) => !t.exclude);
  const included = includes.length === 0 || includes.some((t) => matchesTarget(line, t));
  return included && !excludedBy(line, promotion, role);
}

function excludedBy(line: EngineLine, promotion: PromotionProps, role: 'apply' | 'buy' | 'get'): boolean {
  return promotion.targets.some(
    (t) => t.exclude && (t.role === role || t.role === 'apply') && matchesTarget(line, t),
  );
}

// ── Combinabilidad por unidad ────────────────────────────────────────────────

function unitAvailable(unit: Unit, promotion: PromotionProps): boolean {
  if (unit.netCents <= 0) return false;
  return unit.claims.every((claim) =>
    claim.promotionClass === 'product'
      ? promotion.promotionClass === 'product'
        ? claim.combinesWithProduct && promotion.combinesWithProduct
        : claim.combinesWithOrder && promotion.combinesWithProduct
      : claim.combinesWithOrder && promotion.combinesWithOrder,
  );
}

// ── Evaluación de una candidata contra el estado actual ──────────────────────

function evaluate(
  candidate: EngineCandidate,
  lines: readonly EngineLine[],
  units: readonly Unit[],
  applied: readonly AppliedPromotion[],
  all: readonly EngineCandidate[],
): Outcome {
  const promotion = candidate.promotion;
  if (promotion.promotionClass === 'order') {
    const blocker = applied
      .filter((a) => a.promotionClass === 'order')
      .map((a) => all.find((c) => c.promotion.id === a.promotionId)!.promotion)
      .find((other) => !(other.combinesWithOrder && promotion.combinesWithOrder));
    if (blocker !== undefined) {
      return reject(
        'promotions.not_combinable',
        `No se puede combinar con la promoción ${blocker.publicName}`,
      );
    }
  }

  const role = promotion.action.type === 'buy_x_get_y' ? 'buy' : 'apply';
  const matching = units
    .map((unit, index) => ({ unit, index }))
    .filter(({ unit }) => inSet(lines[unit.line]!, promotion, role));
  if (matching.length === 0) {
    return reject('promotions.no_eligible_items', 'Este código no aplica a los productos de tu carrito');
  }
  const base = matching.filter(({ unit }) => unitAvailable(unit, promotion));
  if (base.length === 0) {
    const blocker = matching.flatMap(({ unit }) => unit.claims)[0]!;
    return reject('promotions.not_combinable', `No se puede combinar con la promoción ${blocker.publicName}`);
  }

  const conditions = conditionsMet(
    promotion,
    base.map(({ unit }) => unit),
  );
  if (!conditions.ok) return conditions.outcome;

  let nextTierMissingCents: number | null = null;
  if (promotion.action.type === 'tiered_order') {
    const subtotal = sumConditionNet(base);
    const next = promotion.action.tiers.find((tier) => tier.minSubtotalCents > subtotal);
    if (next !== undefined) nextTierMissingCents = next.minSubtotalCents - subtotal;
    if (reachedTier(promotion.action.tiers, subtotal) === null) {
      const first = promotion.action.tiers[0]!;
      return conditionFailure(
        { type: 'min_subtotal', amountCents: first.minSubtotalCents },
        subtotal,
        base.length,
      )!;
    }
  }

  const discounts = computeAction(promotion, lines, units, base);
  const capped = applyCap(discounts, units, candidate.capCents);
  const total = [...capped.values()].reduce((sum, cents) => sum + cents, 0);
  return { ok: true, evaluation: { discounts: capped, total, nextTierMissingCents } };
}

function conditionsMet(
  promotion: PromotionProps,
  base: readonly Unit[],
): { ok: true } | { ok: false; outcome: Outcome } {
  const subtotal = base.reduce((sum, unit) => sum + unit.conditionNetCents, 0);
  const failure = firstConditionFailure(promotion, subtotal, base.length);
  return failure === null ? { ok: true } : { ok: false, outcome: failure };
}

function firstConditionFailure(
  promotion: PromotionProps,
  subtotal: number,
  quantity: number,
): Outcome | null {
  const failures: Outcome[] = [];
  for (const condition of promotion.conditions) {
    const failure = conditionFailure(condition, subtotal, quantity);
    if (failure === null && promotion.conditionLogic === 'any') return null;
    if (failure !== null) failures.push(failure);
  }
  return failures[0] ?? null;
}

/**
 * Condiciones de una promoción sin filtros de productos (las de envío): `subtotal` después de los
 * descuentos de producto y `quantity` en unidades. Null si se cumplen.
 */
export function conditionsProblem(
  promotion: PromotionProps,
  subtotal: number,
  quantity: number,
): { rejection: Omit<RejectedPromotion, 'promotionId' | 'couponCode'>; missingCents?: number } | null {
  const failure = firstConditionFailure(promotion, subtotal, quantity);
  return failure === null || failure.ok ? null : failure;
}

function conditionFailure(condition: PromotionCondition, subtotal: number, quantity: number): Outcome | null {
  if (condition.type === 'min_subtotal') {
    if (subtotal >= condition.amountCents) return null;
    const missing = condition.amountCents - subtotal;
    return reject(
      'promotions.minimum_not_reached',
      `Requiere una compra mínima de ${money(condition.amountCents)} (te faltan ${money(missing)})`,
      { minimumCents: condition.amountCents, missingCents: missing },
      missing,
    );
  }
  if (quantity >= condition.quantity) return null;
  return reject(
    'promotions.minimum_quantity_not_reached',
    `Requiere llevar al menos ${condition.quantity} unidades de los productos de la promoción`,
    { minimumQuantity: condition.quantity, missingQuantity: condition.quantity - quantity },
  );
}

type Indexed = { readonly unit: Unit; readonly index: number };

/** Orden estable: precio neto descendente y, a igual precio, por posición en el carrito. */
const byNetDesc = (a: Indexed, b: Indexed) => b.unit.netCents - a.unit.netCents || a.index - b.index;

function computeAction(
  promotion: PromotionProps,
  lines: readonly EngineLine[],
  units: readonly Unit[],
  base: readonly Indexed[],
): Map<number, number> {
  const action: PromotionAction = promotion.action;
  const result = new Map<number, number>();
  const limit = promotion.maxApplicationsPerOrder;

  switch (action.type) {
    case 'percentage_off':
    case 'amount_off_each':
    case 'fixed_price': {
      // Con tope de aplicaciones, el beneficio va a las unidades de mayor precio.
      const chosen = [...base].sort(byNetDesc).slice(0, limit ?? undefined);
      for (const { unit, index } of chosen) {
        const off =
          action.type === 'percentage_off'
            ? roundHalfUpDiv(unit.netCents * action.percent, 100)
            : action.type === 'amount_off_each'
              ? action.amountCents
              : unit.netCents - action.priceCents;
        result.set(index, clamp(off, unit.netCents));
      }
      return result;
    }
    case 'buy_x_get_y':
      return buyXGetY(promotion, action, lines, units, base);
    case 'percentage_off_order':
      return spread(base, roundHalfUpDiv(sumNet(base) * action.percent, 100));
    case 'amount_off_order':
      return spread(base, Math.min(action.amountCents, sumNet(base)));
    case 'tiered_order': {
      // El tramo se elige con el subtotal de las condiciones; el porcentaje se aplica a lo que queda.
      const tier = reachedTier(action.tiers, sumConditionNet(base))!;
      const net = sumNet(base);
      const off = tier.amountCents ?? roundHalfUpDiv(net * tier.percent!, 100);
      return spread(base, Math.min(off, net));
    }
    case 'free_shipping':
    case 'amount_off_shipping':
      // Nunca llegan aquí: se evalúan en `shipping-promotions.ts`.
      return result;
  }
}

/**
 * Compra X lleva Y (doc 03 §3.3, decisión 2). Mismo conjunto: unidades por precio descendente en
 * grupos de buy+get; en cada grupo completo, las `get` más baratas reciben el beneficio. Conjuntos
 * distintos (compra A, lleva B): por cada aplicación, `buy` unidades de A (las más caras) y las `get`
 * más baratas de B. El descuento de cada grupo se reparte entre todas sus unidades (decisión 3).
 */
function buyXGetY(
  promotion: PromotionProps,
  action: Extract<PromotionAction, { type: 'buy_x_get_y' }>,
  lines: readonly EngineLine[],
  units: readonly Unit[],
  buyBase: readonly Indexed[],
): Map<number, number> {
  const result = new Map<number, number>();
  const limit = promotion.maxApplicationsPerOrder ?? Number.POSITIVE_INFINITY;
  const distinctSets = promotion.targets.some((t) => t.role === 'get');
  const groups: { members: Indexed[]; free: Indexed[] }[] = [];

  if (!distinctSets) {
    const sorted = [...buyBase].sort(byNetDesc);
    const size = action.buy + action.get;
    for (let start = 0; start + size <= sorted.length && groups.length < limit; start += size) {
      const members = sorted.slice(start, start + size);
      groups.push({ members, free: members.slice(action.buy) });
    }
  } else {
    const getBase = units
      .map((unit, index) => ({ unit, index }))
      .filter(({ unit }) => inSet(lines[unit.line]!, promotion, 'get') && unitAvailable(unit, promotion))
      .sort((a, b) => a.unit.netCents - b.unit.netCents || a.index - b.index);
    const buyers = [...buyBase].sort(byNetDesc);
    const used = new Set<number>();
    while (groups.length < limit) {
      const free = getBase.filter(({ index }) => !used.has(index)).slice(0, action.get);
      if (free.length < action.get) break;
      const freeIndexes = new Set(free.map(({ index }) => index));
      const buy = buyers
        .filter(({ index }) => !used.has(index) && !freeIndexes.has(index))
        .slice(0, action.buy);
      if (buy.length < action.buy) break;
      for (const member of [...buy, ...free]) used.add(member.index);
      groups.push({ members: [...buy, ...free], free });
    }
  }

  for (const group of groups) {
    const off = group.free.reduce(
      (sum, { unit }) => sum + roundHalfUpDiv(unit.netCents * action.getPercent, 100),
      0,
    );
    for (const [index, cents] of spread(group.members, off))
      result.set(index, (result.get(index) ?? 0) + cents);
  }
  return result;
}

function sumConditionNet(base: readonly Indexed[]): number {
  return base.reduce((sum, { unit }) => sum + unit.conditionNetCents, 0);
}

function sumNet(base: readonly Indexed[]): number {
  return base.reduce((sum, { unit }) => sum + unit.netCents, 0);
}

const clamp = (cents: number, max: number) => Math.max(0, Math.min(cents, max));

/** Reparte `total` entre las unidades en proporción a su importe neto (resto mayor). */
function spread(members: readonly Indexed[], total: number): Map<number, number> {
  const result = new Map<number, number>();
  if (total <= 0 || members.length === 0) return result;
  const weights = members.map(({ unit }) => unit.netCents);
  const parts = Money.cents(Math.min(total, sumNet(members))).allocate(weights);
  members.forEach(({ index }, i) => result.set(index, parts[i]!.cents));
  return result;
}

/** Tope (presupuesto restante o máximo por pedido): se reduce proporcionalmente. */
function applyCap(
  discounts: Map<number, number>,
  units: readonly Unit[],
  cap: number | null,
): Map<number, number> {
  const total = [...discounts.values()].reduce((sum, cents) => sum + cents, 0);
  if (cap === null || total <= cap) return discounts;
  const entries = [...discounts.entries()].filter(([, cents]) => cents > 0);
  if (cap <= 0 || entries.length === 0) return new Map();
  const parts = Money.cents(cap).allocate(entries.map(([, cents]) => cents));
  const capped = new Map<number, number>();
  entries.forEach(([index], i) => capped.set(index, Math.min(parts[i]!.cents, units[index]!.netCents)));
  return capped;
}

function reachedTier(
  tiers: Extract<PromotionAction, { type: 'tiered_order' }>['tiers'],
  subtotal: number,
): (typeof tiers)[number] | null {
  let reached: (typeof tiers)[number] | null = null;
  for (const tier of tiers) if (subtotal >= tier.minSubtotalCents) reached = tier;
  return reached;
}
