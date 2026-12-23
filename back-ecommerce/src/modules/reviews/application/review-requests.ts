import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock } from '@commerce/kernel';

import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { CLOCK } from '../../../shared/application/tokens';
import { REVIEW_REQUEST_STORE, type ReviewRequestStore } from './ports';

/**
 * Cuándo pedir la reseña (doc 07 §1.3): tras la entrega y algunos días de uso. Un pedido entregado
 * hace más de `windowDays` ya no se pide (la experiencia está lejos). Un correo por pedido, sin
 * recordatorio por ahora.
 */
export const REVIEW_REQUEST_POLICY = { delayDays: 5, windowDays: 30, batchSize: 100 } as const;

export interface ReviewRequestSettings {
  readonly storefrontUrl: string;
}

export const REVIEW_REQUEST_SETTINGS = Symbol('ReviewRequestSettings');

export interface SendReviewRequestsResult {
  readonly candidates: number;
  readonly sent: number;
  /** Ya enviado antes, dirección suprimida o plantilla desactivada. */
  readonly skipped: number;
  readonly failed: number;
}

export class SendReviewRequestsCommand {}

const DAY = 86_400_000;

/**
 * Vercel Cron diario: a cada pedido de un cliente con cuenta que terminó de entregarse hace al menos
 * 5 días (y no más de 30), le pide reseñar lo que recibió y aún no reseñó (plantilla
 * `review_request`, clave `review_request:<pedido>`). Cada pedido queda en `review_requests` con el
 * resultado, así no se vuelve a elegir; un envío fallido lo reintenta `notifications`.
 */
@CommandHandler(SendReviewRequestsCommand)
export class SendReviewRequestsHandler implements ICommandHandler<
  SendReviewRequestsCommand,
  SendReviewRequestsResult
> {
  constructor(
    @Inject(REVIEW_REQUEST_STORE) private readonly store: ReviewRequestStore,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(REVIEW_REQUEST_SETTINGS) private readonly settings: ReviewRequestSettings,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<SendReviewRequestsResult> {
    const now = this.clock.now();
    const candidates = await this.store.candidates(
      new Date(now.getTime() - REVIEW_REQUEST_POLICY.windowDays * DAY),
      new Date(now.getTime() - REVIEW_REQUEST_POLICY.delayDays * DAY),
      REVIEW_REQUEST_POLICY.batchSize,
    );
    const base = this.settings.storefrontUrl.replace(/\/+$/, '');
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const candidate of candidates) {
      const outcome = await this.notifier.notify({
        template: 'review_request',
        to: candidate.email,
        customerId: candidate.customerId,
        idempotencyKey: `review_request:${candidate.orderId}`,
        source: { type: 'order', id: candidate.orderId },
        variables: {
          customerName: candidate.firstName ?? 'cliente',
          orderNumber: `#${candidate.orderNumber}`,
          products: candidate.products.map((product) => ({
            title: product.title,
            url: `${base}/cuenta/resenas?producto=${product.productId}`,
          })),
          reviewUrl: `${base}/cuenta/resenas`,
        },
      });
      await this.store.record(candidate, outcome.status, outcome.logId, now);
      if (outcome.status === 'sent') sent += 1;
      else if (outcome.status === 'failed') failed += 1;
      else skipped += 1;
    }
    return { candidates: candidates.length, sent, skipped, failed };
  }
}
