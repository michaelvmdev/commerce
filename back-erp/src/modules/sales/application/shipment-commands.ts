import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { Carrier, type CarrierProps } from '../domain/carrier';
import { CARRIER_REPOSITORY, type CarrierRepository } from '../domain/repositories';
import { type DeliveredShipment, SHIPMENT_TRACKING, type ShipmentTracking } from './ports';

// ─── Entrega ────────────────────────────────────────────────────────────────

export class MarkShipmentDeliveredCommand {
  constructor(
    readonly shipmentId: string,
    readonly version: number,
    /** Cuándo se entregó; por defecto, ahora. */
    readonly deliveredAt: Date | null,
    readonly receivedBy: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Registro manual de la entrega (hasta integrar un courier por API). */
@CommandHandler(MarkShipmentDeliveredCommand)
export class MarkShipmentDeliveredHandler implements ICommandHandler<
  MarkShipmentDeliveredCommand,
  Result<DeliveredShipment, DomainError>
> {
  constructor(
    @Inject(SHIPMENT_TRACKING) private readonly tracking: ShipmentTracking,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(command: MarkShipmentDeliveredCommand): Promise<Result<DeliveredShipment, DomainError>> {
    const now = this.clock.now();
    return this.tracking.markDelivered({
      shipmentId: command.shipmentId,
      expectedVersion: command.version,
      deliveredAt: command.deliveredAt ?? now,
      receivedBy: command.receivedBy,
      staff: { userId: command.staff.userId, name: command.staff.name },
      now,
    });
  }
}

// ─── Couriers ───────────────────────────────────────────────────────────────

export class ListCarriersQuery {}

@QueryHandler(ListCarriersQuery)
export class ListCarriersHandler implements IQueryHandler<ListCarriersQuery, CarrierProps[]> {
  constructor(@Inject(CARRIER_REPOSITORY) private readonly carriers: CarrierRepository) {}

  async execute(): Promise<CarrierProps[]> {
    return (await this.carriers.list()).map((carrier) => carrier.snapshot());
  }
}

export class CreateCarrierCommand {
  constructor(
    readonly code: string,
    readonly name: string,
    readonly trackingUrlTemplate: string | null,
  ) {}
}

@CommandHandler(CreateCarrierCommand)
export class CreateCarrierHandler implements ICommandHandler<
  CreateCarrierCommand,
  Result<CarrierProps, DomainError>
> {
  constructor(
    @Inject(CARRIER_REPOSITORY) private readonly carriers: CarrierRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: CreateCarrierCommand): Promise<Result<CarrierProps, DomainError>> {
    const carrier = Carrier.create({
      id: this.ids.next(),
      code: command.code,
      name: command.name,
      trackingUrlTemplate: command.trackingUrlTemplate,
    });
    if (!carrier.ok) return carrier;
    if (!(await this.carriers.create(carrier.value))) {
      return err(
        DomainError.conflict('sales.carrier_code_taken', 'Ya existe un courier con ese código', {
          code: carrier.value.snapshot().code,
        }),
      );
    }
    return ok(carrier.value.snapshot());
  }
}

export class UpdateCarrierCommand {
  constructor(
    readonly carrierId: string,
    readonly name: string,
    readonly trackingUrlTemplate: string | null,
    readonly isActive: boolean,
  ) {}
}

@CommandHandler(UpdateCarrierCommand)
export class UpdateCarrierHandler implements ICommandHandler<
  UpdateCarrierCommand,
  Result<CarrierProps, DomainError>
> {
  constructor(@Inject(CARRIER_REPOSITORY) private readonly carriers: CarrierRepository) {}

  async execute(command: UpdateCarrierCommand): Promise<Result<CarrierProps, DomainError>> {
    const carrier = await this.carriers.findById(command.carrierId);
    if (carrier === null) {
      return err(DomainError.notFound('sales.carrier_not_found', 'El courier no existe'));
    }
    const changed = carrier.update({
      name: command.name,
      trackingUrlTemplate: command.trackingUrlTemplate,
      isActive: command.isActive,
    });
    if (!changed.ok) return changed;
    if (changed.value) await this.carriers.update(carrier);
    return ok(carrier.snapshot());
  }
}
