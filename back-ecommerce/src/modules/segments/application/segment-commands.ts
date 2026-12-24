import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { RFM_SEGMENTS } from '../domain/rfm';
import {
  parseSegmentRules,
  type RawRules,
  type RawSegmentDefinition,
  Segment,
  SEGMENT_LIMITS,
  type SegmentType,
} from '../domain/segment';
import {
  type AddMembersResult,
  type CustomerRef,
  type CustomerSegmentation,
  type MembershipRefresh,
  type RfmDistribution,
  SEGMENT_QUERIES,
  SEGMENT_REPOSITORY,
  type SegmentationStore,
  SEGMENTATION_STORE,
  type SegmentListFilter,
  type SegmentMember,
  type SegmentQueries,
  type SegmentRepository,
  type SegmentSummary,
} from './ports';

const notFound = <T>(): Result<T, DomainError> =>
  err(DomainError.notFound('segments.not_found', 'El segmento no existe'));
const versionMismatch = <T>(currentVersion: number): Result<T, DomainError> =>
  err(
    DomainError.conflict('segments.version_mismatch', 'El segmento cambió mientras lo revisabas; recarga', {
      currentVersion,
    }),
  );
const notStatic = <T>(): Result<T, DomainError> =>
  err(
    DomainError.conflict(
      'segments.not_static',
      'Los miembros de un segmento dinámico salen de sus reglas: no se agregan ni quitan a mano',
    ),
  );

export interface SegmentResult {
  readonly segment: SegmentSummary;
  /** Si se recalculó la membresía en esta operación. */
  readonly refresh: MembershipRefresh | null;
}

async function resultOf(
  queries: SegmentQueries,
  id: string,
  refresh: MembershipRefresh | null,
): Promise<Result<SegmentResult, DomainError>> {
  const segment = await queries.detail(id);
  return segment === null ? notFound() : ok({ segment, refresh });
}

// ─── Crear y editar ───────────────────────────────────────────────────────────

export class CreateSegmentCommand {
  constructor(
    readonly code: string,
    readonly type: SegmentType,
    readonly definition: RawSegmentDefinition,
    readonly staffId: string,
  ) {}
}

/** Segmento nuevo y activo; si es dinámico, calcula sus miembros al instante. */
@CommandHandler(CreateSegmentCommand)
export class CreateSegmentHandler implements ICommandHandler<
  CreateSegmentCommand,
  Result<SegmentResult, DomainError>
> {
  constructor(
    @Inject(SEGMENT_REPOSITORY) private readonly segments: SegmentRepository,
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CreateSegmentCommand): Promise<Result<SegmentResult, DomainError>> {
    const created = Segment.create(this.ids.next(), cmd.code, cmd.type, cmd.definition);
    if (!created.ok) return created;
    const segment = created.value;
    if (!(await this.segments.create(segment, cmd.staffId))) {
      return err(
        DomainError.conflict('segments.code_taken', `Ya hay un segmento con el código ${segment.code}`, {
          code: segment.code,
        }),
      );
    }
    const refresh =
      segment.type === 'dynamic' ? await this.store.refreshMembers(segment.snapshot, this.clock.now()) : null;
    return resultOf(this.queries, segment.id, refresh);
  }
}

export class UpdateSegmentCommand {
  constructor(
    readonly segmentId: string,
    readonly expectedVersion: number,
    readonly definition: RawSegmentDefinition,
    readonly isActive: boolean,
  ) {}
}

/**
 * Cambia nombre, descripción, reglas y si está activo (el código y el tipo no cambian). Un dinámico
 * activo con reglas nuevas, o que se reactiva, recalcula sus miembros al instante.
 */
@CommandHandler(UpdateSegmentCommand)
export class UpdateSegmentHandler implements ICommandHandler<
  UpdateSegmentCommand,
  Result<SegmentResult, DomainError>
> {
  constructor(
    @Inject(SEGMENT_REPOSITORY) private readonly segments: SegmentRepository,
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: UpdateSegmentCommand): Promise<Result<SegmentResult, DomainError>> {
    const segment = await this.segments.findById(cmd.segmentId);
    if (segment === null) return notFound();
    if (segment.version !== cmd.expectedVersion) return versionMismatch(segment.version);
    const updated = segment.update(cmd.definition, cmd.isActive);
    if (!updated.ok) return updated;
    if (updated.value.changed) {
      try {
        await this.segments.save(segment, cmd.expectedVersion);
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) return versionMismatch(cmd.expectedVersion);
        throw error;
      }
    }
    const refresh = updated.value.recompute
      ? await this.store.refreshMembers(segment.snapshot, this.clock.now())
      : null;
    return resultOf(this.queries, segment.id, refresh);
  }
}

