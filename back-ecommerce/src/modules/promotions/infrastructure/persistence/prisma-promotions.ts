import { Injectable } from '@nestjs/common';
import { approvalConditionsSchema, type SelectablePolicy } from '@commerce/contracts';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { z } from 'zod';

import { Prisma } from '../../../../generated/prisma/client';
import { type OutboxMessage } from '../../../../shared/application/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type CouponCodeRepository,
  type CouponCodeView,
  type NewCouponCode,
  type ProductFacts,
  type PromotionApprovalPolicies,
  type PromotionListFilter,
  type PromotionQueries,
  type PromotionRepository,
  type PromotionSummary,
  type PublicPromotionRecord,
  type ShopperIdentity,
  type StorePromotionQueries,
} from '../../application/ports';
import { type CouponCodeRecord, type Shopper } from '../../domain/eligibility';
import {
  type ApprovalStatus,
  effectiveStatus,
  Promotion,
  type PromotionAction,
  type PromotionApproval,
  type PromotionCondition,
  type PromotionProps,
  type PromotionStatus,
  type PromotionTarget,
} from '../../domain/promotion';

/**
 * Condiciones y acciones: `type` en columna + `params` JSONB validados con Zod (doc 03 §12), para
 * sumar mecánicas sin migraciones. Lo que no se reconoce al leer es un error de datos.
 */
const cents = z.number().int().nonnegative();
const conditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('min_subtotal'), amountCents: cents }),
  z.object({ type: z.literal('min_quantity'), quantity: z.number().int().positive() }),
]);
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('percentage_off'), percent: z.number().int() }),
  z.object({ type: z.literal('amount_off_each'), amountCents: cents }),
  z.object({ type: z.literal('fixed_price'), priceCents: cents }),
  z.object({
    type: z.literal('buy_x_get_y'),
    buy: z.number().int(),
    get: z.number().int(),
    getPercent: z.number().int(),
  }),
  z.object({ type: z.literal('percentage_off_order'), percent: z.number().int() }),
  z.object({ type: z.literal('amount_off_order'), amountCents: cents }),
  z.object({
    type: z.literal('tiered_order'),
    tiers: z.array(
      z.object({
        minSubtotalCents: cents,
        amountCents: cents.nullable(),
        percent: z.number().int().nullable(),
      }),
    ),
  }),
  z.object({ type: z.literal('free_shipping'), methodCodes: z.array(z.string()) }),
  z.object({ type: z.literal('amount_off_shipping'), amountCents: cents, methodCodes: z.array(z.string()) }),
]);

const WITH_RULES = {
  conditions: { orderBy: { position: 'asc' } },
  actions: { orderBy: { position: 'asc' } },
  targets: { orderBy: { id: 'asc' } },
  eligibility: { orderBy: { id: 'asc' } },
} as const satisfies Prisma.PromotionInclude;

type PromotionRow = Prisma.PromotionGetPayload<{ include: typeof WITH_RULES }>;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** Estados de la BD que el dominio no guarda: los programados/vencidos se derivan de la vigencia. */
function toStatus(status: PromotionRow['status']): PromotionStatus {
  switch (status) {
    case 'draft':
      return 'draft';
    case 'pending_approval':
      return 'pending_approval';
    case 'paused':
      return 'paused';
    case 'archived':
      return 'archived';
    default:
      return 'active';
  }
}

const APPROVAL_STATUSES = new Set<string>(['pending', 'approved', 'rejected', 'withdrawn']);

function toApproval(row: PromotionRow): PromotionApproval | null {
  if (row.approvalRequestId === null || row.approvalStatus === null) return null;
  if (!APPROVAL_STATUSES.has(row.approvalStatus))
    throw new Error(`approval_status inválido: ${row.approvalStatus}`);
  return {
    requestId: row.approvalRequestId,
    status: row.approvalStatus as ApprovalStatus,
    comment: row.approvalComment,
    decidedBy: row.approvalDecidedBy,
    decidedAt: row.approvalDecidedAt,
  };
}

