-- ════════════════════════════════════════════════════════════════════════════
-- payables — facturas de proveedor registradas desde su XML, cuentas por pagar
-- con cuotas y detracciones (doc 14 §6, §7 y §9.2).
-- ════════════════════════════════════════════════════════════════════════════

ALTER TABLE "supplier_invoices"
  ADD COLUMN "conformity_deadline" DATE,
  ADD COLUMN "approval_status" VARCHAR(12),
  ADD COLUMN "approval_request_id" UUID,
  ADD COLUMN "status_reason" VARCHAR(500),
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6);

-- ─── Factura ────────────────────────────────────────────────────────────────
ALTER TABLE "supplier_invoices"
  ADD CONSTRAINT "ck_supplier_invoices_document" CHECK (
    series ~ '^[A-Z0-9]{4}$' AND number ~ '^[1-9][0-9]{0,7}$'
    AND (doc_type <> 'factura' OR sunat_doc_code = '01')
  ),
  ADD CONSTRAINT "ck_supplier_invoices_currency" CHECK (
    currency IN ('PEN', 'USD')
    AND (exchange_rate IS NULL OR (currency = 'USD' AND exchange_rate > 0))
  ),
  ADD CONSTRAINT "ck_supplier_invoices_totals" CHECK (
    non_taxable_cents >= 0 AND isc_cents >= 0 AND icbper_cents >= 0 AND other_taxes_cents >= 0
    AND (net_pending_cents IS NULL OR (payment_form = 'credito' AND net_pending_cents BETWEEN 0 AND total_cents))
  ),
  -- Aprobación (sin OC o con excepciones): el match aprobado viene de una aprobación.
  ADD CONSTRAINT "ck_supplier_invoices_approval" CHECK (
    (approval_status IS NULL OR approval_status IN ('pending', 'approved', 'rejected'))
    AND (match_status <> 'approved_exception' OR approval_status IS NOT DISTINCT FROM 'approved')
    AND (match_status <> 'matched' OR approval_status IS NULL)
  ),
  -- Factura negociable (Ley 29623): solo al crédito, con plazo; disconformidad con fecha y motivo.
  ADD CONSTRAINT "ck_supplier_invoices_conformity" CHECK (
    (is_negotiable = (conformity_status IS NOT NULL))
    AND (NOT is_negotiable OR (payment_form = 'credito' AND conformity_deadline IS NOT NULL))
    AND ((conformity_status IS NOT DISTINCT FROM 'disconformity') = (disconformity_at IS NOT NULL AND disconformity_reason IS NOT NULL))
  ),
  ADD CONSTRAINT "ck_supplier_invoices_cancelled" CHECK (
    (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (status <> 'cancelled' OR status_reason IS NOT NULL)
  );

-- Un comprobante recibido no se edita ni se borra: solo cambian su estado, la aprobación,
-- la disconformidad y la anulación.
CREATE OR REPLACE FUNCTION fn_supplier_invoices_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'La factura de proveedor %-% no se borra: se anula', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.supplier_id, NEW.doc_type, NEW.sunat_doc_code, NEW.series, NEW.number, NEW.issue_date,
      NEW.currency, NEW.taxable_base_cents, NEW.igv_cents, NEW.non_taxable_cents, NEW.isc_cents,
      NEW.icbper_cents, NEW.other_taxes_cents, NEW.total_cents, NEW.payment_form, NEW.received_at)
     IS DISTINCT FROM
     (OLD.supplier_id, OLD.doc_type, OLD.sunat_doc_code, OLD.series, OLD.number, OLD.issue_date,
      OLD.currency, OLD.taxable_base_cents, OLD.igv_cents, OLD.non_taxable_cents, OLD.isc_cents,
      OLD.icbper_cents, OLD.other_taxes_cents, OLD.total_cents, OLD.payment_form, OLD.received_at) THEN
    RAISE EXCEPTION 'La factura de proveedor %-% no se modifica: se anula', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'La factura de proveedor %-% está anulada', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_supplier_invoices_immutable
  BEFORE UPDATE OR DELETE ON "supplier_invoices"
  FOR EACH ROW EXECUTE FUNCTION fn_supplier_invoices_immutable();

ALTER TABLE "supplier_invoice_lines"
  ADD CONSTRAINT "ck_supplier_invoice_lines" CHECK (
    line_number > 0 AND quantity > 0 AND unit_price >= 0
    AND taxable_base_cents >= 0 AND igv_cents >= 0 AND total_cents = taxable_base_cents + igv_cents
  );

CREATE TRIGGER trg_supplier_invoice_lines_append_only
  BEFORE UPDATE OR DELETE ON "supplier_invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

ALTER TABLE "invoice_matches"
  ADD CONSTRAINT "ck_invoice_matches_result" CHECK (
    result IN ('match', 'price_diff', 'qty_diff', 'no_po', 'no_po_line', 'currency_diff')
    AND (result <> 'price_diff' OR price_difference_cents IS NOT NULL)
    AND (result <> 'qty_diff' OR quantity_difference > 0)
  );

ALTER TABLE "supplier_invoice_files"
  ADD CONSTRAINT "ck_supplier_invoice_files_kind" CHECK (kind IN ('xml', 'pdf', 'cdr', 'other'));

-- ─── Cuenta por pagar ───────────────────────────────────────────────────────
ALTER TABLE "payables"
  ADD CONSTRAINT "ck_payables_net" CHECK (
    total_cents > 0 AND net_to_pay_cents > 0 AND net_to_pay_cents <= total_cents
    AND currency IN ('PEN', 'USD')
    AND ((status = 'on_hold') = (hold_reason IS NOT NULL))
    AND (status <> 'paid' OR paid_cents = net_to_pay_cents)
  );

ALTER TABLE "payable_installments"
  ADD CONSTRAINT "ck_payable_installments_number" CHECK (installment_number > 0);

-- ─── Detracción ─────────────────────────────────────────────────────────────
ALTER TABLE "detraction_types"
  ADD CONSTRAINT "ck_detraction_types_code" CHECK (sunat_code ~ '^[0-9]{3}$');

ALTER TABLE "detractions"
  ADD CONSTRAINT "ck_detractions_deposit" CHECK (
    amount_cents <= base_amount_cents
    AND ((status = 'deposited') = (deposited_at IS NOT NULL AND certificate_number IS NOT NULL))
  );
