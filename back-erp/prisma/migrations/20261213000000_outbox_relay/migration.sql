-- Relay del outbox (ADR 0003): reintentos con espera creciente y "lease" para que dos
-- ejecuciones (tras la request y el Cron) no tomen el mismo evento a la vez.
ALTER TABLE "outbox_events" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX "outbox_events_pending_idx";
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events"("next_attempt_at", "occurred_at") WHERE (published_at IS NULL);