function approvalData(approval: PromotionApproval | null) {
  return {
    requiresApproval: approval !== null,
    approvalRequestId: approval?.requestId ?? null,
    approvalStatus: approval?.status ?? null,
    approvalComment: approval?.comment ?? null,
    approvalDecidedBy: approval?.decidedBy ?? null,
    approvalDecidedAt: approval?.decidedAt ?? null,
    approvedAt: approval?.status === 'approved' ? approval.decidedAt : null,
  };
}

function toProps(row: PromotionRow): PromotionProps {
  const action = actionSchema.parse({ ...(row.actions[0]?.params as object), type: row.actions[0]?.type });
  const has = (kind: string) => row.eligibility.some((e) => e.kind === kind && !e.exclude);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    publicName: row.publicName,
    description: row.description,
    promotionClass: row.class === 'order' || row.class === 'shipping' ? row.class : 'product',
    trigger: row.trigger,
    priority: row.priority,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    exclusive: row.exclusive,
    stopFurtherRules: row.stopFurtherRules,
    combinesWithProduct: row.combinesWithProduct,
    combinesWithOrder: row.combinesWithOrder,
    usageLimitTotal: row.usageLimitTotal,
    usageLimitPerCustomer: row.usageLimitPerCustomer,
    maxApplicationsPerOrder: row.maxApplicationsPerOrder,
    maxDiscountCents: row.maxDiscountCents === null ? null : Number(row.maxDiscountCents),
    budgetCents: row.budgetCents === null ? null : Number(row.budgetCents),
    minimumUnitsAvailable: row.minimumUnitsAvailable,
    termsVersionId: row.termsVersionId,
    excludeDiscountedItems: row.excludeDiscountedItems,
    conditionLogic: row.conditionLogic,
    conditions: row.conditions.map(
      (c) => conditionSchema.parse({ ...(c.params as object), type: c.type }) as PromotionCondition,
    ),
    action: action as PromotionAction,
    targets: row.targets.flatMap((t): PromotionTarget[] =>
      t.kind === 'collection' ? [] : [{ role: t.role, kind: t.kind, refId: t.refId, exclude: t.exclude }],
    ),
    eligibility: {
      requiresAccount: has('authenticated'),
      firstOrderOnly: has('first_order'),
      customerIds: row.eligibility.flatMap((e) =>
        e.kind === 'customer' && !e.exclude && e.value !== null ? [e.value] : [],
      ),
      ubigeoPrefixes: row.eligibility
        .flatMap((e) => (e.kind === 'ubigeo_prefix' && !e.exclude && e.value !== null ? [e.value] : []))
        .sort(),
      segmentIds: row.eligibility
        .flatMap((e) => (e.kind === 'segment' && !e.exclude && e.value !== null ? [e.value] : []))
        .sort(),
    },
    status: toStatus(row.status),
    approval: toApproval(row),
    usedCount: row.usedCount,
    reservedCount: row.reservedCount,
    budgetUsedCents: Number(row.budgetUsedCents),
    createdByStaffId: row.createdByStaffId,
    managedBy: row.managedBy,
    version: row.version,
  };
}

