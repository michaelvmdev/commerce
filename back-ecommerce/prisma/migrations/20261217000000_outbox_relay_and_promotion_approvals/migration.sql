-- Relay del outbox hacia el ERP (ADR 0003) y aprobación de promociones (doc 17 §3.7, doc 03 §9).

-- ─── Outbox: reintentos con espera creciente (también sirve de "lease") ─────
ALTER TABLE "outbox_events" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX "outbox_events_pending_idx";
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events"("next_attempt_at", "occurred_at") WHERE (published_at IS NULL);

-- ─── Promociones: estado de la aprobación ───────────────────────────────────
ALTER TABLE "promotions"
  ADD COLUMN "approval_status" VARCHAR(20),
  ADD COLUMN "approval_comment" TEXT,
  ADD COLUMN "approval_decided_by" VARCHAR(160),
  ADD COLUMN "approval_decided_at" TIMESTAMPTZ(6);

ALTER TABLE "promotions"
  ADD CONSTRAINT "ck_promotions_approval" CHECK (
    (approval_status IS NULL OR approval_status IN ('pending', 'approved', 'rejected', 'withdrawn'))
    -- Esperando aprobación ⇔ solicitud pendiente con su id.
    AND ((status = 'pending_approval') = (approval_status IS NOT DISTINCT FROM 'pending'))
    AND (approval_status IS NULL OR approval_request_id IS NOT NULL)
    AND (approved_at IS NULL OR approval_status = 'approved')
  );
