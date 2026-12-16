-- Motor común de aprobaciones (doc 17 §3.7): la solicitud guarda una copia de la política con la
-- que se abrió, concurrencia optimista, una sola pendiente por documento y decisiones inmutables.

-- ─── Políticas ──────────────────────────────────────────────────────────────
ALTER TABLE "approval_policies"
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "approval_policies"
  ADD CONSTRAINT "ck_approval_policies" CHECK (
    document_type ~ '^[a-z][a-z0-9_]{1,59}$'
    AND length(btrim(name)) > 0
    AND jsonb_typeof(conditions) = 'object'
    AND jsonb_typeof(levels) = 'array'
    AND jsonb_array_length(levels) BETWEEN 1 AND 5
    AND priority BETWEEN -1000 AND 1000
    AND (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
  );

-- ─── Solicitudes ────────────────────────────────────────────────────────────
ALTER TABLE "approval_requests"
  ADD COLUMN "discount_percent" DECIMAL(5,2),
  ADD COLUMN "policy_name" VARCHAR(160),
  ADD COLUMN "levels" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "requires_2fa" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "cancel_reason" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "ck_approval_requests" CHECK (
    system IN ('erp', 'ecommerce')
    AND (amount_cents IS NULL OR amount_cents >= 0)
    AND (currency IS NULL OR currency IN ('PEN', 'USD'))
    AND (discount_percent IS NULL OR discount_percent BETWEEN 0 AND 100)
    AND jsonb_typeof(levels) = 'array'
    AND current_level >= 1
    -- Pendiente ⇔ sin fecha de decisión; pendiente exige al menos un nivel.
    AND ((status = 'pending') = (decided_at IS NULL))
    AND (status <> 'pending' OR jsonb_array_length(levels) >= 1)
    AND (cancel_reason IS NULL OR status = 'cancelled')
  );

-- A lo más una solicitud pendiente por documento.
CREATE UNIQUE INDEX "approval_requests_one_pending_idx"
  ON "approval_requests" ("system", "document_type", "document_id")
  WHERE status = 'pending';

-- ─── Decisiones: solo inserción ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fn_approval_decisions_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Las decisiones de aprobación no se modifican ni se borran'
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER trg_approval_decisions_immutable
  BEFORE UPDATE OR DELETE ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION fn_approval_decisions_immutable();

-- Una decisión solo sobre una solicitud pendiente y en su nivel actual.
CREATE OR REPLACE FUNCTION fn_approval_decision_on_pending() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status approval_status;
  v_level smallint;
BEGIN
  SELECT status, current_level INTO v_status, v_level FROM "approval_requests" WHERE id = NEW.request_id;
  IF v_status IS DISTINCT FROM 'pending' OR v_level IS DISTINCT FROM NEW.level THEN
    RAISE EXCEPTION 'Solo se decide una solicitud pendiente y en su nivel actual'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_approval_decisions_on_pending
  BEFORE INSERT ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION fn_approval_decision_on_pending();
