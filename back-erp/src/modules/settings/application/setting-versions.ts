import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { ECOMMERCE_SETTING_KEYS, isEcommerceSettingKey } from '@commerce/contracts';
import { limaDate } from '@commerce/peru';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { COMPANY_REPOSITORY, type CompanyRepository } from '../domain/company';
import {
  type NewSettingVersion,
  prepareSettingVersion,
  type Setting,
  settingsSnapshot,
} from '../domain/setting';
import {
  SETTINGS_REPOSITORY,
  type OutboxMessage,
  type SettingsRepository,
} from '../domain/settings.repository';
import { companyProfileChangedMessage, settingsChangedMessage } from './ecommerce-sync';

export class CreateSettingVersionCommand {
  constructor(
    readonly input: NewSettingVersion,
    readonly actorId: string,
  ) {}
}

/**
 * Programa una versión nueva de un parámetro tributario o política (doc 17 §3.6). Si la clave la
 * usa la tienda (`ECOMMERCE_SETTING_KEYS`), en la misma transacción sale `SettingsChanged` con la
 * foto de sus versiones vigentes y futuras.
 */
@CommandHandler(CreateSettingVersionCommand)
export class CreateSettingVersionHandler implements ICommandHandler<
  CreateSettingVersionCommand,
  Result<Setting, DomainError>
> {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input, actorId }: CreateSettingVersionCommand): Promise<Result<Setting, DomainError>> {
    const at = this.clock.now();
    const today = limaDate(at);
    const prepared = prepareSettingVersion(input, today);
    if (!prepared.ok) return prepared;
    const setting = prepared.value;

    const existing = await this.settings.findAll({ kind: setting.kind, key: setting.key });
    if (existing.some((s) => s.validFrom === setting.validFrom)) return err(versionExists(setting));

    const outbox: OutboxMessage[] = [];
    if (isEcommerceSettingKey(setting.key)) {
      const changes = settingsSnapshot([...existing, setting], [setting.key], today);
      outbox.push(settingsChangedMessage(changes, this.ids, at));
    }
    const created = await this.settings.addVersion(setting, { actorId, at }, outbox);
    return created ? ok(setting) : err(versionExists(setting));
  }
}

const versionExists = (s: Setting) =>
  DomainError.conflict(
    'settings.version_exists',
    `«${s.key}» ya tiene una versión que rige desde ${s.validFrom}`,
  );

export class PublishEcommerceSettingsCommand {}

export interface EcommerceSyncResult {
  readonly keys: readonly string[];
  readonly company: boolean;
}

/**
 * Vuelve a enviar a la tienda la foto de sus parámetros y los datos de la empresa: para el primer
 * despliegue o si la tienda perdió la copia. Los eventos son idempotentes (fotos con versión).
 */
@CommandHandler(PublishEcommerceSettingsCommand)
export class PublishEcommerceSettingsHandler implements ICommandHandler<
  PublishEcommerceSettingsCommand,
  EcommerceSyncResult
> {
  constructor(
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(COMPANY_REPOSITORY) private readonly companies: CompanyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(): Promise<EcommerceSyncResult> {
    const at = this.clock.now();
    const changes = settingsSnapshot(await this.settings.findAll(), ECOMMERCE_SETTING_KEYS, limaDate(at));
    const company = await this.companies.get();
    const outbox: OutboxMessage[] = [];
    if (changes.length > 0) outbox.push(settingsChangedMessage(changes, this.ids, at));
    if (company !== null) outbox.push(companyProfileChangedMessage(company, this.ids, at));
    await this.settings.publish(outbox);
    return { keys: [...new Set(changes.map((c) => c.key))], company: company !== null };
  }
}
