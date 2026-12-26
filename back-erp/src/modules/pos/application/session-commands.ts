import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { PosRegister, type RegisterSettings } from '../domain/pos-register';
import { type CashMovementKind, PosSession, type SessionClosing } from '../domain/pos-session';
import {
  POS_POLICY,
  POS_REFERENCE_DATA,
  POS_REGISTER_REPOSITORY,
  POS_SESSION_REPOSITORY,
  type PosPolicy,
  type PosReferenceData,
  type PosRegisterRepository,
  type PosSessionRepository,
  type StaffRef,
} from './ports';

export const POS_MANAGE = 'erp:pos.manage';

export interface VersionRef {
  readonly id: string;
  readonly version: number;
}

const registerNotFound = () => err(DomainError.notFound('pos.register_not_found', 'La caja no existe'));
const sessionNotFound = () =>
  err(DomainError.notFound('pos.session_not_found', 'El turno de caja no existe'));

/** Almacén activo con ubicación por defecto y lista de precios activa con IGV. */
async function checkReferences(
  reference: PosReferenceData,
  settings: RegisterSettings,
): Promise<Result<void, DomainError>> {
  const warehouse = await reference.warehouse(settings.warehouseId);
  if (warehouse === null || !warehouse.isActive || !warehouse.hasDefaultLocation) {
    return err(
      DomainError.validation(
        'pos.warehouse_not_found',
        'El almacén no existe, está inactivo o no tiene ubicación por defecto',
      ),
    );
  }
  if (settings.priceListId !== null) {
    const list = await reference.priceList(settings.priceListId);
    if (list === null || !list.isActive || !list.pricesIncludeTax) {
      return err(
        DomainError.validation(
          'pos.price_list_not_found',
          'La lista de precios no existe, está inactiva o es sin IGV',
        ),
      );
    }
  }
  return ok(undefined);
}

// ─── Cajas ──────────────────────────────────────────────────────────────────

export class CreatePosRegisterCommand {
  constructor(readonly input: { code: string } & RegisterSettings) {}
}

@CommandHandler(CreatePosRegisterCommand)
export class CreatePosRegisterHandler implements ICommandHandler<
  CreatePosRegisterCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(POS_REGISTER_REPOSITORY) private readonly registers: PosRegisterRepository,
    @Inject(POS_REFERENCE_DATA) private readonly reference: PosReferenceData,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreatePosRegisterCommand): Promise<Result<VersionRef, DomainError>> {
    const register = PosRegister.create({ id: this.ids.next(), ...input });
    if (!register.ok) return register;
    const references = await checkReferences(this.reference, input);
    if (!references.ok) return references;
    const created = await this.registers.create(register.value);
    if (!created.ok) return created;
    return ok({ id: register.value.id, version: register.value.version });
  }
}

export class UpdatePosRegisterCommand {
  constructor(
    readonly registerId: string,
    readonly version: number,
    readonly settings: RegisterSettings,
  ) {}
}

@CommandHandler(UpdatePosRegisterCommand)
export class UpdatePosRegisterHandler implements ICommandHandler<
  UpdatePosRegisterCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(POS_REGISTER_REPOSITORY) private readonly registers: PosRegisterRepository,
    @Inject(POS_REFERENCE_DATA) private readonly reference: PosReferenceData,
  ) {}

  async execute(command: UpdatePosRegisterCommand): Promise<Result<VersionRef, DomainError>> {
    const register = await this.registers.findById(command.registerId);
    if (register === null) return registerNotFound();
    if (register.version !== command.version) {
      return err(DomainError.conflict('pos.version_mismatch', 'Otro usuario modificó la caja'));
    }
    const references = await checkReferences(this.reference, command.settings);
    if (!references.ok) return references;
    const updated = register.update(command.settings);
    if (!updated.ok) return updated;
    const saved = await this.registers.save(register, command.version);
    if (!saved.ok) return saved;
    return ok({ id: register.id, version: register.version });
  }
}

// ─── Turnos ─────────────────────────────────────────────────────────────────

export class OpenPosSessionCommand {
  constructor(
    readonly registerId: string,
    readonly openingFloatCents: number,
    readonly cashier: StaffRef,
  ) {}
}

