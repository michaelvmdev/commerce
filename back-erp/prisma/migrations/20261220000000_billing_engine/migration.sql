-- Facturación electrónica (billing, fase 3): envío al PSE con reintentos, enlaces del PSE y
-- reglas de emisión (doc 10 §2, doc 15 §5).

ALTER TABLE "invoices"
  ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6),
  ADD COLUMN "pdf_url" TEXT,
  ADD COLUMN "xml_url" TEXT,
  ADD COLUMN "cdr_url" TEXT;

-- Una boleta/factura vigente por pedido de venta (la rechazada por SUNAT no cuenta) y una sola
-- nota de anulación (motivo 01) por comprobante: hacen idempotente la emisión por eventos.
CREATE UNIQUE INDEX "invoices_sales_order_sale_key" ON "invoices" ("sales_order_id")
  WHERE doc_type IN ('boleta', 'factura') AND status <> 'rejected';

CREATE UNIQUE INDEX "invoices_annulment_key" ON "invoices" ("reference_invoice_id")
  WHERE doc_type = 'nota_credito' AND note_reason_code = '01' AND status <> 'rejected';

-- Cola de envío al PSE.
CREATE INDEX "invoices_pending_idx" ON "invoices" ("next_attempt_at")
  WHERE status IN ('queued', 'sent');

ALTER TABLE "invoices"
  ADD CONSTRAINT "ck_invoices_sent" CHECK (status IN ('draft', 'queued') OR status = 'rejected' OR sent_at IS NOT NULL),
  ADD CONSTRAINT "ck_invoices_accepted" CHECK (status NOT IN ('accepted', 'observed', 'voided') OR accepted_at IS NOT NULL),
  ADD CONSTRAINT "ck_invoices_note_reason" CHECK (
    doc_type NOT IN ('nota_credito', 'nota_debito') OR (note_reason_code IS NOT NULL AND note_reason IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_invoices_totals" CHECK (
    exempt_cents >= 0 AND unaffected_cents >= 0 AND free_cents >= 0 AND total_discount_cents >= 0
    AND total_cents = taxable_base_cents + exempt_cents + unaffected_cents + igv_cents
  );

-- Una nota de crédito nunca supera lo que queda del comprobante que modifica (doc 15 §5.4).
CREATE OR REPLACE FUNCTION fn_credit_note_within_reference() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_reference_total bigint;
  v_credited bigint;
BEGIN
  IF NEW.doc_type <> 'nota_credito' THEN RETURN NEW; END IF;
  SELECT total_cents INTO v_reference_total FROM "invoices" WHERE id = NEW.reference_invoice_id FOR UPDATE;
  SELECT COALESCE(SUM(total_cents), 0) INTO v_credited FROM "invoices"
   WHERE reference_invoice_id = NEW.reference_invoice_id AND doc_type = 'nota_credito'
     AND status <> 'rejected' AND id <> NEW.id;
  IF v_credited + NEW.total_cents > v_reference_total THEN
    RAISE EXCEPTION 'Las notas de crédito (%) superarían el comprobante (%)', v_credited + NEW.total_cents, v_reference_total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_credit_note_within_reference
  BEFORE INSERT ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION fn_credit_note_within_reference();
