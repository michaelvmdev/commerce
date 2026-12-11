-- ════════════════════════════════════════════════════════════════════════════
-- erp_db — reglas de integridad que Prisma no expresa en el esquema:
-- CHECK, ledgers de solo inserción, partida doble, inmutabilidad de asientos y
-- comprobantes, separación de funciones en aprobaciones.
-- Prisma no gestiona CHECK ni triggers, así que no los elimina en migraciones futuras.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Funciones comunes ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fn_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La tabla % es de solo inserción: % no permitido', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

-- Ledger de inventario: los errores se corrigen con otro movimiento, nunca editando.
CREATE TRIGGER trg_stock_movements_append_only
  BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

-- ─── Empresa única ──────────────────────────────────────────────────────────
ALTER TABLE "company"
  ADD CONSTRAINT "ck_company_singleton" CHECK (id = 1),
  ADD CONSTRAINT "ck_company_ruc" CHECK (ruc ~ '^[0-9]{11}$');

-- ─── Vigencias ──────────────────────────────────────────────────────────────
ALTER TABLE "tax_parameters"
  ADD CONSTRAINT "ck_tax_parameters_validity" CHECK (valid_to IS NULL OR valid_to >= valid_from),
  ADD CONSTRAINT "ck_tax_parameters_value" CHECK (value IS NOT NULL OR value_json IS NOT NULL);

ALTER TABLE "business_policies"
  ADD CONSTRAINT "ck_business_policies_validity" CHECK (valid_to IS NULL OR valid_to >= valid_from);

ALTER TABLE "detraction_types"
  ADD CONSTRAINT "ck_detraction_types" CHECK (
    rate_percent > 0 AND rate_percent <= 100 AND minimum_amount_cents >= 0
    AND (valid_to IS NULL OR valid_to >= valid_from)
  );

-- ─── Separación de funciones: nadie aprueba lo que solicitó ─────────────────
CREATE OR REPLACE FUNCTION fn_approval_not_self() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_requester uuid;
BEGIN
  SELECT requested_by_user_id INTO v_requester FROM "approval_requests" WHERE id = NEW.request_id;
  IF v_requester = NEW.decided_by_user_id THEN
    RAISE EXCEPTION 'Separación de funciones: el solicitante no puede decidir su propia aprobación'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_approval_decisions_not_self
  BEFORE INSERT OR UPDATE ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION fn_approval_not_self();

-- ─── Inventario ─────────────────────────────────────────────────────────────
ALTER TABLE "stock_balances"
  ADD CONSTRAINT "ck_stock_balances_non_negative" CHECK (quantity >= 0);

ALTER TABLE "warehouse_stocks"
  ADD CONSTRAINT "ck_warehouse_stocks_non_negative" CHECK (
    on_hand >= 0 AND blocked >= 0 AND reserved >= 0 AND incoming >= 0 AND in_transit >= 0
  ),
  -- No se puede reservar ni ajustar por debajo de lo ya comprometido.
  ADD CONSTRAINT "ck_warehouse_stocks_reserved_le_available" CHECK (reserved <= on_hand - blocked);

ALTER TABLE "stock_summaries"
  ADD CONSTRAINT "ck_stock_summaries_non_negative" CHECK (online_available >= 0 AND network_reserved >= 0);

ALTER TABLE "stock_valuations"
  ADD CONSTRAINT "ck_stock_valuations_non_negative" CHECK (quantity >= 0 AND average_unit_cost >= 0);

ALTER TABLE "stock_movements"
  ADD CONSTRAINT "ck_stock_movements_quantity" CHECK (
    (direction IN ('in', 'out') AND quantity > 0) OR (direction = 'none' AND quantity >= 0)
  ),
  ADD CONSTRAINT "ck_stock_movements_cost" CHECK (unit_cost >= 0);

ALTER TABLE "inventory_document_lines"
  ADD CONSTRAINT "ck_inventory_document_lines_qty" CHECK (quantity >= 0);

