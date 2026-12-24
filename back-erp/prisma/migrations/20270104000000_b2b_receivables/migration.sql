-- Venta directa B2B, parte 2 (doc 15 §5.2, §6.2, §8.2, §8.4 y §9.1): factura por despacho al
-- contado o al crédito con sus cuotas, cuenta por cobrar al cliente con las mismas cuotas, cobros
-- aplicados a cuotas, partidas por identificar y la secuencia de cobranza.

-- ─── Factura por despacho ───────────────────────────────────────────────────
-- La venta directa factura cada despacho (doc 15 §5.3): una factura vigente por despacho; el
-- e-commerce sigue con una por pedido.
ALTER TABLE "invoices"
  ADD COLUMN "shipment_id" UUID CONSTRAINT "invoices_shipment_id_fkey" REFERENCES "shipments" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD COLUMN "withholding_cents" BIGINT NOT NULL DEFAULT 0;

DROP INDEX "invoices_sales_order_sale_key";
CREATE UNIQUE INDEX "invoices_sales_order_sale_key" ON "invoices" ("sales_order_id")
  WHERE doc_type IN ('boleta', 'factura') AND status <> 'rejected' AND shipment_id IS NULL;
CREATE UNIQUE INDEX "invoices_shipment_sale_key" ON "invoices" ("shipment_id")
  WHERE doc_type IN ('boleta', 'factura') AND status <> 'rejected' AND shipment_id IS NOT NULL;

-- Al crédito (§5.2): solo facturas, con el monto neto pendiente (total − retención) y cuotas que
-- lo suman (el trigger de abajo lo revisa al salir del borrador). Al contado no lleva monto neto.
ALTER TABLE "invoices"
  ADD CONSTRAINT "ck_invoices_payment_form" CHECK (
    withholding_cents >= 0 AND withholding_cents <= total_cents
    AND (
      (payment_form = 'contado' AND net_pending_cents IS NULL)
      OR (payment_form = 'credito' AND doc_type = 'factura' AND net_pending_cents > 0
          AND net_pending_cents = total_cents - withholding_cents)
    )
  );

ALTER TABLE "invoice_installments"
  ADD CONSTRAINT "ck_invoice_installments" CHECK (installment_number >= 1 AND amount_cents > 0);

-- Las cuotas solo se escriben en borrador y, al salir de él, suman el monto neto pendiente.
CREATE OR REPLACE FUNCTION fn_invoice_installments_draft_only() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM "invoices" WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Las cuotas de un comprobante solo cambian en borrador' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_invoice_installments_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON "invoice_installments"
  FOR EACH ROW EXECUTE FUNCTION fn_invoice_installments_draft_only();

CREATE OR REPLACE FUNCTION fn_invoice_installments_match() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_sum bigint;
BEGIN
  IF OLD.status <> 'draft' OR NEW.status = 'draft' THEN RETURN NEW; END IF;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_sum FROM "invoice_installments" WHERE invoice_id = NEW.id;
  IF NEW.payment_form = 'credito' AND v_sum <> NEW.net_pending_cents THEN
    RAISE EXCEPTION 'Las cuotas (%) no suman el monto neto pendiente (%)', v_sum, NEW.net_pending_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.payment_form = 'contado' AND v_sum <> 0 THEN
    RAISE EXCEPTION 'Una factura al contado no lleva cuotas' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_installments_match
  BEFORE UPDATE OF status ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION fn_invoice_installments_match();

-- ─── Cuenta por cobrar al cliente ──────────────────────────────────────────
-- Una por factura, con cliente, vencimiento (el de la última cuota) y cuotas que suman lo que
-- falta cobrar (total − retención anticipada).
ALTER TABLE "receivables"
  ADD CONSTRAINT "ck_receivables_customer" CHECK (
    debtor_kind <> 'customer' OR (customer_id IS NOT NULL AND invoice_id IS NOT NULL AND due_date IS NOT NULL)
  );

CREATE INDEX "receivable_installments_open_idx" ON "receivable_installments" ("due_date")
  WHERE status IN ('open', 'partially_paid');

-- ─── Cobros ─────────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS "customer_receipt_number_seq";

ALTER TABLE "customer_receipts"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

