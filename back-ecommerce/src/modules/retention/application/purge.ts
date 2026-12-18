import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ECOMMERCE_RETENTION_RULES,
  type EcommerceRetentionCode,
  RETENTION_LIMITS,
  retentionCutoff,
  type RetentionRule,
  type RetentionRuleOutcome,
  type RetentionRun,
} from '../domain/retention-policy';

/** Aplica una regla a lo más antiguo que `cutoff`, hasta `limit` filas; devuelve cuántas tocó. */
export interface RetentionStore {
  apply(code: EcommerceRetentionCode, cutoff: Date, limit: number): Promise<number>;
}

/** Registro de lo purgado (doc 17 §3.10): una entrada inmutable por corrida. */
export interface RetentionAuditLog {
  record(run: RetentionRun): Promise<void>;
}

export const RETENTION_STORE = Symbol('RetentionStore');
export const RETENTION_AUDIT_LOG = Symbol('RetentionAuditLog');

export class PurgeRetainedDataCommand {
  constructor(
    readonly rules: readonly RetentionRule<EcommerceRetentionCode>[] = ECOMMERCE_RETENTION_RULES,
    readonly limits: { readonly batchSize: number; readonly maxBatchesPerRule: number } = RETENTION_LIMITS,
  ) {}
}

/**
 * Corre todas las reglas en orden, por lotes, hasta vaciar cada una o llegar al tope de la
 * corrida (lo que quede sale en la siguiente). Siempre registra la corrida, también si no tocó
 * nada, para poder demostrar que la purga se ejecuta.
 */
@CommandHandler(PurgeRetainedDataCommand)
export class PurgeRetainedDataHandler implements ICommandHandler<PurgeRetainedDataCommand, RetentionRun> {
  constructor(
    @Inject(RETENTION_STORE) private readonly store: RetentionStore,
    @Inject(RETENTION_AUDIT_LOG) private readonly audit: RetentionAuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: PurgeRetainedDataCommand): Promise<RetentionRun> {
    const startedAt = this.clock.now();
    const outcomes: RetentionRuleOutcome[] = [];
    for (const rule of cmd.rules) {
      const cutoff = retentionCutoff(rule, startedAt);
      let affected = 0;
      let complete = false;
      for (let batch = 0; batch < cmd.limits.maxBatchesPerRule && !complete; batch++) {
        const touched = await this.store.apply(rule.code, cutoff, cmd.limits.batchSize);
        affected += touched;
        complete = touched < cmd.limits.batchSize;
      }
      outcomes.push({
        code: rule.code,
        action: rule.action,
        cutoff: cutoff.toISOString(),
        affected,
        complete,
      });
    }
    const run: RetentionRun = {
      id: this.ids.next(),
      startedAt: startedAt.toISOString(),
      finishedAt: this.clock.now().toISOString(),
      affected: outcomes.reduce((sum, o) => sum + o.affected, 0),
      complete: outcomes.every((o) => o.complete),
      rules: outcomes,
    };
    await this.audit.record(run);
    return run;
  }
}
