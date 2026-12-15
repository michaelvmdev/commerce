import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ShippingMethod,
  type ShippingMethodDefinition,
  type ShippingMethodProps,
} from '../domain/shipping-method';
import { ShippingZone, type ShippingZoneDefinition, type ShippingZoneProps } from '../domain/shipping-zone';
import {
  SHIPPING_METHOD_REPOSITORY,
  SHIPPING_QUERIES,
  SHIPPING_ZONE_REPOSITORY,
  type ShippingMethodRepository,
  type ShippingQueries,
  type ShippingZoneRepository,
  type ShippingZoneSummary,
} from './ports';

export interface ShippingRef {
  readonly id: string;
  readonly version: number;
}

const codeTaken = (code: string) =>
  DomainError.conflict('shipping.code_taken', `Ya existe otro registro con el código ${code}`, { code });

const versionMismatch = (current: number) =>
  DomainError.conflict(
    'shipping.version_mismatch',
    'Alguien más lo cambió: recarga para ver la versión actual',
    {
      currentVersion: current,
    },
  );

// ─── Métodos ──────────────────────────────────────────────────────────────────

export class SaveShippingMethodCommand {
  /** `id` null = alta; si no, `expectedVersion` es la versión que vio el usuario. */
  constructor(
    readonly id: string | null,
    readonly expectedVersion: number | null,
    readonly definition: ShippingMethodDefinition,
  ) {}
}

@CommandHandler(SaveShippingMethodCommand)
export class SaveShippingMethodHandler implements ICommandHandler<
  SaveShippingMethodCommand,
  Result<ShippingRef, DomainError>
> {
  constructor(
    @Inject(SHIPPING_METHOD_REPOSITORY) private readonly methods: ShippingMethodRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    id,
    expectedVersion,
    definition,
  }: SaveShippingMethodCommand): Promise<Result<ShippingRef, DomainError>> {
    let method: ShippingMethod;
    if (id === null) {
      const created = ShippingMethod.create(this.ids.next(), definition);
      if (!created.ok) return created;
      method = created.value;
    } else {
      const found = await this.methods.findById(id);
      if (found === null)
        return err(DomainError.notFound('shipping.method_not_found', 'El método de envío no existe'));
      if (found.version !== expectedVersion) return err(versionMismatch(found.version));
      const updated = found.update(definition);
      if (!updated.ok) return updated;
      method = found;
    }
    const saved = await this.methods.save(method, id === null ? null : expectedVersion);
    if (saved === 'code_taken') return err(codeTaken(method.snapshot.code));
    return ok({ id: method.id, version: id === null ? 0 : expectedVersion! + 1 });
  }
}

export class ListShippingMethodsQuery {}

@QueryHandler(ListShippingMethodsQuery)
export class ListShippingMethodsHandler implements IQueryHandler<
  ListShippingMethodsQuery,
  ShippingMethodProps[]
> {
  constructor(@Inject(SHIPPING_QUERIES) private readonly queries: ShippingQueries) {}

  execute(): Promise<ShippingMethodProps[]> {
    return this.queries.methods();
  }
}

// ─── Zonas y tarifas ─────────────────────────────────────────────────────────

export class SaveShippingZoneCommand {
  constructor(
    readonly id: string | null,
    readonly expectedVersion: number | null,
    readonly definition: ShippingZoneDefinition,
  ) {}
}

@CommandHandler(SaveShippingZoneCommand)
export class SaveShippingZoneHandler implements ICommandHandler<
  SaveShippingZoneCommand,
  Result<ShippingRef, DomainError>
> {
  constructor(
    @Inject(SHIPPING_ZONE_REPOSITORY) private readonly zones: ShippingZoneRepository,
    @Inject(SHIPPING_QUERIES) private readonly queries: ShippingQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    id,
    expectedVersion,
    definition,
  }: SaveShippingZoneCommand): Promise<Result<ShippingRef, DomainError>> {
    let zone: ShippingZone;
    if (id === null) {
      const created = ShippingZone.create(this.ids.next(), definition);
      if (!created.ok) return created;
      zone = created.value;
    } else {
      const found = await this.zones.findById(id);
      if (found === null) return err(zoneNotFound());
      if (found.version !== expectedVersion) return err(versionMismatch(found.version));
      const updated = found.update(definition);
      if (!updated.ok) return updated;
      zone = found;
    }
    const missing = await this.queries.missingMethodIds(zone.methodIds);
    if (missing.length > 0) {
      return err(
        DomainError.validation(
          'shipping.method_not_found',
          'Una tarifa usa un método de envío que no existe',
          {
            methodIds: missing,
          },
        ),
      );
    }
    const saved = await this.zones.save(zone, id === null ? null : expectedVersion);
    if (saved === 'code_taken') return err(codeTaken(zone.snapshot.code));
    return ok({ id: zone.id, version: id === null ? 0 : expectedVersion! + 1 });
  }
}

const zoneNotFound = () => DomainError.notFound('shipping.zone_not_found', 'La zona de envío no existe');

export class ListShippingZonesQuery {}

@QueryHandler(ListShippingZonesQuery)
export class ListShippingZonesHandler implements IQueryHandler<
  ListShippingZonesQuery,
  ShippingZoneSummary[]
> {
  constructor(@Inject(SHIPPING_QUERIES) private readonly queries: ShippingQueries) {}

  execute(): Promise<ShippingZoneSummary[]> {
    return this.queries.zones();
  }
}

export class GetShippingZoneQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetShippingZoneQuery)
export class GetShippingZoneHandler implements IQueryHandler<
  GetShippingZoneQuery,
  Result<ShippingZoneProps, DomainError>
> {
  constructor(@Inject(SHIPPING_ZONE_REPOSITORY) private readonly zones: ShippingZoneRepository) {}

  async execute({ id }: GetShippingZoneQuery): Promise<Result<ShippingZoneProps, DomainError>> {
    const zone = await this.zones.findById(id);
    return zone === null ? err(zoneNotFound()) : ok(zone.snapshot);
  }
}