// ─── Miembros ─────────────────────────────────────────────────────────────────

export class RecomputeSegmentCommand {
  constructor(readonly segmentId: string) {}
}

/** Recalcula ya los miembros de un dinámico activo (con las métricas de la última corrida). */
@CommandHandler(RecomputeSegmentCommand)
export class RecomputeSegmentHandler implements ICommandHandler<
  RecomputeSegmentCommand,
  Result<SegmentResult, DomainError>
> {
  constructor(
    @Inject(SEGMENT_REPOSITORY) private readonly segments: SegmentRepository,
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RecomputeSegmentCommand): Promise<Result<SegmentResult, DomainError>> {
    const segment = await this.segments.findById(cmd.segmentId);
    if (segment === null) return notFound();
    if (segment.type !== 'dynamic') {
      return err(DomainError.conflict('segments.not_dynamic', 'Solo los segmentos dinámicos se recalculan'));
    }
    if (!segment.isActive) {
      return err(
        DomainError.conflict('segments.inactive', 'El segmento está inactivo: actívalo para recalcularlo'),
      );
    }
    const refresh = await this.store.refreshMembers(segment.snapshot, this.clock.now());
    return resultOf(this.queries, segment.id, refresh);
  }
}

export class AddSegmentMembersCommand {
  constructor(
    readonly segmentId: string,
    readonly emails: readonly string[],
    readonly staffId: string,
  ) {}
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Agrega clientes con cuenta activa, por correo, a un segmento estático. */
@CommandHandler(AddSegmentMembersCommand)
export class AddSegmentMembersHandler implements ICommandHandler<
  AddSegmentMembersCommand,
  Result<AddMembersResult, DomainError>
> {
  constructor(
    @Inject(SEGMENT_REPOSITORY) private readonly segments: SegmentRepository,
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AddSegmentMembersCommand): Promise<Result<AddMembersResult, DomainError>> {
    const emails = [...new Set(cmd.emails.map((e) => e.trim().toLowerCase()).filter((e) => e.length > 0))];
    const invalid = emails.filter((e) => e.length > 254 || !EMAIL.test(e));
    if (emails.length === 0 || emails.length > SEGMENT_LIMITS.membersPerCall || invalid.length > 0) {
      return err(
        DomainError.validation(
          'segments.invalid_members',
          `Envía de 1 a ${SEGMENT_LIMITS.membersPerCall} correos válidos`,
          { invalid: invalid.slice(0, 20) },
        ),
      );
    }
    const segment = await this.segments.findById(cmd.segmentId);
    if (segment === null) return notFound();
    if (segment.type !== 'static') return notStatic();
    return ok(await this.store.addMembers(segment.id, emails, cmd.staffId, this.clock.now()));
  }
}

export class RemoveSegmentMemberCommand {
  constructor(
    readonly segmentId: string,
    readonly customerId: string,
  ) {}
}

@CommandHandler(RemoveSegmentMemberCommand)
export class RemoveSegmentMemberHandler implements ICommandHandler<
  RemoveSegmentMemberCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(SEGMENT_REPOSITORY) private readonly segments: SegmentRepository,
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RemoveSegmentMemberCommand): Promise<Result<void, DomainError>> {
    const segment = await this.segments.findById(cmd.segmentId);
    if (segment === null) return notFound();
    if (segment.type !== 'static') return notStatic();
    if (!(await this.store.removeMember(segment.id, cmd.customerId, this.clock.now()))) {
      return err(DomainError.notFound('segments.member_not_found', 'El cliente no está en el segmento'));
    }
    return ok(undefined);
  }
}

// ─── Corrida nocturna (Vercel Cron) ───────────────────────────────────────────

export interface SegmentationRun {
  readonly customers: number;
  readonly ranked: number;
  readonly segments: number;
  readonly failed: number;
}

export class RunSegmentationCommand {}

/**
 * Recalcula las métricas y el RFM de todos los clientes y luego los miembros de cada dinámico
 * activo, cada uno en su transacción: una falla no frena los demás.
 */
@CommandHandler(RunSegmentationCommand)
export class RunSegmentationHandler implements ICommandHandler<RunSegmentationCommand, SegmentationRun> {
  private readonly logger = new Logger(RunSegmentationHandler.name);

