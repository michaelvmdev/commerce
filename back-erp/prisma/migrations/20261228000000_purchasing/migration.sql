-- ════════════════════════════════════════════════════════════════════════════
-- purchasing (doc 14 §2, §4, §5): proveedores con cuentas bancarias verificadas por otra persona,
-- órdenes de compra con aprobación por monto y recepciones que entran al stock con un documento
-- `purchase_receipt`. Columnas nuevas, numeración y reglas de integridad.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Columnas nuevas ────────────────────────────────────────────────────────
ALTER TABLE "purchase_orders"
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  -- Motivo de la anulación, del cierre con faltante o del rechazo de la aprobación.
  ADD COLUMN "status_reason" TEXT;

-- Estado en que entró lo aceptado (disponible o cuarentena).
ALTER TABLE "goods_receipt_lines" ADD COLUMN "to_status" "stock_status";

-- ─── Numeración (con huecos, como los documentos de inventario) ─────────────
CREATE SEQUENCE "purchase_order_number_seq" START 1;
CREATE SEQUENCE "goods_receipt_number_seq" START 1;

-- ─── Proveedores ────────────────────────────────────────────────────────────
ALTER TABLE "suppliers"
  ADD CONSTRAINT "ck_suppliers_document" CHECK (
    (document_type = 'ruc' AND document_number ~ '^(10|15|16|17|20)[0-9]{9}$')
    OR (document_type = 'dni' AND document_number ~ '^[0-9]{8}$')
    OR (document_type IN ('ce', 'passport') AND document_number ~ '^[A-Z0-9]{6,12}$')
    OR (document_type = 'foreign_tax_id' AND document_number ~ '^[A-Z0-9][A-Z0-9-]{2,19}$')
  ),
  ADD CONSTRAINT "ck_suppliers_country" CHECK (
    country ~ '^[A-Z]{2}$'
    AND ((document_type = 'foreign_tax_id') = (country <> 'PE'))
    AND (kind <> 'non_domiciled' OR country <> 'PE')
  ),
  ADD CONSTRAINT "ck_suppliers_terms" CHECK (
    payment_terms_days BETWEEN 0 AND 365 AND currency IN ('PEN', 'USD')
  ),
  ADD CONSTRAINT "ck_suppliers_ubigeo" CHECK (ubigeo_code IS NULL OR ubigeo_code ~ '^[0-9]{6}$');

-- Un solo contacto principal por proveedor.
CREATE UNIQUE INDEX "supplier_contacts_primary_key"
  ON "supplier_contacts" ("supplier_id") WHERE is_primary;

-- Cuentas bancarias: verificada ⇔ quién y cuándo; nunca la verifica quien la registró (doc 14 §2.1);
-- las de detracciones van en soles.
ALTER TABLE "supplier_bank_accounts"
  ADD CONSTRAINT "ck_supplier_bank_accounts" CHECK (
    currency IN ('PEN', 'USD')
    AND (cci IS NULL OR cci ~ '^[0-9]{20}$')
    AND (kind <> 'detraction' OR currency = 'PEN')
    AND ((verification_status = 'verified') = (verified_at IS NOT NULL))
    AND (verification_status <> 'verified' OR verified_by_user_id IS NULL OR created_by_user_id IS NULL
         OR verified_by_user_id <> created_by_user_id)
  );

-- Una misma cuenta activa una sola vez por proveedor.
CREATE UNIQUE INDEX "supplier_bank_accounts_active_number_key"
  ON "supplier_bank_accounts" ("supplier_id", "account_number") WHERE is_active;

-- ─── Órdenes de compra ──────────────────────────────────────────────────────
ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "ck_purchase_orders_number" CHECK (number ~ '^OC-[0-9]{6,}$'),
  ADD CONSTRAINT "ck_purchase_orders_currency" CHECK (
    currency IN ('PEN', 'USD')
    AND ((currency = 'USD') = (exchange_rate IS NOT NULL))
    AND (exchange_rate IS NULL OR exchange_rate > 0)
  ),
  ADD CONSTRAINT "ck_purchase_orders_amounts" CHECK (
    subtotal_cents >= 0 AND tax_cents >= 0 AND total_cents = subtotal_cents + tax_cents
    AND payment_terms_days BETWEEN 0 AND 365 AND revision >= 1
  ),
  ADD CONSTRAINT "ck_purchase_orders_status" CHECK (
    (status <> 'pending_approval' OR approval_request_id IS NOT NULL)
    AND (status NOT IN ('approved', 'sent', 'partially_received', 'received', 'closed', 'closed_short')
         OR approved_at IS NOT NULL)
    AND ((status = 'cancelled') = (cancelled_at IS NOT NULL))
    AND ((status IN ('closed', 'closed_short')) = (closed_at IS NOT NULL))
    AND (status NOT IN ('cancelled', 'closed_short') OR status_reason IS NOT NULL)
  );

-- Nunca se recibe más de lo pedido (los sobrantes se devuelven o van en otra orden).
ALTER TABLE "purchase_order_lines"
  ADD CONSTRAINT "ck_purchase_order_lines_received" CHECK (
    quantity_received <= quantity AND line_number > 0 AND line_total_cents >= 0
    AND (discount_percent IS NULL OR discount_percent BETWEEN 0 AND 100)
  );

-- ─── Recepciones ────────────────────────────────────────────────────────────
ALTER TABLE "goods_receipts"
  ADD CONSTRAINT "ck_goods_receipts" CHECK (
    number ~ '^REC-[0-9]{6,}$'
    AND ((supplier_guide_series IS NULL) = (supplier_guide_number IS NULL))
    AND (supplier_guide_series IS NULL OR supplier_guide_series ~ '^[A-Z0-9]{4}$')
    AND (supplier_guide_number IS NULL OR supplier_guide_number ~ '^[0-9]{1,8}$')
  );

ALTER TABLE "goods_receipt_lines"
  ADD CONSTRAINT "ck_goods_receipt_lines_rejection" CHECK (
    (quantity_rejected = 0) = (rejection_reason IS NULL)
    AND (to_status IS NULL OR to_status IN ('available', 'quarantine'))
  );

-- Una recepción contabilizada no se edita ni se borra (se corrige con una devolución al proveedor).
CREATE OR REPLACE FUNCTION fn_goods_receipts_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'posted' THEN
    RAISE EXCEPTION 'La recepción % ya está contabilizada: no se modifica', OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_goods_receipts_posted
  BEFORE UPDATE OR DELETE ON "goods_receipts"
  FOR EACH ROW EXECUTE FUNCTION fn_goods_receipts_posted();

CREATE TRIGGER trg_goods_receipt_lines_append_only
  BEFORE UPDATE OR DELETE ON "goods_receipt_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();
