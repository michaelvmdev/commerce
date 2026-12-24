import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { isPreferenceTopic, maskEmail, type PreferenceTopic } from '../domain/audience';
import { MAX_ALERTS_PER_EMAIL, normalizeAlertEmail, validatePriceThreshold } from '../domain/requests';
import {
  ALERT_SUBSCRIPTIONS,
  type AlertKind,
  type AlertSubscription,
  type AlertSubscriptions,
  MARKETING_CRYPTO,
  type MarketingCrypto,
  PREFERENCE_STORE,
  type PreferenceStore,
  type PreferencesView,
} from './ports';

const customerNotFound = <T>(): Result<T, DomainError> =>
  err(DomainError.notFound('marketing.customer_not_found', 'La cuenta no existe'));
const invalidToken = <T>(): Result<T, DomainError> =>
  err(DomainError.validation('marketing.invalid_unsubscribe_token', 'El enlace de baja no es válido'));

// ─── Centro de preferencias ───────────────────────────────────────────────────

export class GetPreferencesQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(GetPreferencesQuery)
export class GetPreferencesHandler implements IQueryHandler<
  GetPreferencesQuery,
  Result<PreferencesView, DomainError>
> {
  constructor(@Inject(PREFERENCE_STORE) private readonly preferences: PreferenceStore) {}

  async execute(query: GetPreferencesQuery): Promise<Result<PreferencesView, DomainError>> {
    const view = await this.preferences.get(query.customerId);
    return view === null ? customerNotFound() : ok(view);
  }
}

export class UpdatePreferencesCommand {
  constructor(
    readonly customerId: string,
    readonly topics: Readonly<Record<string, boolean>>,
  ) {}
}

/**
 * Cambia los temas (doc 09 §5). El consentimiento general de marketing se da o retira con
 * `PUT /customers/me/consents/marketing_email`: los temas solo afinan qué llega.
 */
@CommandHandler(UpdatePreferencesCommand)
export class UpdatePreferencesHandler implements ICommandHandler<
  UpdatePreferencesCommand,
  Result<PreferencesView, DomainError>
> {
  constructor(@Inject(PREFERENCE_STORE) private readonly preferences: PreferenceStore) {}

  async execute(command: UpdatePreferencesCommand): Promise<Result<PreferencesView, DomainError>> {
    const entries = Object.entries(command.topics);
    const unknown = entries.filter(([topic]) => !isPreferenceTopic(topic)).map(([topic]) => topic);
    if (entries.length === 0 || unknown.length > 0) {
      return err(
        DomainError.validation('marketing.invalid_preferences', 'Temas desconocidos o vacíos', {
          topics: unknown,
        }),
      );
    }
    if (entries.some(([, value]) => typeof value !== 'boolean')) {
      return err(DomainError.validation('marketing.invalid_preferences', 'Cada tema va con true o false'));
    }
    if ((await this.preferences.get(command.customerId)) === null) return customerNotFound();
    await this.preferences.setTopics(
      command.customerId,
      command.topics as Partial<Record<PreferenceTopic, boolean>>,
    );
    return ok((await this.preferences.get(command.customerId))!);
  }
}

// ─── Baja en un clic ──────────────────────────────────────────────────────────

export class GetUnsubscribeQuery {
  constructor(readonly token: string) {}
}

export interface UnsubscribeView {
  readonly email: string;
  readonly subscribed: boolean;
}

@QueryHandler(GetUnsubscribeQuery)
export class GetUnsubscribeHandler implements IQueryHandler<
  GetUnsubscribeQuery,
  Result<UnsubscribeView, DomainError>
> {
  constructor(
    @Inject(MARKETING_CRYPTO) private readonly crypto: MarketingCrypto,
    @Inject(PREFERENCE_STORE) private readonly preferences: PreferenceStore,
  ) {}

  async execute(query: GetUnsubscribeQuery): Promise<Result<UnsubscribeView, DomainError>> {
    const customerId = this.crypto.verifyUnsubscribe(query.token);
    if (customerId === null) return invalidToken();
    const subscription = await this.preferences.subscription(customerId);
    if (subscription === null) return invalidToken();
    return ok({ email: maskEmail(subscription.email), subscribed: subscription.subscribed });
  }
}

export class UnsubscribeCommand {
  constructor(
    readonly token: string,
    readonly ip: string | null,
    readonly userAgent: string | null,
  ) {}
}

/**
 * Baja del marketing con el enlace del correo (RFC 8058: el cliente de correo hace un POST sin
 * sesión). Retira el consentimiento `marketing_email` y deja de enviar flujos y campañas; los
 * transaccionales siguen llegando. Repetirla no cambia nada.
 */