@CommandHandler(OpenPosSessionCommand)
export class OpenPosSessionHandler implements ICommandHandler<
  OpenPosSessionCommand,
  Result<VersionRef & { number: string; previousCashCents: number }, DomainError>
> {
  constructor(
    @Inject(POS_REGISTER_REPOSITORY) private readonly registers: PosRegisterRepository,
    @Inject(POS_SESSION_REPOSITORY) private readonly sessions: PosSessionRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: OpenPosSessionCommand,
  ): Promise<Result<VersionRef & { number: string; previousCashCents: number }, DomainError>> {
    const register = await this.registers.findById(command.registerId);
    if (register === null) return registerNotFound();
    if (!register.snapshot().isActive) {
      return err(DomainError.businessRule('pos.register_inactive', 'La caja está desactivada'));
    }
    const id = this.ids.next();
    const opened = await this.sessions.open(
      ({ number, previousCashCents }) =>
        PosSession.open({
          id,
          number,
          registerId: register.id,
          cashier: command.cashier,
          previousCashCents,
          openingFloatCents: command.openingFloatCents,
          now: this.clock.now(),
        }),
      register.id,
      command.cashier.userId,
    );
    if (!opened.ok) return opened;
    const s = opened.value.snapshot();
    return ok({ id: s.id, version: s.version, number: s.number, previousCashCents: s.previousCashCents });
  }
}

export class RegisterCashMovementCommand {
  constructor(
    readonly sessionId: string,
    readonly input: { kind: CashMovementKind; amountCents: number; reason: string },
    readonly staff: StaffRef,
  ) {}
}

@CommandHandler(RegisterCashMovementCommand)
export class RegisterCashMovementHandler implements ICommandHandler<
  RegisterCashMovementCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(POS_SESSION_REPOSITORY) private readonly sessions: PosSessionRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RegisterCashMovementCommand): Promise<Result<{ id: string }, DomainError>> {
    const session = await this.sessions.findById(command.sessionId);
    if (session === null) return sessionNotFound();
    const operable = session.checkOperable(command.staff.userId);
    if (!operable.ok) return operable;
    const movement = session.checkCashMovement(command.input, await this.sessions.flows(session.id));
    if (!movement.ok) return movement;
    const id = this.ids.next();
    const added = await this.sessions.addMovement(session.id, {
      id,
      ...movement.value,
      createdBy: command.staff,
      at: this.clock.now(),
    });
    return added.ok ? ok({ id }) : added;
  }
}

export class ClosePosSessionCommand {
  constructor(
    readonly sessionId: string,
    readonly version: number,
    readonly input: { countedCashCents: number; depositCents: number; notes: string | null },
    readonly staff: StaffRef & { readonly permissions: readonly string[] },
  ) {}
}

@CommandHandler(ClosePosSessionCommand)
export class ClosePosSessionHandler implements ICommandHandler<
  ClosePosSessionCommand,
  Result<VersionRef & SessionClosing, DomainError>
> {
  constructor(
    @Inject(POS_SESSION_REPOSITORY) private readonly sessions: PosSessionRepository,
    @Inject(POS_POLICY) private readonly policy: PosPolicy,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: ClosePosSessionCommand): Promise<Result<VersionRef & SessionClosing, DomainError>> {
    const session = await this.sessions.findById(command.sessionId);
    if (session === null) return sessionNotFound();
    if (session.version !== command.version) {
      return err(DomainError.conflict('pos.version_mismatch', 'Otro usuario modificó el turno'));
    }
    // Cierra el propio cajero; un supervisor puede cerrar el turno que otro dejó abierto.
    const own = session.snapshot().cashier.userId === command.staff.userId;
    if (!own && !command.staff.permissions.includes(POS_MANAGE)) {
      return err(DomainError.businessRule('pos.not_session_cashier', 'El turno es de otro cajero'));
    }
    const now = this.clock.now();
    const closed = session.close({
      ...command.input,
      closedBy: { userId: command.staff.userId, name: command.staff.name },
      flows: await this.sessions.flows(session.id),
      toleranceCents: await this.policy.cashToleranceCents(limaDate(now)),
      now,
    });
    if (!closed.ok) return closed;
    const saved = await this.sessions.close(session, command.version);
    if (!saved.ok) return saved;
    return ok({ id: session.id, version: session.version, ...closed.value });
  }
}