ALTER TABLE "stock_reservations"
  ADD CONSTRAINT "ck_stock_reservations_qty" CHECK (quantity > 0),
  ADD CONSTRAINT "ck_stock_reservations_allocated" CHECK (status NOT IN ('allocated', 'consumed') OR warehouse_id IS NOT NULL);

ALTER TABLE "transfer_orders"
  ADD CONSTRAINT "ck_transfer_orders_warehouses" CHECK (from_warehouse_id <> to_warehouse_id);

ALTER TABLE "transfer_order_lines"
  ADD CONSTRAINT "ck_transfer_order_lines_qty" CHECK (
    quantity_requested > 0 AND quantity_shipped >= 0 AND quantity_received >= 0
  );

ALTER TABLE "kit_components"
  ADD CONSTRAINT "ck_kit_components" CHECK (quantity > 0 AND kit_variant_id <> component_variant_id);

ALTER TABLE "uom_conversions"
  ADD CONSTRAINT "ck_uom_conversions_factor" CHECK (factor > 0);

ALTER TABLE "stock_policies"
  ADD CONSTRAINT "ck_stock_policies_abc" CHECK (abc_class IS NULL OR abc_class IN ('A', 'B', 'C'));

-- ─── Precios ────────────────────────────────────────────────────────────────
ALTER TABLE "price_list_entries"
  ADD CONSTRAINT "ck_price_list_entries" CHECK (
    price_cents >= 0 AND min_quantity > 0
    AND (compare_at_price_cents IS NULL OR compare_at_price_cents > price_cents)
    AND (minimum_price_cents IS NULL OR minimum_price_cents >= 0)
  );

-- ─── Compras y cuentas por pagar ────────────────────────────────────────────
ALTER TABLE "purchase_order_lines"
  ADD CONSTRAINT "ck_purchase_order_lines" CHECK (
    quantity > 0 AND unit_price >= 0 AND uom_factor > 0
    AND quantity_received >= 0 AND quantity_invoiced >= 0
  );

ALTER TABLE "goods_receipt_lines"
  ADD CONSTRAINT "ck_goods_receipt_lines" CHECK (
    quantity_received >= 0 AND quantity_accepted >= 0 AND quantity_rejected >= 0
    AND quantity_accepted + quantity_rejected = quantity_received
    AND unit_cost >= 0
  );