function scalarData(s: PromotionProps) {
  const minimum = s.conditions.find((c) => c.type === 'min_subtotal');
  return {
    code: s.code,
    name: s.name,
    publicName: s.publicName,
    description: s.description,
    class: s.promotionClass,
    trigger: s.trigger,
    status: s.status,
    conditionLogic: s.conditionLogic,
    priority: s.priority,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    exclusive: s.exclusive,
    stopFurtherRules: s.stopFurtherRules,
    combinesWithProduct: s.combinesWithProduct,
    combinesWithOrder: s.combinesWithOrder,
    usageLimitTotal: s.usageLimitTotal,
    usageLimitPerCustomer: s.usageLimitPerCustomer,
    maxApplicationsPerOrder: s.maxApplicationsPerOrder,
    maxDiscountCents: s.maxDiscountCents === null ? null : BigInt(s.maxDiscountCents),
    // Copia informativa del mínimo (para reportes); la regla vive en las condiciones.
    minimumSubtotalCents: minimum?.type === 'min_subtotal' ? BigInt(minimum.amountCents) : null,
    budgetCents: s.budgetCents === null ? null : BigInt(s.budgetCents),
    minimumUnitsAvailable: s.minimumUnitsAvailable,
    termsVersionId: s.termsVersionId,
    excludeDiscountedItems: s.excludeDiscountedItems,
    ...approvalData(s.approval),
  } satisfies Prisma.PromotionUncheckedUpdateInput;
}

async function writeRules(tx: Prisma.TransactionClient, s: PromotionProps): Promise<void> {
  const { type, ...actionParams } = s.action;
  await tx.promotionAction.create({
    data: { promotionId: s.id, type, params: actionParams as Prisma.InputJsonValue, position: 0 },
  });
  if (s.conditions.length > 0) {
    await tx.promotionCondition.createMany({
      data: s.conditions.map(({ type: conditionType, ...params }, position) => ({
        promotionId: s.id,
        type: conditionType,
        params: params as Prisma.InputJsonValue,
        position,
      })),
    });
  }
  if (s.targets.length > 0) {
    await tx.promotionTarget.createMany({
      data: s.targets.map((t) => ({
        promotionId: s.id,
        role: t.role,
        kind: t.kind,
        refId: t.refId,
        exclude: t.exclude,
      })),
    });
  }
  const eligibility: {
    kind: 'authenticated' | 'first_order' | 'customer' | 'ubigeo_prefix' | 'segment';
    value: string | null;
  }[] = [
    ...(s.eligibility.requiresAccount ? [{ kind: 'authenticated' as const, value: null }] : []),
    ...(s.eligibility.firstOrderOnly ? [{ kind: 'first_order' as const, value: null }] : []),
    ...s.eligibility.customerIds.map((id) => ({ kind: 'customer' as const, value: id })),
    ...s.eligibility.ubigeoPrefixes.map((prefix) => ({ kind: 'ubigeo_prefix' as const, value: prefix })),
    ...(s.eligibility.segmentIds ?? []).map((id) => ({ kind: 'segment' as const, value: id })),
  ];
  if (eligibility.length > 0) {
    await tx.promotionEligibility.createMany({
      data: eligibility.map((e) => ({ promotionId: s.id, kind: e.kind, value: e.value })),
    });
  }
}

