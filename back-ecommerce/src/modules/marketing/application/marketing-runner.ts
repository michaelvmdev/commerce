import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock } from '@commerce/kernel';

import { formatLimaDate, formatSoles } from '../../../shared/application/formatting';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { CLOCK } from '../../../shared/application/tokens';
import { marketingBlock } from '../domain/audience';
import { templateCodeOf } from '../domain/campaign';
import { exitReasonFor, type FlowExitReason, FREQUENCY_CAP_POSTPONE_MS, runAt } from '../domain/flow';
import { flowCouponCode } from '../domain/requests';
import {
  ALERT_SUBSCRIPTIONS,
  type AlertKind,
  type AlertSubscriptions,
  AUDIENCE,
  type Audience,
  CAMPAIGN_RUNTIME,
  type CampaignRuntime,
  type DueAlert,
  type DueEnrollment,
  FLOW_COUPONS,
  FLOW_RUNTIME,
  type FlowCoupons,
  type FlowRuntime,
  MARKETING_CRYPTO,
  MARKETING_LINKS,
  MARKETING_SETTINGS,
  type MarketingCrypto,
  type MarketingLinks,
  type MarketingSettingsStore,
  type SendingCampaign,
} from './ports';

export class RunMarketingCommand {}

export interface MarketingRun {
  /** `false` sin el secreto de los enlaces de baja: no sale marketing (los avisos pedidos sí). */
  readonly marketingEnabled: boolean;
  readonly enrolled: number;
  readonly stepsSent: number;
  readonly exited: number;
  readonly postponed: number;
  readonly completed: number;
  readonly campaignsStarted: number;
  readonly campaignMessages: number;
  readonly campaignSkipped: number;
  readonly campaignsFinished: number;
  readonly alertsSent: number;
  readonly failed: number;
}

const LEASE_MS = 10 * 60_000;
const ENROLL_LIMIT = 500;
const DUE_LIMIT = 200;
const CAMPAIGN_BATCH = 500;
const ALERT_LIMIT = 200;
const FAILURE_RETRY_MS = 60 * 60_000;

type StepOutcome = 'sent' | 'exited' | 'postponed' | 'completed';

/**
 * Corrida de marketing (Vercel Cron cada 15 min, doc 09 §4 y §7):
 * 1. inscribe en cada flujo activo a quien cumple su disparador;
 * 2. corre los pasos vencidos, de mayor a menor prioridad del flujo (así el tope semanal lo usa
 *    primero el más importante): salida, consentimiento, tema, supresión y tope; cupón personal si
 *    el paso lo tiene; envío por `Notifier` con la clave `flow:<inscripción>:<paso>`;
 * 3. arranca las campañas programadas y envía hasta 500 destinatarios por corrida;
 * 4. manda los avisos de «volvió a stock» y «bajó de precio» que se cumplen.
 * Una falla no frena el resto.
 */
@CommandHandler(RunMarketingCommand)
export class RunMarketingHandler implements ICommandHandler<RunMarketingCommand, MarketingRun> {
  private readonly logger = new Logger(RunMarketingHandler.name);

