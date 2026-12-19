-- ════════════════════════════════════════════════════════════════════════════
-- treasury (doc 14 §8 y §9.1): cuentas bancarias de la empresa, lotes de pago con control dual
-- (aprobación de otra persona) y pagos a proveedores registrados con su número de operación, que
-- bajan las cuotas de las cuentas por pagar. Columnas nuevas, numeración y reglas de integridad.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Columnas nuevas ────────────────────────────────────────────────────────
ALTER TABLE "payment_batches"
  ADD COLUMN "company_bank_account_id" UUID,
  ADD COLUMN "status_reason" VARCHAR(500),
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "payment_batches"
  ADD CONSTRAINT "payment_batches_company_bank_account_id_fkey" FOREIGN KEY ("company_bank_account_id")
  REFERENCES "company_bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "supplier_payments"
  ADD COLUMN "failure_reason" VARCHAR(250),
  ADD COLUMN "sent_at" TIMESTAMPTZ(6);

-- ─── Numeración (con huecos) ────────────────────────────────────────────────
CREATE SEQUENCE "payment_batch_number_seq" START 1;
CREATE SEQUENCE "supplier_payment_number_seq" START 1;

-- ─── Cuentas bancarias de la empresa ────────────────────────────────────────
ALTER TABLE "company_bank_accounts"
  ADD CONSTRAINT "ck_company_bank_accounts" CHECK (
    currency IN ('PEN', 'USD')
    AND (kind <> 'detraction' OR currency = 'PEN')
    AND account_number ~ '^[0-9][0-9-]{4,28}[0-9]$'
    AND (cci IS NULL OR cci ~ '^[0-9]{20}$')
    AND (accounting_account IS NULL OR accounting_account ~ '^10[0-9]{1,8}$')
  );

-- ─── Lotes de pago ──────────────────────────────────────────────────────────
ALTER TABLE "payment_batches"
  ADD CONSTRAINT "ck_payment_batches_number" CHECK (number ~ '^LP-[0-9]{6,}$'),
  ADD CONSTRAINT "ck_payment_batches_amounts" CHECK (currency IN ('PEN', 'USD') AND total_cents > 0),
  -- Aprobado o después: siempre con la solicitud de aprobación y su fecha (control dual).
  ADD CONSTRAINT "ck_payment_batches_approval" CHECK (
    (status IN ('draft', 'cancelled'))
    OR approval_request_id IS NOT NULL
  ),
  ADD CONSTRAINT "ck_payment_batches_approved" CHECK (
    (status NOT IN ('approved', 'executing', 'completed') OR approved_at IS NOT NULL)
    AND (status NOT IN ('draft', 'pending_approval') OR approved_at IS NULL)
  ),
  ADD CONSTRAINT "ck_payment_batches_completed" CHECK ((status = 'completed') = (executed_at IS NOT NULL)),
  ADD CONSTRAINT "ck_payment_batches_cancelled" CHECK (
    (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (status <> 'cancelled' OR status_reason IS NOT NULL)
  );

-- ─── Pagos ──────────────────────────────────────────────────────────────────
ALTER TABLE "supplier_payments"
  ADD CONSTRAINT "ck_supplier_payments_number" CHECK (number ~ '^PG-[0-9]{6,}$'),
  ADD CONSTRAINT "ck_supplier_payments_currency" CHECK (currency IN ('PEN', 'USD')),
  -- Hecho en el banco: fecha, medio y número de operación (salvo efectivo).
  ADD CONSTRAINT "ck_supplier_payments_sent" CHECK (
    status NOT IN ('sent', 'confirmed')
    OR (sent_at IS NOT NULL AND payment_date IS NOT NULL
        AND (medium = 'cash' OR operation_number IS NOT NULL))
  ),
  ADD CONSTRAINT "ck_supplier_payments_failed" CHECK ((status = 'failed') = (failure_reason IS NOT NULL));

-- Lo pagado no cambia: monto, proveedor, moneda y cuentas fijos; uno hecho solo pasa a confirmado
-- o anulado, y nada se borra.
CREATE OR REPLACE FUNCTION fn_supplier_payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un pago a proveedor no se borra (%)', OLD.number;
  END IF;
  IF NEW.amount_cents <> OLD.amount_cents OR NEW.supplier_id <> OLD.supplier_id
     OR NEW.currency <> OLD.currency OR NEW.number <> OLD.number
     OR NEW.company_bank_account_id <> OLD.company_bank_account_id
     OR NEW.supplier_bank_account_id IS DISTINCT FROM OLD.supplier_bank_account_id THEN
    RAISE EXCEPTION 'El monto, el proveedor y las cuentas del pago % no cambian', OLD.number;
  END IF;
  IF OLD.status IN ('sent', 'confirmed') AND (
       NEW.status NOT IN ('sent', 'confirmed', 'voided')
       OR NEW.payment_date <> OLD.payment_date
       OR NEW.operation_number IS DISTINCT FROM OLD.operation_number) THEN
    RAISE EXCEPTION 'El pago % ya se hizo en el banco', OLD.number;
  END IF;
  IF OLD.status IN ('failed', 'voided') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'El pago % está cerrado (%)', OLD.number, OLD.status;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_supplier_payments_guard
  BEFORE UPDATE OR DELETE ON "supplier_payments"
  FOR EACH ROW EXECUTE FUNCTION fn_supplier_payments_guard();

-- La asignación pago ↔ cuota se escribe al armar el lote y no se edita.
CREATE TRIGGER trg_payment_allocations_append_only
  BEFORE UPDATE OR DELETE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

-- Una cuota no aparece dos veces en el mismo pago.
CREATE UNIQUE INDEX "payment_allocations_payment_installment_key"
  ON "payment_allocations" ("payment_id", "payable_installment_id");

CREATE INDEX "payment_batches_status_idx" ON "payment_batches" ("status", "scheduled_date");
CREATE INDEX "supplier_payments_batch_idx" ON "supplier_payments" ("batch_id");