ALTER TABLE "supplier_invoices"
  ADD CONSTRAINT "ck_supplier_invoices_amounts" CHECK (
    total_cents >= 0 AND taxable_base_cents >= 0 AND igv_cents >= 0
  ),
  ADD CONSTRAINT "ck_supplier_invoices_tax_period" CHECK (tax_period IS NULL OR tax_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

ALTER TABLE "payables"
  ADD CONSTRAINT "ck_payables_amounts" CHECK (paid_cents >= 0 AND paid_cents <= net_to_pay_cents);

ALTER TABLE "payable_installments"
  ADD CONSTRAINT "ck_payable_installments_amounts" CHECK (amount_cents > 0 AND paid_cents >= 0 AND paid_cents <= amount_cents);

ALTER TABLE "supplier_advances"
  ADD CONSTRAINT "ck_supplier_advances_amounts" CHECK (amount_cents > 0 AND applied_cents >= 0 AND applied_cents <= amount_cents);

ALTER TABLE "detractions"
  ADD CONSTRAINT "ck_detractions_amounts" CHECK (amount_cents > 0 AND base_amount_cents > 0);

-- ─── Tesorería ──────────────────────────────────────────────────────────────
ALTER TABLE "supplier_payments"
  ADD CONSTRAINT "ck_supplier_payments_amounts" CHECK (amount_cents > 0 AND bank_fee_cents >= 0);

ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "ck_payment_allocations_amount" CHECK (amount_cents > 0);

ALTER TABLE "psp_settlements"
  ADD CONSTRAINT "ck_psp_settlements_net" CHECK (
    net_cents = gross_cents - fees_cents - fees_tax_cents - refunds_cents - chargebacks_cents
  );

-- ─── Ventas, facturación y cuentas por cobrar ───────────────────────────────
ALTER TABLE "sales_order_lines"
  ADD CONSTRAINT "ck_sales_order_lines" CHECK (
    quantity > 0 AND quantity_shipped >= 0 AND quantity_invoiced >= 0 AND quantity_returned >= 0
    AND quantity_shipped <= quantity
    AND unit_price_cents >= 0 AND discount_cents >= 0 AND total_cents >= 0
    AND (NOT is_gift OR reference_unit_price_cents IS NOT NULL)
  );

ALTER TABLE "customer_credit_profiles"
  ADD CONSTRAINT "ck_customer_credit_profiles" CHECK (credit_limit_cents >= 0 AND terms_days >= 0);

ALTER TABLE "invoice_series"
  ADD CONSTRAINT "ck_invoice_series" CHECK (next_number > 0 AND series ~ '^[A-Z0-9]{4}$');

ALTER TABLE "invoices"
  ADD CONSTRAINT "ck_invoices_amounts" CHECK (
    number > 0 AND total_cents >= 0 AND igv_cents >= 0 AND taxable_base_cents >= 0
  ),
  ADD CONSTRAINT "ck_invoices_note_reference" CHECK (
    doc_type NOT IN ('nota_credito', 'nota_debito') OR reference_invoice_id IS NOT NULL
  );

ALTER TABLE "invoice_lines"
  ADD CONSTRAINT "ck_invoice_lines" CHECK (quantity > 0 AND unit_value >= 0 AND unit_price >= 0);

ALTER TABLE "receivables"
  ADD CONSTRAINT "ck_receivables_amounts" CHECK (
    total_cents >= 0 AND paid_cents >= 0 AND withheld_cents >= 0 AND balance_cents >= 0
  ),
  ADD CONSTRAINT "ck_receivables_debtor" CHECK (
    (debtor_kind = 'customer' AND customer_id IS NOT NULL)
    OR (debtor_kind IN ('psp', 'marketplace') AND psp_provider IS NOT NULL)
  );

ALTER TABLE "receivable_installments"
  ADD CONSTRAINT "ck_receivable_installments" CHECK (amount_cents > 0 AND paid_cents >= 0 AND paid_cents <= amount_cents);

ALTER TABLE "customer_receipts"
  ADD CONSTRAINT "ck_customer_receipts" CHECK (amount_cents > 0 AND applied_cents >= 0 AND applied_cents <= amount_cents);

ALTER TABLE "receipt_applications"
  ADD CONSTRAINT "ck_receipt_applications" CHECK (amount_cents > 0);

-- Comprobante enviado a SUNAT: sus montos y datos fiscales ya no cambian
-- (se corrige con nota de crédito). Solo cambian estado, respuestas y archivos.
CREATE OR REPLACE FUNCTION fn_invoice_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'El comprobante %-% ya fue emitido: no puede eliminarse (use nota de crédito)', OLD.series, OLD.number
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.doc_type, NEW.series, NEW.number, NEW.issue_date, NEW.customer_doc_type, NEW.customer_doc_number,
        NEW.currency, NEW.taxable_base_cents, NEW.exempt_cents, NEW.unaffected_cents, NEW.free_cents,
        NEW.igv_cents, NEW.total_discount_cents, NEW.total_cents, NEW.reference_invoice_id)
       IS DISTINCT FROM
       (OLD.doc_type, OLD.series, OLD.number, OLD.issue_date, OLD.customer_doc_type, OLD.customer_doc_number,
        OLD.currency, OLD.taxable_base_cents, OLD.exempt_cents, OLD.unaffected_cents, OLD.free_cents,
        OLD.igv_cents, OLD.total_discount_cents, OLD.total_cents, OLD.reference_invoice_id) THEN
      RAISE EXCEPTION 'El comprobante %-% ya fue emitido: sus datos fiscales son inmutables (use nota de crédito)', OLD.series, OLD.number
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_immutable
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION fn_invoice_immutable();