-- Por identificar ⇔ sin cliente; aplicado ⇔ todo aplicado. En PEN (USD pendiente). Número de
-- operación obligatorio salvo efectivo.
ALTER TABLE "customer_receipts"
  ADD CONSTRAINT "ck_customer_receipts_values" CHECK (
    number ~ '^COB-[0-9]{6,}$'
    AND currency = 'PEN'
    AND medium IN ('transfer', 'deposit', 'check', 'cash')
    AND (medium = 'cash' OR operation_number IS NOT NULL)
    AND NOT is_advance
  ),
  ADD CONSTRAINT "ck_customer_receipts_status" CHECK (
    (status = 'unidentified') = (customer_id IS NULL)
    AND (status <> 'unidentified' OR applied_cents = 0)
    AND (status <> 'identified' OR applied_cents = 0)
    AND (status <> 'partially_applied' OR (applied_cents > 0 AND applied_cents < amount_cents))
    AND (status <> 'applied' OR applied_cents = amount_cents)
    AND status <> 'voided'
  );

-- Un cobro no cambia de cliente ni de monto, y no se borra (se anularía con su motivo: pendiente).
CREATE OR REPLACE FUNCTION fn_customer_receipts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un cobro no se borra' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount_cents <> OLD.amount_cents OR NEW.number <> OLD.number OR NEW.receipt_date <> OLD.receipt_date
     OR NEW.medium <> OLD.medium OR NEW.operation_number IS DISTINCT FROM OLD.operation_number
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
     OR NEW.applied_cents < OLD.applied_cents THEN
    RAISE EXCEPTION 'El cobro % no cambia (solo se identifica y se aplica)', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_customer_receipts_guard
  BEFORE UPDATE OR DELETE ON "customer_receipts"
  FOR EACH ROW EXECUTE FUNCTION fn_customer_receipts_guard();

-- Aplicaciones solo de inserción, del mismo cliente que la cuenta y sin pasar el saldo de la cuota.
CREATE OR REPLACE FUNCTION fn_receipt_applications_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_receipt_customer uuid;
  v_receivable_customer uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Una aplicación de cobro no se modifica ni se borra' USING ERRCODE = 'check_violation';
  END IF;
  SELECT customer_id INTO v_receipt_customer FROM "customer_receipts" WHERE id = NEW.receipt_id;
  SELECT r.customer_id INTO v_receivable_customer
    FROM "receivable_installments" i JOIN "receivables" r ON r.id = i.receivable_id
   WHERE i.id = NEW.receivable_installment_id;
  IF v_receipt_customer IS NULL OR v_receipt_customer IS DISTINCT FROM v_receivable_customer THEN
    RAISE EXCEPTION 'El cobro y la cuota son de clientes distintos' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_receipt_applications_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "receipt_applications"
  FOR EACH ROW EXECUTE FUNCTION fn_receipt_applications_guard();

CREATE UNIQUE INDEX "receipt_applications_receipt_installment_key"
  ON "receipt_applications" ("receipt_id", "receivable_installment_id");

-- ─── Cobranza ───────────────────────────────────────────────────────────────
-- Cada paso de la secuencia se hace una sola vez por cuenta (el Cron es idempotente).
ALTER TABLE "collection_actions"
  ADD COLUMN "dunning_step_id" UUID CONSTRAINT "collection_actions_dunning_step_id_fkey" REFERENCES "dunning_steps" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "collection_actions_dunning_step_key"
  ON "collection_actions" ("receivable_id", "dunning_step_id") WHERE dunning_step_id IS NOT NULL;

ALTER TABLE "collection_actions"
  ADD CONSTRAINT "ck_collection_actions" CHECK (
    (promise_date IS NULL) = (promise_amount_cents IS NULL)
    AND (promise_amount_cents IS NULL OR promise_amount_cents > 0)
    AND (dunning_step_id IS NOT NULL OR performed_by_user_id IS NOT NULL)
  );

-- Historial inmutable (también sustenta la cobranza dudosa, §8.5).
CREATE OR REPLACE FUNCTION fn_collection_actions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Una gestión de cobranza no se modifica ni se borra' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER trg_collection_actions_append_only
  BEFORE UPDATE OR DELETE ON "collection_actions"
  FOR EACH ROW EXECUTE FUNCTION fn_collection_actions_append_only();

ALTER TABLE "dunning_steps"
  ADD CONSTRAINT "ck_dunning_steps" CHECK (offset_days BETWEEN -30 AND 365);

-- Una sola política por defecto.
CREATE UNIQUE INDEX "dunning_policies_default_key" ON "dunning_policies" ("is_default") WHERE is_default;