@Injectable()
export class PrismaPromotionRepository implements PromotionRepository, CouponCodeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Promotion | null> {
    const row = await this.prisma.promotion.findUnique({ where: { id }, include: WITH_RULES });
    return row === null ? null : Promotion.restore(toProps(row));
  }

  async findByApprovalRequest(requestId: string): Promise<Promotion | null> {
    const row = await this.prisma.promotion.findFirst({
      where: { approvalRequestId: requestId },
      include: WITH_RULES,
    });
    return row === null ? null : Promotion.restore(toProps(row));
  }

  async save(
    promotion: Promotion,
    expectedVersion: number | null,
    outbox: readonly OutboxMessage[] = [],
  ): Promise<'saved' | 'code_taken'> {
    const s = promotion.snapshot();
    try {
      await this.prisma.$transaction(async (tx) => {
        if (expectedVersion === null) {
          await tx.promotion.create({
            data: { id: s.id, ...scalarData(s), createdByStaffId: s.createdByStaffId, version: 0 },
          });
        } else {
          const { count } = await tx.promotion.updateMany({
            where: { id: s.id, version: expectedVersion },
            data: { ...scalarData(s), version: { increment: 1 } },
          });
          if (count === 0) throw new ConcurrencyConflictError('Promotion', s.id);
          await tx.promotionAction.deleteMany({ where: { promotionId: s.id } });
          await tx.promotionCondition.deleteMany({ where: { promotionId: s.id } });
          await tx.promotionTarget.deleteMany({ where: { promotionId: s.id } });
          await tx.promotionEligibility.deleteMany({ where: { promotionId: s.id } });
        }
        await writeRules(tx, s);
        if (outbox.length > 0) {
          await tx.outboxEvent.createMany({
            data: outbox.map((message) => ({
              id: message.eventId,
              aggregateType: message.aggregateType,
              aggregateId: message.aggregateId,
              eventType: message.eventType,
              eventVersion: message.eventVersion,
              payload: message.payload as Prisma.InputJsonValue,
              occurredAt: message.occurredAt,
            })),
          });
        }
      });
      return 'saved';
    } catch (error) {
      if (isUniqueViolation(error)) return 'code_taken';
      throw error;
    }
  }

  async create(code: NewCouponCode): Promise<'created' | 'code_taken'> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.coupon.create({
          data: {
            id: code.couponId,
            promotionId: code.promotionId,
            kind: code.kind,
            usageLimitPerCode: code.usageLimitPerCode,
          },
        });
        await tx.couponCode.create({
          data: {
            id: code.codeId,
            couponId: code.couponId,
            code: code.code,
            customerId: code.customerId,
            expiresAt: code.expiresAt,
          },
        });
      });
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) return 'code_taken';
      throw error;
    }
  }

  async setActive(promotionId: string, codeId: string, isActive: boolean): Promise<boolean> {
    const { count } = await this.prisma.couponCode.updateMany({
      where: { id: codeId, coupon: { promotionId, promotion: { managedBy: null } } },
      data: { isActive },
    });
    return count > 0;
  }
}

const COUPON_INCLUDE = {
  coupon: { include: { promotion: { include: WITH_RULES } } },
} as const satisfies Prisma.CouponCodeInclude;