CREATE OR REPLACE FUNCTION fn_invoice_lines_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM "invoices" WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'Las líneas de un comprobante emitido no pueden modificarse'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoice_lines_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON "invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_invoice_lines_immutable();

-- ─── Contabilidad ───────────────────────────────────────────────────────────
ALTER TABLE "accounts"
  ADD CONSTRAINT "ck_accounts_element" CHECK (element BETWEEN 1 AND 9 AND level >= 1);

ALTER TABLE "accounting_periods"
  ADD CONSTRAINT "ck_accounting_periods_month" CHECK (month BETWEEN 0 AND 13);

-- Debe XOR haber, nunca negativos.
ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "ck_journal_entry_lines_amounts" CHECK (
    debit_cents >= 0 AND credit_cents >= 0 AND ((debit_cents = 0) <> (credit_cents = 0))
  );

ALTER TABLE "fixed_assets"
  ADD CONSTRAINT "ck_fixed_assets_amounts" CHECK (
    cost_cents > 0 AND residual_value_cents >= 0 AND residual_value_cents < cost_cents
    AND accumulated_depreciation_cents >= 0
    AND accumulated_depreciation_cents <= cost_cents - residual_value_cents
    AND useful_life_months > 0
  );

-- Asientos: flujo obligatorio draft → (líneas) → posted. Al contabilizar:
-- partida doble y periodo abierto. Contabilizado = inmutable salvo pasar a `reversed`.
CREATE OR REPLACE FUNCTION fn_journal_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_debit       bigint;
  v_credit      bigint;
  v_lines       int;
  v_period      text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'reversed') THEN
      RAISE EXCEPTION 'Asiento contabilizado: no puede eliminarse (use un extorno)'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('posted', 'reversed') THEN
    IF NOT (OLD.status = 'posted' AND NEW.status = 'reversed')
       OR (NEW.period_id, NEW.journal_code, NEW.entry_number, NEW.cuo, NEW.entry_date, NEW.total_debit_cents, NEW.total_credit_cents)
          IS DISTINCT FROM
          (OLD.period_id, OLD.journal_code, OLD.entry_number, OLD.cuo, OLD.entry_date, OLD.total_debit_cents, OLD.total_credit_cents) THEN
      RAISE EXCEPTION 'Asiento contabilizado: es inmutable (solo puede marcarse como extornado)'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'posted' THEN
    SELECT status::text INTO v_period FROM "accounting_periods" WHERE id = NEW.period_id;
    IF v_period <> 'open' THEN
      RAISE EXCEPTION 'No se puede contabilizar en un periodo cerrado' USING ERRCODE = 'check_violation';
    END IF;

    SELECT COALESCE(SUM(debit_cents), 0), COALESCE(SUM(credit_cents), 0), COUNT(*)
      INTO v_debit, v_credit, v_lines
      FROM "journal_entry_lines" WHERE entry_id = NEW.id;

    IF v_lines < 2 OR v_debit = 0 OR v_debit <> v_credit THEN
      RAISE EXCEPTION 'Partida doble: el asiento no cuadra (debe %, haber %, líneas %)', v_debit, v_credit, v_lines
        USING ERRCODE = 'check_violation';
    END IF;

    NEW.total_debit_cents  := v_debit;
    NEW.total_credit_cents := v_credit;
    NEW.posted_at          := COALESCE(NEW.posted_at, now());
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_journal_entries_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_guard();

CREATE OR REPLACE FUNCTION fn_journal_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM "journal_entries" WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);
  IF v_status IN ('posted', 'reversed') THEN
    RAISE EXCEPTION 'Las líneas de un asiento contabilizado no pueden modificarse'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_journal_entry_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "journal_entry_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_journal_lines_guard();