  constructor(
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<SegmentationRun> {
    const metrics = await this.store.refreshMetrics(this.clock.now());
    let segments = 0;
    let failed = 0;
    for (const segment of await this.store.activeDynamic()) {
      try {
        await this.store.refreshMembers(
          { id: segment.id, type: 'dynamic', rules: segment.rules },
          this.clock.now(),
        );
        segments += 1;
      } catch (error) {
        failed += 1;
        this.logger.error(
          `Segmento ${segment.code}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { customers: metrics.customers, ranked: metrics.ranked, segments, failed };
  }
}

// ─── Consultas ────────────────────────────────────────────────────────────────

export class PreviewSegmentRulesQuery {
  constructor(readonly rules: RawRules) {}
}

/** Cuántos clientes (con `profiling`) cumplirían las reglas hoy, sin guardar nada. */
@QueryHandler(PreviewSegmentRulesQuery)
export class PreviewSegmentRulesHandler implements IQueryHandler<
  PreviewSegmentRulesQuery,
  Result<{ count: number; sample: CustomerRef[] }, DomainError>
> {
  constructor(
    @Inject(SEGMENTATION_STORE) private readonly store: SegmentationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    query: PreviewSegmentRulesQuery,
  ): Promise<Result<{ count: number; sample: CustomerRef[] }, DomainError>> {
    const rules = parseSegmentRules(query.rules);
    if (!rules.ok) return rules;
    return ok(await this.store.preview(rules.value, this.clock.now(), 10));
  }
}

export class ListSegmentsQuery {
  constructor(readonly filter: SegmentListFilter) {}
}

@QueryHandler(ListSegmentsQuery)
export class ListSegmentsHandler implements IQueryHandler<
  ListSegmentsQuery,
  { items: SegmentSummary[]; total: number }
> {
  constructor(@Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries) {}

  execute(query: ListSegmentsQuery): Promise<{ items: SegmentSummary[]; total: number }> {
    return this.queries.list(query.filter);
  }
}

export class GetSegmentQuery {
  constructor(readonly segmentId: string) {}
}

@QueryHandler(GetSegmentQuery)
export class GetSegmentHandler implements IQueryHandler<
  GetSegmentQuery,
  Result<SegmentSummary, DomainError>
> {
  constructor(@Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries) {}

  async execute(query: GetSegmentQuery): Promise<Result<SegmentSummary, DomainError>> {
    const segment = await this.queries.detail(query.segmentId);
    return segment === null ? notFound() : ok(segment);
  }
}

export class ListSegmentMembersQuery {
  constructor(
    readonly segmentId: string,
    readonly q: string | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListSegmentMembersQuery)
export class ListSegmentMembersHandler implements IQueryHandler<
  ListSegmentMembersQuery,
  Result<{ items: SegmentMember[]; total: number }, DomainError>
> {
  constructor(@Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries) {}

  async execute(
    query: ListSegmentMembersQuery,
  ): Promise<Result<{ items: SegmentMember[]; total: number }, DomainError>> {
    if ((await this.queries.detail(query.segmentId)) === null) return notFound();
    return ok(await this.queries.members(query.segmentId, query.q, query.page, query.pageSize));
  }
}

export class GetCustomerSegmentationQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(GetCustomerSegmentationQuery)
export class GetCustomerSegmentationHandler implements IQueryHandler<
  GetCustomerSegmentationQuery,
  Result<CustomerSegmentation, DomainError>
> {
  constructor(@Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries) {}

  async execute(query: GetCustomerSegmentationQuery): Promise<Result<CustomerSegmentation, DomainError>> {
    const customer = await this.queries.customer(query.customerId);
    return customer === null
      ? err(DomainError.notFound('segments.customer_not_found', 'El cliente no existe'))
      : ok(customer);
  }
}

export interface RfmOverview {
  readonly computedAt: Date | null;
  readonly ranked: number;
  readonly segments: readonly (RfmDistribution & { readonly name: string; readonly action: string })[];
}

export class GetRfmOverviewQuery {}

/** Clientes por segmento RFM, en el orden de la tabla (con 0 los que no tienen a nadie). */
@QueryHandler(GetRfmOverviewQuery)
export class GetRfmOverviewHandler implements IQueryHandler<GetRfmOverviewQuery, RfmOverview> {
  constructor(@Inject(SEGMENT_QUERIES) private readonly queries: SegmentQueries) {}

  async execute(): Promise<RfmOverview> {
    const { computedAt, ranked, segments } = await this.queries.rfm();
    const bySegment = new Map(segments.map((s) => [s.segment, s]));
    return {
      computedAt,
      ranked,
      segments: RFM_SEGMENTS.map((rule) => ({
        segment: rule.code,
        name: rule.name,
        action: rule.action,
        customers: bySegment.get(rule.code)?.customers ?? 0,
        totalSpentCents: bySegment.get(rule.code)?.totalSpentCents ?? 0,
      })),
    };
  }
}