/** Prefijos de una ruta de categoría: `ropa/hombre/polos` → `ropa`, `ropa/hombre`, `ropa/hombre/polos`. */
function pathPrefixes(path: string): string[] {
  const parts = path.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

const WITH_PUBLIC_TERMS = {
  ...WITH_RULES,
  termsVersion: { include: { legalDocument: { select: { code: true, title: true } } } },
} as const satisfies Prisma.PromotionInclude;

type PublicRow = Prisma.PromotionGetPayload<{ include: typeof WITH_PUBLIC_TERMS }>;

/** Los T&C solo se enlazan si esa versión está publicada (un borrador no se muestra). */
function toPublicRecord(row: PublicRow): PublicPromotionRecord {
  const version = row.termsVersion;
  return {
    promotion: toProps(row),
    terms:
      version === null || version.publishedAt === null
        ? null
        : {
            documentCode: version.legalDocument.code,
            title: version.legalDocument.title,
            versionNumber: version.versionNumber,
          },
  };
}

@Injectable()
export class PrismaPromotionQueries implements PromotionQueries, StorePromotionQueries {
  constructor(private readonly prisma: PrismaService) {}

  async activeAutomatic(now: Date): Promise<PromotionProps[]> {
    const rows = await this.prisma.promotion.findMany({
      where: {
        trigger: 'automatic',
        status: 'active',
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      include: WITH_RULES,
      orderBy: { code: 'asc' },
    });
    return rows.map(toProps);
  }

  async activeAutomaticWithTerms(now: Date): Promise<PublicPromotionRecord[]> {
    const rows = await this.prisma.promotion.findMany({
      where: {
        trigger: 'automatic',
        status: 'active',
        managedBy: null,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      include: WITH_PUBLIC_TERMS,
      orderBy: { code: 'asc' },
    });
    return rows.map(toPublicRecord);
  }

  async publicRecord(promotionId: string): Promise<PublicPromotionRecord | null> {
    const row = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
      include: WITH_PUBLIC_TERMS,
    });
    return row === null ? null : toPublicRecord(row);
  }

  async couponCodes(
    codes: readonly string[],
  ): Promise<{ code: CouponCodeRecord; promotion: PromotionProps }[]> {
    const rows = await this.prisma.couponCode.findMany({
      where: { code: { in: [...codes] } },
      include: COUPON_INCLUDE,
    });
    return rows.map((row) => ({
      code: {
        id: row.id,
        couponId: row.couponId,
        promotionId: row.coupon.promotionId,
        kind: row.coupon.kind,
        code: row.code,
        customerId: row.customerId,
        usedCount: row.usedCount,
        reservedCount: row.reservedCount,
        usageLimitPerCode: row.coupon.usageLimitPerCode,
        isActive: row.isActive,
        expiresAt: row.expiresAt,
      },
      promotion: toProps(row.coupon.promotion),
    }));
  }

  async shopper(who: ShopperIdentity, promotionIds: readonly string[]): Promise<Shopper> {
    const { customerId } = who;
    // Con cuenta: su historial; invitado: el de su correo (los pedidos guardan el correo en minúsculas).
    const owner = customerId !== null ? { customerId } : { email: who.email ?? '' };
    const [paidOrders, usage, memberships] = await Promise.all([
      this.prisma.order.count({ where: { ...owner, paidAt: { not: null } } }),
      promotionIds.length === 0
        ? Promise.resolve([])
        : this.prisma.redemption.groupBy({
            by: ['promotionId'],
            where: {
              ...owner,
              promotionId: { in: [...promotionIds] },
              status: { in: ['reserved', 'confirmed'] },
            },
            _count: { _all: true },
          }),
      customerId === null
        ? Promise.resolve([])
        : this.prisma.segmentMembership.findMany({
            where: { customerId, segment: { isActive: true } },
            select: { segmentId: true },
          }),
    ]);
    return {
      customerId,
      paidOrders,
      usageByPromotion: new Map(usage.map((row) => [row.promotionId, row._count._all])),
      segmentIds: new Set(memberships.map((m) => m.segmentId)),
    };
  }

  async productFacts(productIds: readonly string[]): Promise<Map<string, ProductFacts>> {
    const products = await this.prisma.product.findMany({
      where: { id: { in: [...productIds] } },
      select: {
        id: true,
        brandId: true,
        tags: true,
        primaryCategory: { select: { path: true } },
        categories: { select: { category: { select: { path: true } } } },
      },
    });
    const paths = new Set<string>();
    const pathsOf = new Map<string, string[]>();
    for (const product of products) {
      const own = [
        ...(product.primaryCategory === null ? [] : [product.primaryCategory.path]),
        ...product.categories.map((c) => c.category.path),
      ].flatMap(pathPrefixes);
      own.forEach((path) => paths.add(path));
      pathsOf.set(product.id, own);
    }
    const categories =
      paths.size === 0
        ? []
        : await this.prisma.category.findMany({
            where: { path: { in: [...paths] } },
            select: { id: true, path: true },
          });
    const idByPath = new Map(categories.map((c) => [c.path, c.id]));
    return new Map(
      products.map((product) => [
        product.id,
        {
          categoryIds: [...new Set((pathsOf.get(product.id) ?? []).flatMap((p) => idByPath.get(p) ?? []))],
          brandId: product.brandId,
          tags: product.tags,
        },
      ]),
    );
  }

  async list(filter: PromotionListFilter, now: Date): Promise<{ items: PromotionSummary[]; total: number }> {
    const where: Prisma.PromotionWhereInput = {
      // Las del sistema (canje de puntos) se ven en el programa de puntos, no aquí.
      managedBy: null,
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.text === null
        ? {}
        : {
            OR: [
              { code: { contains: filter.text, mode: 'insensitive' } },
              { name: { contains: filter.text, mode: 'insensitive' } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.promotion.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.promotion.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        promotionClass: row.class === 'order' || row.class === 'shipping' ? row.class : 'product',
        trigger: row.trigger,
        status: effectiveStatus(
          { status: toStatus(row.status), startsAt: row.startsAt, endsAt: row.endsAt },
          now,
        ),
        priority: row.priority,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        usedCount: row.usedCount,
        version: row.version,
      })),
      total,
    };
  }

  async couponCodesOf(promotionId: string): Promise<CouponCodeView[]> {
    const rows = await this.prisma.couponCode.findMany({
      where: { coupon: { promotionId } },
      include: { coupon: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      kind: row.coupon.kind,
      customerId: row.customerId,
      usageLimitPerCode: row.coupon.usageLimitPerCode,
      usedCount: row.usedCount,
      reservedCount: row.reservedCount,
      isActive: row.isActive,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }));
  }

  async publishedTermsExist(termsVersionId: string): Promise<boolean> {
    const found = await this.prisma.legalDocumentVersion.findFirst({
      where: { id: termsVersionId, publishedAt: { not: null } },
      select: { id: true },
    });
    return found !== null;
  }

  async missingSegments(segmentIds: readonly string[]): Promise<string[]> {
    if (segmentIds.length === 0) return [];
    const found = await this.prisma.segment.findMany({
      where: { id: { in: [...segmentIds] } },
      select: { id: true },
    });
    const ids = new Set(found.map((s) => s.id));
    return segmentIds.filter((id) => !ids.has(id));
  }

  async customerExists(customerId: string): Promise<boolean> {
    return (await this.prisma.customer.count({ where: { id: customerId } })) > 0;
  }
}

/** Clave de la copia de las políticas del ERP en `synced_parameters` (una sola fila). */
export const PROMOTION_POLICIES_KEY = 'approval_policies.ecommerce_promotion';
const POLICIES_VALID_FROM = new Date('2000-01-01T00:00:00Z');

const policySchema = z.object({
  name: z.string(),
  conditions: approvalConditionsSchema,
  priority: z.number().int(),
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
});

/**
 * Políticas de aprobación de promociones (copia de las del ERP). La semilla trae la del ERP
 * («descuento ≥ 30 %») con `source_version` 0, y cada `ApprovalPoliciesChanged` la reemplaza.
 */
@Injectable()
export class PrismaPromotionApprovalPolicies implements PromotionApprovalPolicies {
  constructor(private readonly prisma: PrismaService) {}

  async current(): Promise<SelectablePolicy[]> {
    const row = await this.prisma.syncedParameter.findUnique({
      where: { key_validFrom: { key: PROMOTION_POLICIES_KEY, validFrom: POLICIES_VALID_FROM } },
    });
    return row === null ? [] : z.array(policySchema).parse(row.value);
  }

  async replace(policies: readonly SelectablePolicy[], version: number): Promise<boolean> {
    const value = policies.map(({ name, conditions, priority, validFrom, validTo }) => ({
      name,
      conditions,
      priority,
      validFrom,
      validTo,
    })) as Prisma.InputJsonValue;
    // Un solo UPSERT condicionado: las fotos viejas que lleguen tarde no pisan una nueva.
    const updated = await this.prisma.$executeRaw`
      INSERT INTO synced_parameters (key, valid_from, value, source_version, updated_at)
      VALUES (${PROMOTION_POLICIES_KEY}, ${POLICIES_VALID_FROM}::date, ${JSON.stringify(value)}::jsonb, ${BigInt(version)}, now())
      ON CONFLICT (key, valid_from) DO UPDATE
        SET value = EXCLUDED.value, source_version = EXCLUDED.source_version, updated_at = now()
        WHERE synced_parameters.source_version < EXCLUDED.source_version`;
    return updated === 1;
  }
}