@CommandHandler(UnsubscribeCommand)
export class UnsubscribeHandler implements ICommandHandler<
  UnsubscribeCommand,
  Result<UnsubscribeView, DomainError>
> {
  constructor(
    @Inject(MARKETING_CRYPTO) private readonly crypto: MarketingCrypto,
    @Inject(PREFERENCE_STORE) private readonly preferences: PreferenceStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: UnsubscribeCommand): Promise<Result<UnsubscribeView, DomainError>> {
    const customerId = this.crypto.verifyUnsubscribe(command.token);
    if (customerId === null) return invalidToken();
    const done = await this.preferences.unsubscribe(customerId, this.clock.now(), {
      ip: command.ip,
      userAgent: command.userAgent,
    });
    if (done === null) return invalidToken();
    return ok({ email: maskEmail(done.email), subscribed: false });
  }
}

// ─── Volvió a stock / bajó de precio ──────────────────────────────────────────

export class SubscribeAlertCommand {
  constructor(
    readonly kind: AlertKind,
    readonly variantId: string,
    readonly customerId: string | null,
    readonly email: string | null,
    readonly thresholdCents: number | null,
  ) {}
}

/**
 * El cliente pide un aviso (doc 09 §3, transaccional: no es publicidad, es lo que pidió). Con
 * sesión usa el correo de la cuenta; sin sesión, el que escribe. Repetirlo no duplica.
 */
@CommandHandler(SubscribeAlertCommand)
export class SubscribeAlertHandler implements ICommandHandler<
  SubscribeAlertCommand,
  Result<{ status: 'created' | 'exists' }, DomainError>
> {
  constructor(
    @Inject(ALERT_SUBSCRIPTIONS) private readonly alerts: AlertSubscriptions,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: SubscribeAlertCommand,
  ): Promise<Result<{ status: 'created' | 'exists' }, DomainError>> {
    let email: string;
    if (command.customerId !== null) {
      const own = await this.alerts.customerEmail(command.customerId);
      if (own === null) return customerNotFound();
      email = own;
    } else {
      const normalized = normalizeAlertEmail(command.email ?? '');
      if (!normalized.ok) return normalized;
      email = normalized.value;
    }
    const offer = await this.alerts.variantOffer(command.variantId.toLowerCase());
    if (offer === null) {
      return err(
        DomainError.notFound('marketing.variant_not_found', 'El producto no existe o no está a la venta'),
      );
    }
    let priceAt: number | null = null;
    let threshold: number | null = null;
    if (command.kind === 'back_in_stock') {
      if (offer.purchasable) {
        return err(DomainError.conflict('marketing.already_in_stock', 'El producto ya está disponible'));
      }
    } else {
      if (offer.priceCents === null) {
        return err(DomainError.conflict('marketing.no_price', 'El producto no tiene precio vigente'));
      }
      const checked = validatePriceThreshold(command.thresholdCents, offer.priceCents);
      if (!checked.ok) return checked;
      priceAt = offer.priceCents;
      threshold = checked.value;
    }
    const outcome = await this.alerts.subscribe({
      id: this.ids.next(),
      kind: command.kind,
      variantId: offer.variantId,
      customerId: command.customerId,
      email,
      priceAtSubscriptionCents: priceAt,
      thresholdCents: threshold,
      now: this.clock.now(),
    });
    if (outcome === 'limit') {
      return err(
        DomainError.conflict(
          'marketing.too_many_alerts',
          `Puedes tener hasta ${MAX_ALERTS_PER_EMAIL} avisos pendientes por tipo`,
        ),
      );
    }
    return ok({ status: outcome });
  }
}

export class ListMyAlertsQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(ListMyAlertsQuery)
export class ListMyAlertsHandler implements IQueryHandler<ListMyAlertsQuery, AlertSubscription[]> {
  constructor(@Inject(ALERT_SUBSCRIPTIONS) private readonly alerts: AlertSubscriptions) {}

  execute(query: ListMyAlertsQuery): Promise<AlertSubscription[]> {
    return this.alerts.mine(query.customerId);
  }
}

export class RemoveMyAlertCommand {
  constructor(
    readonly customerId: string,
    readonly kind: AlertKind,
    readonly alertId: string,
  ) {}
}

@CommandHandler(RemoveMyAlertCommand)
export class RemoveMyAlertHandler implements ICommandHandler<
  RemoveMyAlertCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(ALERT_SUBSCRIPTIONS) private readonly alerts: AlertSubscriptions) {}

  async execute(command: RemoveMyAlertCommand): Promise<Result<void, DomainError>> {
    const removed = await this.alerts.remove(command.customerId, command.kind, command.alertId.toLowerCase());
    return removed
      ? ok(undefined)
      : err(DomainError.notFound('marketing.alert_not_found', 'El aviso no existe'));
  }
}