  constructor(
    @Inject(MARKETING_SETTINGS) private readonly settings: MarketingSettingsStore,
    @Inject(FLOW_RUNTIME) private readonly flows: FlowRuntime,
    @Inject(AUDIENCE) private readonly audience: Audience,
    @Inject(FLOW_COUPONS) private readonly coupons: FlowCoupons,
    @Inject(MARKETING_CRYPTO) private readonly crypto: MarketingCrypto,
    @Inject(CAMPAIGN_RUNTIME) private readonly campaigns: CampaignRuntime,
    @Inject(ALERT_SUBSCRIPTIONS) private readonly alerts: AlertSubscriptions,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(MARKETING_LINKS) private readonly links: MarketingLinks,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<MarketingRun> {
    const now = this.clock.now();
    const run = {
      marketingEnabled: this.crypto.unsubscribeToken('00000000-0000-0000-0000-000000000000') !== null,
      enrolled: 0,
      stepsSent: 0,
      exited: 0,
      postponed: 0,
      completed: 0,
      campaignsStarted: 0,
      campaignMessages: 0,
      campaignSkipped: 0,
      campaignsFinished: 0,
      alertsSent: 0,
      failed: 0,
    };
    if (run.marketingEnabled) {
      const { weeklyCap } = await this.settings.get();
      await this.enrollAll(now, run);
      await this.runSteps(now, weeklyCap, run);
      await this.sendCampaigns(now, weeklyCap, run);
    } else {
      this.logger.warn('Sin CUSTOMER_TOKEN_SECRET no hay enlaces de baja: no se envía marketing');
    }
    for (const kind of ['back_in_stock', 'price_drop'] as const) await this.sendAlerts(kind, now, run);
    return run;
  }

  // ─── Flujos ───────────────────────────────────────────────────────────────

  private async enrollAll(now: Date, run: { enrolled: number; failed: number }): Promise<void> {
    for (const flow of await this.flows.activeFlows()) {
      try {
        run.enrolled += await this.flows.enroll(flow, now, ENROLL_LIMIT);
      } catch (error) {
        run.failed += 1;
        this.logger.error({ err: error, flow: flow.code }, 'No se pudo inscribir en el flujo');
      }
    }
  }

  private async runSteps(
    now: Date,
    weeklyCap: number,
    run: { stepsSent: number; exited: number; postponed: number; completed: number; failed: number },
  ): Promise<void> {
    const due = await this.flows.due(now, DUE_LIMIT, new Date(now.getTime() + LEASE_MS));
    for (const enrollment of due) {
      try {
        const outcome = await this.runStep(enrollment, now, weeklyCap);
        if (outcome === 'sent') run.stepsSent += 1;
        else if (outcome === 'exited') run.exited += 1;
        else if (outcome === 'postponed') run.postponed += 1;
        else run.completed += 1;
      } catch (error) {
        run.failed += 1;
        this.logger.error({ err: error, enrollment: enrollment.id }, 'Falló un paso del flujo');
        await this.flows
          .advance(enrollment.id, {
            kind: 'postponed',
            nextRunAt: new Date(now.getTime() + FAILURE_RETRY_MS),
          })
          .catch(() => undefined);
      }
    }
  }

  private async runStep(enrollment: DueEnrollment, now: Date, weeklyCap: number): Promise<StepOutcome> {
    const exit = async (reason: FlowExitReason) => {
      await this.flows.advance(enrollment.id, { kind: 'exited', reason, at: now });
      return 'exited' as const;
    };
    if (!enrollment.flowActive) return exit('flow_inactive');
    const step = enrollment.steps[enrollment.currentStep];
    if (step === undefined) {
      await this.flows.advance(enrollment.id, {
        kind: 'completed',
        currentStep: enrollment.currentStep,
        at: now,
      });
      return 'completed';
    }
    if (enrollment.customerId === null) return exit('customer_inactive');
    const profile = await this.audience.recipient(enrollment.customerId, enrollment.topic, now);
    if (profile === null) return exit('anonymized');
    const ownExit = exitReasonFor(enrollment.trigger, await this.flows.exitFacts(enrollment));
    if (ownExit !== null) return exit(ownExit);
    const block = marketingBlock(profile.facts, weeklyCap);
    if (block === 'frequency_cap') {
      await this.flows.advance(enrollment.id, {
        kind: 'postponed',
        nextRunAt: new Date(now.getTime() + FREQUENCY_CAP_POSTPONE_MS),
      });
      return 'postponed';
    }
    if (block !== null) return exit(block);

    const variables: Record<string, unknown> = {
      ...this.baseVariables(profile.customerId),
      firstName: profile.firstName,
    };
    if (step.couponPromotionId !== null && step.couponValidDays !== null) {
      const coupon = await this.coupons.issue({
        promotionId: step.couponPromotionId,
        customerId: profile.customerId,
        code: flowCouponCode(this.crypto.digest(`${enrollment.id}:${step.position}`)),
        validDays: step.couponValidDays,
        now,
      });
      if (coupon === null) return exit('coupon_unavailable');
      variables.couponCode = coupon.code;
      variables.couponDescription = coupon.description;
      variables.couponExpiresOn = formatLimaDate(coupon.expiresAt);
    }
    if (enrollment.contextType === 'cart' && enrollment.contextId !== null) {
      variables.cartUrl = `${this.base()}/carrito`;
      variables.lines = await this.flows.cartLines(enrollment.contextId);
    }
    if (enrollment.contextType === 'order' && enrollment.contextId !== null) {
      variables.orderNumber = (await this.flows.orderNumber(enrollment.contextId)) ?? '';
    }
    const outcome = await this.notifier.notify({
      template: step.templateCode,
      to: profile.email,
      customerId: profile.customerId,
      idempotencyKey: `flow:${enrollment.id}:${step.position}`,
      source: { type: `marketing_flow.${enrollment.flowCode}`, id: enrollment.id },
      variables,
      attribution: { flowEnrollmentId: enrollment.id },
    });
    if (outcome.status === 'suppressed') return exit('suppressed');
    const next = enrollment.steps[enrollment.currentStep + 1];
    await this.flows.advance(
      enrollment.id,
      next === undefined
        ? { kind: 'completed', currentStep: step.position, at: now }
        : { kind: 'advanced', currentStep: step.position, nextRunAt: runAt(now, next.delayMinutes, now) },
    );
    return 'sent';
  }

  // ─── Campañas ─────────────────────────────────────────────────────────────

  private async sendCampaigns(
    now: Date,
    weeklyCap: number,
    run: {
      campaignsStarted: number;
      campaignMessages: number;
      campaignSkipped: number;
      campaignsFinished: number;
      failed: number;
    },
  ): Promise<void> {
    try {
      run.campaignsStarted += await this.campaigns.startDue(now);
    } catch (error) {
      run.failed += 1;
      this.logger.error({ err: error }, 'No se pudieron arrancar las campañas');
    }
    let budget = CAMPAIGN_BATCH;
    for (const campaign of await this.campaigns.sending()) {
      if (budget <= 0) break;
      const recipients = await this.campaigns.pending(campaign.id, budget);
      budget -= recipients.length;
      for (const recipient of recipients) {
        try {
          const sent = await this.sendCampaignMessage(campaign, recipient.customerId, now, weeklyCap);
          if (sent) run.campaignMessages += 1;
          else run.campaignSkipped += 1;
        } catch (error) {
          run.failed += 1;
          this.logger.error({ err: error, campaign: campaign.code }, 'Falló un envío de la campaña');
        }
      }
      if (await this.campaigns.finishIfDone(campaign.id, now)) run.campaignsFinished += 1;
    }
  }

  private async sendCampaignMessage(
    campaign: SendingCampaign,
    customerId: string,
    now: Date,
    weeklyCap: number,
  ): Promise<boolean> {
    const skip = async (reason: string) => {
      await this.campaigns.mark(campaign.id, customerId, { status: 'skipped', reason, logId: null }, now);
      return false;
    };
    const profile = await this.audience.recipient(customerId, campaign.topic, now);
    if (profile === null) return skip('anonymized');
    const block = marketingBlock(profile.facts, weeklyCap);
    if (block !== null) return skip(block);
    const outcome = await this.notifier.notify({
      template: templateCodeOf(campaign.code),
      to: profile.email,
      customerId,
      idempotencyKey: `campaign:${campaign.id}:${customerId}`,
      source: { type: `marketing_campaign.${campaign.code}`, id: campaign.id },
      variables: { ...this.baseVariables(profile.customerId), firstName: profile.firstName },
      attribution: { campaignId: campaign.id },
    });
    if (outcome.status === 'suppressed') return skip('suppressed');
    await this.campaigns.mark(
      campaign.id,
      customerId,
      { status: 'sent', reason: null, logId: outcome.logId },
      now,
    );
    return true;
  }

  // ─── Avisos pedidos por el cliente (transaccionales) ──────────────────────

  private async sendAlerts(
    kind: AlertKind,
    now: Date,
    run: { alertsSent: number; failed: number },
  ): Promise<void> {
    for (const alert of await this.alerts.due(kind, ALERT_LIMIT)) {
      try {
        await this.notifier.notify({
          template: kind,
          to: alert.email,
          customerId: alert.customerId,
          idempotencyKey: `${kind}:${alert.id}`,
          source: { type: `marketing.${kind}`, id: alert.id },
          variables: this.alertVariables(alert),
        });
        await this.alerts.markNotified(kind, alert.id, now);
        run.alertsSent += 1;
      } catch (error) {
        run.failed += 1;
        this.logger.error({ err: error, alert: alert.id }, 'Falló un aviso de stock o precio');
      }
    }
  }

  private alertVariables(alert: DueAlert): Record<string, unknown> {
    const price = alert.offer.priceCents === null ? '' : formatSoles(alert.offer.priceCents);
    return {
      productTitle: alert.offer.productTitle,
      variantDetails: alert.offer.details,
      price,
      previousPrice:
        alert.priceAtSubscriptionCents === null ? '' : formatSoles(alert.priceAtSubscriptionCents),
      productUrl: `${this.base()}/productos/${alert.offer.slug}`,
    };
  }

  // ─── Enlaces ──────────────────────────────────────────────────────────────

  private base(): string {
    return this.links.storefrontUrl.replace(/\/+$/, '');
  }

  private baseVariables(customerId: string): Record<string, unknown> {
    const token = this.crypto.unsubscribeToken(customerId) ?? '';
    return {
      storeUrl: this.base(),
      preferencesUrl: `${this.base()}/cuenta/preferencias`,
      unsubscribeUrl: `${this.base()}/baja?token=${encodeURIComponent(token)}`,
    };
  }
}
