-- Importaciones (doc 20): expediente con sus OC, DAM con sus tributos y pago, gastos de la importación y
-- liquidación que revaloriza el inventario (cost_revaluation); factura del exterior en payables y pago de la
-- DAM en la conciliación bancaria.

ALTER TABLE "inventory_document_lines" ADD COLUMN     "value_cents" BIGINT;

CREATE TABLE "import_files" (
    "id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "incoterm" VARCHAR(3),
    "transport_mode" VARCHAR(10) NOT NULL,
    "transport_document" VARCHAR(40),
    "origin_country" CHAR(2),
    "expected_arrival" DATE,
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "notes" VARCHAR(500),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" VARCHAR(500),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "import_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "import_file_orders" (
    "import_file_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,

    CONSTRAINT "import_file_orders_pkey" PRIMARY KEY ("import_file_id","purchase_order_id")
);

CREATE TABLE "customs_declarations" (
    "id" UUID NOT NULL,
    "import_file_id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "declared_on" DATE NOT NULL,
    "customs_agent_supplier_id" UUID,
    "exchange_rate" DECIMAL(12,6) NOT NULL,
    "fob_usd_cents" BIGINT NOT NULL,
    "freight_usd_cents" BIGINT NOT NULL DEFAULT 0,
    "insurance_usd_cents" BIGINT NOT NULL DEFAULT 0,
    "ad_valorem_cents" BIGINT NOT NULL DEFAULT 0,
    "isc_cents" BIGINT NOT NULL DEFAULT 0,
    "igv_cents" BIGINT NOT NULL DEFAULT 0,
    "ipm_cents" BIGINT NOT NULL DEFAULT 0,
    "perception_cents" BIGINT NOT NULL DEFAULT 0,
    "fees_cents" BIGINT NOT NULL DEFAULT 0,
    "other_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'registered',
    "paid_on" DATE,
    "company_bank_account_id" UUID,
    "operation_number" VARCHAR(40),
    "paid_by_user_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "customs_declarations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "import_costs" (
    "id" UUID NOT NULL,
    "import_file_id" UUID NOT NULL,
    "concept" VARCHAR(20) NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "supplier_invoice_id" UUID,
    "customs_declaration_id" UUID,
    "currency" CHAR(3) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "exchange_rate" DECIMAL(12,6),
    "amount_pen_cents" BIGINT NOT NULL,
    "basis" VARCHAR(10) NOT NULL,
    "liquidation_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_costs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "import_liquidations" (
    "id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "import_file_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "inventory_document_id" UUID NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "inventory_cents" BIGINT NOT NULL,
    "cost_of_sales_cents" BIGINT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_liquidations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "import_liquidation_lines" (
    "id" UUID NOT NULL,
    "liquidation_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "value_cents" BIGINT NOT NULL,
    "weight_grams" BIGINT,
    "allocated_cents" BIGINT NOT NULL,
    "inventory_cents" BIGINT NOT NULL,
    "cost_of_sales_cents" BIGINT NOT NULL,
    "allocations" JSONB NOT NULL,

    CONSTRAINT "import_liquidation_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "import_files_number_key" ON "import_files"("number");

CREATE INDEX "import_files_status_created_at_idx" ON "import_files"("status", "created_at");

CREATE INDEX "import_files_supplier_id_idx" ON "import_files"("supplier_id");

CREATE UNIQUE INDEX "import_file_orders_purchase_order_id_key" ON "import_file_orders"("purchase_order_id");

CREATE UNIQUE INDEX "customs_declarations_number_key" ON "customs_declarations"("number");

CREATE INDEX "customs_declarations_import_file_id_idx" ON "customs_declarations"("import_file_id");

CREATE INDEX "customs_declarations_status_paid_on_idx" ON "customs_declarations"("status", "paid_on");

CREATE INDEX "import_costs_import_file_id_idx" ON "import_costs"("import_file_id");

CREATE INDEX "import_costs_supplier_invoice_id_idx" ON "import_costs"("supplier_invoice_id");

CREATE INDEX "import_costs_customs_declaration_id_idx" ON "import_costs"("customs_declaration_id");

CREATE UNIQUE INDEX "import_liquidations_number_key" ON "import_liquidations"("number");

CREATE UNIQUE INDEX "import_liquidations_inventory_document_id_key" ON "import_liquidations"("inventory_document_id");

CREATE UNIQUE INDEX "import_liquidations_import_file_id_sequence_key" ON "import_liquidations"("import_file_id", "sequence");

CREATE UNIQUE INDEX "import_liquidation_lines_liquidation_id_variant_id_key" ON "import_liquidation_lines"("liquidation_id", "variant_id");

ALTER TABLE "import_files" ADD CONSTRAINT "import_files_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_files" ADD CONSTRAINT "import_files_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_file_orders" ADD CONSTRAINT "import_file_orders_import_file_id_fkey" FOREIGN KEY ("import_file_id") REFERENCES "import_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_file_orders" ADD CONSTRAINT "import_file_orders_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customs_declarations" ADD CONSTRAINT "customs_declarations_import_file_id_fkey" FOREIGN KEY ("import_file_id") REFERENCES "import_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customs_declarations" ADD CONSTRAINT "customs_declarations_customs_agent_supplier_id_fkey" FOREIGN KEY ("customs_agent_supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "customs_declarations" ADD CONSTRAINT "customs_declarations_company_bank_account_id_fkey" FOREIGN KEY ("company_bank_account_id") REFERENCES "company_bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_import_file_id_fkey" FOREIGN KEY ("import_file_id") REFERENCES "import_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_customs_declaration_id_fkey" FOREIGN KEY ("customs_declaration_id") REFERENCES "customs_declarations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_liquidation_id_fkey" FOREIGN KEY ("liquidation_id") REFERENCES "import_liquidations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "import_liquidations" ADD CONSTRAINT "import_liquidations_import_file_id_fkey" FOREIGN KEY ("import_file_id") REFERENCES "import_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_liquidations" ADD CONSTRAINT "import_liquidations_inventory_document_id_fkey" FOREIGN KEY ("inventory_document_id") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_liquidation_lines" ADD CONSTRAINT "import_liquidation_lines_liquidation_id_fkey" FOREIGN KEY ("liquidation_id") REFERENCES "import_liquidations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "import_liquidation_lines" ADD CONSTRAINT "import_liquidation_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ════════════════════════════════════════════════════════════════════════════
-- Reglas de integridad
-- ════════════════════════════════════════════════════════════════════════════

CREATE SEQUENCE import_file_number_seq START 1;
CREATE SEQUENCE import_liquidation_number_seq START 1;

-- ─── Revaloración de costo en el inventario ─────────────────────────────────
ALTER TABLE "inventory_document_lines"
  ADD CONSTRAINT "ck_inventory_document_lines_value" CHECK (value_cents IS NULL OR value_cents > 0);

-- ─── Expediente ─────────────────────────────────────────────────────────────
ALTER TABLE "import_files"
  ADD CONSTRAINT "ck_import_files_number" CHECK (number ~ '^IMP-[0-9]{6,}$'),
  ADD CONSTRAINT "ck_import_files_incoterm" CHECK (
    incoterm IS NULL OR incoterm IN ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP')),
  ADD CONSTRAINT "ck_import_files_transport" CHECK (transport_mode IN ('sea', 'air', 'land', 'courier')),
  ADD CONSTRAINT "ck_import_files_country" CHECK (origin_country IS NULL OR origin_country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "ck_import_files_status" CHECK (status IN ('open', 'liquidated', 'cancelled')),
  ADD CONSTRAINT "ck_import_files_cancelled" CHECK (
    (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (status <> 'cancelled' OR length(btrim(coalesce(cancel_reason, ''))) >= 3));

-- ─── DAM ────────────────────────────────────────────────────────────────────
ALTER TABLE "customs_declarations"
  ADD CONSTRAINT "ck_customs_declarations_number" CHECK (number ~ '^[0-9]{3}-[0-9]{4}-[0-9]{2}-[0-9]{6}$'),
  ADD CONSTRAINT "ck_customs_declarations_amounts" CHECK (
    exchange_rate > 0 AND fob_usd_cents > 0 AND freight_usd_cents >= 0 AND insurance_usd_cents >= 0
    AND ad_valorem_cents >= 0 AND isc_cents >= 0 AND igv_cents >= 0 AND ipm_cents >= 0
    AND perception_cents >= 0 AND fees_cents >= 0 AND other_cents >= 0
    AND total_cents = ad_valorem_cents + isc_cents + igv_cents + ipm_cents + perception_cents + fees_cents + other_cents
    AND total_cents > 0),
  ADD CONSTRAINT "ck_customs_declarations_status" CHECK (status IN ('registered', 'paid')),
  ADD CONSTRAINT "ck_customs_declarations_paid" CHECK (
    (status = 'paid') = (paid_on IS NOT NULL AND company_bank_account_id IS NOT NULL
                         AND operation_number IS NOT NULL AND paid_by_user_id IS NOT NULL)
    AND (paid_on IS NULL OR paid_on >= declared_on)
    AND (operation_number IS NULL OR operation_number ~ '^[A-Za-z0-9-]{1,40}$'));

-- Una DAM pagada no cambia ni se borra; antes solo pasa a pagada (o se borra sin gasto liquidado).
CREATE OR REPLACE FUNCTION fn_customs_declarations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'paid' THEN
      RAISE EXCEPTION 'Una DAM pagada no se borra' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'paid' THEN
    RAISE EXCEPTION 'Una DAM pagada no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.number <> OLD.number OR NEW.import_file_id <> OLD.import_file_id OR NEW.declared_on <> OLD.declared_on
     OR NEW.total_cents <> OLD.total_cents OR NEW.ad_valorem_cents <> OLD.ad_valorem_cents
     OR NEW.isc_cents <> OLD.isc_cents OR NEW.igv_cents <> OLD.igv_cents OR NEW.ipm_cents <> OLD.ipm_cents
     OR NEW.perception_cents <> OLD.perception_cents OR NEW.fees_cents <> OLD.fees_cents
     OR NEW.other_cents <> OLD.other_cents OR NEW.exchange_rate <> OLD.exchange_rate THEN
    RAISE EXCEPTION 'Los datos de la DAM no cambian: bórrala y regístrala de nuevo'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_customs_declarations_guard
  BEFORE UPDATE OR DELETE ON "customs_declarations"
  FOR EACH ROW EXECUTE FUNCTION fn_customs_declarations_guard();

-- ─── Gastos ─────────────────────────────────────────────────────────────────
ALTER TABLE "import_costs"
  ADD CONSTRAINT "ck_import_costs_concept" CHECK (concept IN (
    'freight', 'insurance', 'customs_duties', 'customs_agent', 'storage', 'local_transport', 'other')),
  ADD CONSTRAINT "ck_import_costs_source" CHECK (
    (supplier_invoice_id IS NULL) <> (customs_declaration_id IS NULL)),
  ADD CONSTRAINT "ck_import_costs_amount" CHECK (
    currency IN ('PEN', 'USD') AND amount_cents > 0 AND amount_pen_cents > 0
    AND (currency = 'PEN') = (exchange_rate IS NULL)
    AND (currency <> 'PEN' OR amount_pen_cents = amount_cents)
    AND (exchange_rate IS NULL OR exchange_rate > 0)),
  ADD CONSTRAINT "ck_import_costs_basis" CHECK (basis IN ('value', 'weight', 'quantity')),
  ADD CONSTRAINT "ck_import_costs_description" CHECK (length(btrim(description)) >= 3);

CREATE UNIQUE INDEX "import_costs_declaration_key" ON "import_costs"("customs_declaration_id")
  WHERE "customs_declaration_id" IS NOT NULL;

-- Un gasto liquidado no cambia ni se borra; antes solo se le asigna su liquidación.
CREATE OR REPLACE FUNCTION fn_import_costs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.liquidation_id IS NOT NULL THEN
      RAISE EXCEPTION 'Un gasto liquidado no se borra' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.liquidation_id IS NOT NULL THEN
    RAISE EXCEPTION 'Un gasto liquidado no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.import_file_id <> OLD.import_file_id OR NEW.amount_cents <> OLD.amount_cents
     OR NEW.amount_pen_cents <> OLD.amount_pen_cents OR NEW.basis <> OLD.basis
     OR NEW.supplier_invoice_id IS DISTINCT FROM OLD.supplier_invoice_id
     OR NEW.customs_declaration_id IS DISTINCT FROM OLD.customs_declaration_id THEN
    RAISE EXCEPTION 'Un gasto no cambia: quítalo y agrégalo de nuevo' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_import_costs_guard
  BEFORE UPDATE OR DELETE ON "import_costs"
  FOR EACH ROW EXECUTE FUNCTION fn_import_costs_guard();

-- ─── Liquidación ────────────────────────────────────────────────────────────
ALTER TABLE "import_liquidations"
  ADD CONSTRAINT "ck_import_liquidations_number" CHECK (number ~ '^LIQ-[0-9]{6,}$'),
  ADD CONSTRAINT "ck_import_liquidations_amounts" CHECK (
    sequence >= 1 AND total_cents > 0 AND inventory_cents >= 0 AND cost_of_sales_cents >= 0
    AND total_cents = inventory_cents + cost_of_sales_cents);

ALTER TABLE "import_liquidation_lines"
  ADD CONSTRAINT "ck_import_liquidation_lines_amounts" CHECK (
    quantity > 0 AND value_cents >= 0 AND (weight_grams IS NULL OR weight_grams >= 0)
    AND allocated_cents >= 0 AND inventory_cents >= 0 AND cost_of_sales_cents >= 0
    AND allocated_cents = inventory_cents + cost_of_sales_cents
    AND jsonb_typeof(allocations) = 'array');

CREATE OR REPLACE FUNCTION fn_import_liquidations_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Una liquidación de importación no cambia ni se borra' USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER trg_import_liquidations_immutable
  BEFORE UPDATE OR DELETE ON "import_liquidations"
  FOR EACH ROW EXECUTE FUNCTION fn_import_liquidations_immutable();

CREATE TRIGGER trg_import_liquidation_lines_immutable
  BEFORE UPDATE OR DELETE ON "import_liquidation_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_import_liquidations_immutable();

-- ─── Factura del proveedor extranjero (doc 20 §3): tipo 91 con el número del proveedor ───
ALTER TABLE "supplier_invoices" DROP CONSTRAINT "ck_supplier_invoices_document";
ALTER TABLE "supplier_invoices"
  ADD CONSTRAINT "ck_supplier_invoices_document" CHECK (
    (doc_type = 'non_domiciled' AND sunat_doc_code = '91' AND series = 'EXT'
     AND number ~ '^[A-Z0-9][A-Z0-9/-]{0,19}$' AND igv_cents = 0 AND NOT is_negotiable)
    OR (doc_type <> 'non_domiciled'
        AND series ~ '^[A-Z0-9]{4}$' AND number ~ '^[1-9][0-9]{0,7}$'
        AND (doc_type <> 'factura' OR sunat_doc_code = '01'))
  );

-- ─── Pago de la DAM en la conciliación bancaria ─────────────────────────────
ALTER TABLE "bank_reconciliations"
  DROP CONSTRAINT "ck_bank_reconciliations_type",
  DROP CONSTRAINT "ck_bank_reconciliations_entity",
  DROP CONSTRAINT "ck_bank_reconciliations_sign";
ALTER TABLE "bank_reconciliations"
  ADD CONSTRAINT "ck_bank_reconciliations_type" CHECK (match_type IN (
    'supplier_payment', 'psp_settlement', 'detraction', 'customs_declaration',
    'bank_fee', 'itf', 'interest', 'internal_transfer', 'other')),
  ADD CONSTRAINT "ck_bank_reconciliations_entity" CHECK (
    (matched_entity_id IS NOT NULL)
    = (match_type IN ('supplier_payment', 'psp_settlement', 'detraction', 'customs_declaration'))),
  ADD CONSTRAINT "ck_bank_reconciliations_sign" CHECK (
    (match_type IN ('supplier_payment', 'detraction', 'customs_declaration', 'bank_fee', 'itf') AND amount_cents < 0)
    OR (match_type IN ('psp_settlement', 'interest') AND amount_cents > 0)
    OR match_type IN ('internal_transfer', 'other'));
