import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, ok, type Clock, type Result } from '@commerce/kernel';
import { limaDate, type IsoDate } from '@commerce/peru';
import { CLOCK } from '../../../shared/application/tokens';
import { selectEffective, type Setting, type SettingKind } from '../domain/setting';
import { SETTINGS_REPOSITORY, type SettingsRepository } from '../domain/settings.repository';

/** Parámetros vigentes en una fecha (por defecto, hoy en Lima). */
export class GetEffectiveSettingsQuery {
  constructor(readonly date?: IsoDate) {}
}

export interface EffectiveSettings {
  readonly date: IsoDate;
  readonly settings: Setting[];
}

@QueryHandler(GetEffectiveSettingsQuery)
export class GetEffectiveSettingsHandler implements IQueryHandler<
  GetEffectiveSettingsQuery,
  EffectiveSettings
> {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly repository: SettingsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ date }: GetEffectiveSettingsQuery): Promise<EffectiveSettings> {
    const on = date ?? limaDate(this.clock.now());
    return { date: on, settings: selectEffective(await this.repository.findAll(), on) };
  }
}

/** Un parámetro concreto vigente en una fecha. */
export class GetEffectiveSettingQuery {
  constructor(
    readonly kind: SettingKind,
    readonly key: string,
    readonly date?: IsoDate,
  ) {}
}

@QueryHandler(GetEffectiveSettingQuery)
export class GetEffectiveSettingHandler implements IQueryHandler<
  GetEffectiveSettingQuery,
  Result<Setting, DomainError>
> {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly repository: SettingsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ kind, key, date }: GetEffectiveSettingQuery): Promise<Result<Setting, DomainError>> {
    const on = date ?? limaDate(this.clock.now());
    const [effective] = selectEffective(await this.repository.findAll({ kind, key }), on);
    return effective
      ? ok(effective)
      : err(
          DomainError.notFound('setting.not_effective', `No hay un valor vigente para ${key} en ${on}`, {
            kind,
            key,
            date: on,
          }),
        );
  }
}

/** Todas las versiones de un parámetro (pasadas, vigente y futuras), por fecha de inicio. */
export class ListSettingVersionsQuery {
  constructor(
    readonly kind: SettingKind,
    readonly key: string,
  ) {}
}

@QueryHandler(ListSettingVersionsQuery)
export class ListSettingVersionsHandler implements IQueryHandler<ListSettingVersionsQuery, Setting[]> {
  constructor(@Inject(SETTINGS_REPOSITORY) private readonly repository: SettingsRepository) {}

  async execute({ kind, key }: ListSettingVersionsQuery): Promise<Setting[]> {
    const versions = await this.repository.findAll({ kind, key });
    return [...versions].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  }
}
