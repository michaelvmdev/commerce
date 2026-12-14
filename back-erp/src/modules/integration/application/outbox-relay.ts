import { type IntegrationEvent, parseIntegrationEvent, type Producer } from '@commerce/contracts';
import { type Clock } from '@commerce/kernel';

/** Evento pendiente en `outbox_events` (el sobre se arma al publicar). */
export interface PendingOutboxEvent {
  readonly id: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly payload: unknown;
  readonly occurredAt: Date;
  readonly correlationId: string | null;
  /** Intentos fallidos previos. */
  readonly attempts: number;
}

export interface OutboxFailure {
  readonly error: string;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
}

/** Puerto de salida: el outbox de la base de datos. */
export interface OutboxStore {
  /**
   * Toma (con "lease" hasta `leaseUntil`) hasta `limit` eventos pendientes cuyo próximo
   * intento ya venció, en orden de ocurrencia. Dos ejecuciones concurrentes no toman el
   * mismo evento.
   */
  claimDue(limit: number, now: Date, leaseUntil: Date, maxAttempts: number): Promise<PendingOutboxEvent[]>;
  markPublished(id: string, at: Date): Promise<void>;
  markFailed(id: string, failure: OutboxFailure): Promise<void>;
}

export type DeliveryOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Puerto de salida: entrega al sistema consumidor (HTTP firmado, ADR 0003). */
export interface EventDelivery {
  deliver(event: IntegrationEvent): Promise<DeliveryOutcome>;
}

export const OUTBOX_STORE = Symbol('OutboxStore');
export const EVENT_DELIVERY = Symbol('EventDelivery');

export interface RelayPolicy {
  readonly batchSize: number;
  /** Tras este número de fallos el evento queda "estacionado" para revisión manual. */
  readonly maxAttempts: number;
  readonly leaseSeconds: number;
  readonly baseDelaySeconds: number;
  readonly maxDelaySeconds: number;
  /** Tiempo máximo de una ejecución: lo no enviado se retoma al vencer el lease. */
  readonly budgetMs: number;
}

export const DEFAULT_RELAY_POLICY: RelayPolicy = {
  batchSize: 25,
  maxAttempts: 10,
  leaseSeconds: 120,
  baseDelaySeconds: 30,
  maxDelaySeconds: 3600,
  budgetMs: 45_000,
};

/** Espera exponencial: 30 s, 1 min, 2 min, 4 min… hasta 1 h. */
export function retryDelaySeconds(attempts: number, policy: RelayPolicy = DEFAULT_RELAY_POLICY): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(policy.baseDelaySeconds * 2 ** exponent, policy.maxDelaySeconds);
}

export interface RelayReport {
  readonly claimed: number;
  readonly published: number;
  readonly failed: number;
  /** Fallaron por última vez (o son inválidos): requieren revisión. */
  readonly parked: number;
}

/**
 * Relay del outbox: publica los eventos pendientes al consumidor y registra el resultado.
 * Entrega "al menos una vez": el consumidor deduplica por `eventId` y descarta versiones
 * atrasadas, por eso no hace falta un orden estricto entre reintentos.
 */
export class OutboxRelay {
  constructor(
    private readonly store: OutboxStore,
    private readonly delivery: EventDelivery,
    private readonly clock: Clock,
    private readonly producer: Producer,
    private readonly policy: RelayPolicy = DEFAULT_RELAY_POLICY,
  ) {}

  async runOnce(): Promise<RelayReport> {
    const started = this.clock.now();
    const leaseUntil = new Date(started.getTime() + this.policy.leaseSeconds * 1000);
    const events = await this.store.claimDue(
      this.policy.batchSize,
      started,
      leaseUntil,
      this.policy.maxAttempts,
    );
    let published = 0;
    let failed = 0;
    let parked = 0;

    for (const pending of events) {
      if (this.clock.now().getTime() - started.getTime() > this.policy.budgetMs) break;

      const parsed = parseIntegrationEvent(this.envelope(pending));
      if (!parsed.ok) {
        // Un evento inválido es un bug del productor: reintentar no lo arregla.
        await this.store.markFailed(pending.id, {
          error: `invalid_event: ${parsed.issues.join('; ')}`.slice(0, 2000),
          attempts: this.policy.maxAttempts,
          nextAttemptAt: this.clock.now(),
        });
        parked += 1;
        continue;
      }

      const outcome = await this.delivery.deliver(parsed.event);
      const now = this.clock.now();
      if (outcome.ok) {
        await this.store.markPublished(pending.id, now);
        published += 1;
        continue;
      }
      const attempts = pending.attempts + 1;
      await this.store.markFailed(pending.id, {
        error: outcome.error.slice(0, 2000),
        attempts,
        nextAttemptAt: new Date(now.getTime() + retryDelaySeconds(attempts, this.policy) * 1000),
      });
      if (attempts >= this.policy.maxAttempts) parked += 1;
      else failed += 1;
    }

    return { claimed: events.length, published, failed, parked };
  }

  private envelope(pending: PendingOutboxEvent): Record<string, unknown> {
    return {
      eventId: pending.id,
      eventType: pending.eventType,
      eventVersion: pending.eventVersion,
      producer: this.producer,
      occurredAt: pending.occurredAt.toISOString(),
      ...(pending.correlationId === null ? {} : { correlationId: pending.correlationId }),
      payload: pending.payload,
    };
  }
}

/** Puerto: ejecutar trabajo después de responder (en Vercel, `waitUntil`). */
export interface BackgroundTasks {
  run(task: Promise<unknown>): void;
}

export const BACKGROUND_TASKS = Symbol('BackgroundTasks');

/**
 * Dispara el relay tras una escritura sin bloquear la respuesta. Si ya hay una ejecución
 * en curso en esta instancia, agenda UNA más al terminar (los eventos nuevos pudieron
 * llegar después de que la ejecución actual tomó su lote).
 */
export class RelayTrigger {
  private running = false;
  private again = false;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly background: BackgroundTasks,
    private readonly onError: (error: unknown) => void,
  ) {}

  trigger(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.background.run(this.loop());
  }

  private async loop(): Promise<void> {
    try {
      do {
        this.again = false;
        await this.relay.runOnce();
      } while (this.again);
    } catch (error) {
      this.onError(error);
    } finally {
      this.running = false;
    }
  }
}
