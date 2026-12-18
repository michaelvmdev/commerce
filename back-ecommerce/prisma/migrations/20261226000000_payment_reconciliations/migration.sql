-- Conciliación operativa diaria con Culqi (doc 04 §6): cargos y devoluciones de la pasarela contra
-- los pagos y devoluciones de la tienda, un reporte por fecha de Lima.
CREATE TABLE "payment_reconciliations" (
    "date" DATE NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "exceptions" JSONB NOT NULL DEFAULT '[]',
    "runs" INTEGER NOT NULL DEFAULT 1,
    "last_run_at" TIMESTAMPTZ(6) NOT NULL,
    "reviewed_by_staff_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payment_reconciliations_pkey" PRIMARY KEY ("date")
);

CREATE INDEX "payment_reconciliations_status_idx" ON "payment_reconciliations"("status");

ALTER TABLE "payment_reconciliations"
  ADD CONSTRAINT "ck_payment_reconciliations_values" CHECK (
    status IN ('clean', 'exceptions', 'reviewed')
    AND runs > 0
    AND version >= 0
    AND jsonb_typeof(exceptions) = 'array'
    AND jsonb_typeof(summary) = 'object'
    AND (review_notes IS NULL OR length(review_notes) <= 500)
  ),
  -- Revisada ⇔ quién y cuándo; sin diferencias no puede figurar «con excepciones».
  ADD CONSTRAINT "ck_payment_reconciliations_review" CHECK (
    (status = 'reviewed') = (reviewed_at IS NOT NULL)
    AND (status = 'reviewed') = (reviewed_by_staff_id IS NOT NULL)
    AND (status <> 'reviewed' OR reviewed_at >= last_run_at)
    AND (status <> 'clean' OR jsonb_array_length(exceptions) = 0)
    AND (status <> 'exceptions' OR jsonb_array_length(exceptions) > 0)
  );

-- Revisada, ya no cambia (la conciliación de ese día quedó cerrada).
CREATE FUNCTION fn_payment_reconciliations_reviewed_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'reviewed' THEN
    RAISE EXCEPTION 'La conciliación de pagos del % ya se revisó', OLD.date USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payment_reconciliations_reviewed_immutable
  BEFORE UPDATE OR DELETE ON "payment_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION fn_payment_reconciliations_reviewed_immutable();
