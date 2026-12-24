-- Venta directa B2B (doc 15 §2–§4, §7): clientes con línea de crédito aprobada, cotizaciones con
-- IGV por línea y aprobación de descuento, y pedidos de venta `VD-` con control de crédito.

-- Crédito: solicitud en curso (la línea anterior rige hasta decidirse).
ALTER TABLE "customer_credit_profiles"
  ADD COLUMN "approval_request_id" UUID,
  ADD COLUMN "requested_limit_cents" BIGINT,
  ADD COLUMN "requested_terms_days" INTEGER,
  ADD COLUMN "request_notes" TEXT;

ALTER TABLE "customer_credit_profiles"
  ADD CONSTRAINT "ck_customer_credit_profiles_status"
    CHECK (status IN ('pending', 'active', 'suspended', 'rejected')),
  ADD CONSTRAINT "ck_customer_credit_profiles_request"
    CHECK ((approval_request_id IS NULL) = (requested_limit_cents IS NULL)
       AND (approval_request_id IS NULL) = (requested_terms_days IS NULL)
       AND (requested_limit_cents IS NULL OR requested_limit_cents > 0)
       AND (requested_terms_days IS NULL OR requested_terms_days IN (15, 30, 60))),
  ADD CONSTRAINT "ck_customer_credit_profiles_active"
    CHECK (status <> 'active' OR (credit_limit_cents > 0 AND approved_at IS NOT NULL));

-- Cotizaciones.
ALTER TABLE "quotes" ADD COLUMN "status_reason" VARCHAR(250);
ALTER TABLE "quote_lines"
  ADD COLUMN "sku" VARCHAR(60) NOT NULL DEFAULT '',
  ADD COLUMN "tax_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "below_minimum" BOOLEAN NOT NULL DEFAULT false;

CREATE SEQUENCE "quote_number_seq" START 1;
CREATE SEQUENCE "b2b_sales_order_number_seq" START 1;

ALTER TABLE "quotes"
  ADD CONSTRAINT "ck_quotes_values"
    CHECK (number ~ '^COT-[0-9]{6,}$'
       AND currency = 'PEN'
       AND subtotal_cents >= 0 AND discount_cents >= 0 AND tax_cents >= 0 AND total_cents >= 0
       AND total_cents = subtotal_cents - discount_cents
       AND tax_cents <= total_cents),
  ADD CONSTRAINT "ck_quotes_status"
    CHECK ((status = 'pending_approval') <= (approval_request_id IS NOT NULL)
       AND (status = 'accepted') = (converted_sales_order_id IS NOT NULL)
       AND (status <> 'rejected' OR status_reason IS NOT NULL));

ALTER TABLE "quote_lines"
  ADD CONSTRAINT "ck_quote_lines_values"
    CHECK (quantity > 0 AND quantity = trunc(quantity)
       AND list_unit_price_cents >= 0 AND unit_price_cents >= 0 AND unit_price_cents <= list_unit_price_cents
       AND (discount_percent IS NULL OR discount_percent BETWEEN 0 AND 100)
       AND total_cents = unit_price_cents * quantity
       AND tax_cents >= 0 AND tax_cents <= total_cents
       AND (tax_category = 'gravado' OR tax_cents = 0));

-- Una cotización enviada, aceptada o cerrada no cambia sus líneas ni sus montos.
CREATE OR REPLACE FUNCTION fn_quote_lines_draft_only() RETURNS trigger AS $$
DECLARE
  quote_status quote_status;
BEGIN
  SELECT status INTO quote_status FROM quotes WHERE id = COALESCE(NEW.quote_id, OLD.quote_id);
  IF quote_status IS NOT NULL AND quote_status <> 'draft' THEN
    RAISE EXCEPTION 'Las líneas de una cotización solo cambian en borrador (estado %)', quote_status;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_quote_lines_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON "quote_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_quote_lines_draft_only();

CREATE OR REPLACE FUNCTION fn_quotes_amounts_fixed() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.customer_id <> OLD.customer_id OR NEW.number <> OLD.number
    OR NEW.subtotal_cents <> OLD.subtotal_cents OR NEW.discount_cents <> OLD.discount_cents
    OR NEW.tax_cents <> OLD.tax_cents OR NEW.total_cents <> OLD.total_cents
    OR NEW.valid_until <> OLD.valid_until) THEN
    RAISE EXCEPTION 'Una cotización fuera de borrador no cambia cliente, montos ni validez';
  END IF;
  IF OLD.status IN ('accepted', 'rejected', 'expired') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'Una cotización % es final', OLD.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_quotes_amounts_fixed
  BEFORE UPDATE ON "quotes"
  FOR EACH ROW EXECUTE FUNCTION fn_quotes_amounts_fixed();

-- Un pedido rechazado por crédito queda cerrado como uno anulado: con fecha y motivo.
ALTER TABLE "sales_orders" DROP CONSTRAINT "ck_sales_orders_cancelled";
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "ck_sales_orders_cancelled" CHECK (
    (status IN ('cancelled', 'rejected')) = (cancelled_at IS NOT NULL)
    AND (cancelled_at IS NULL OR cancel_reason IS NOT NULL)
  );

-- Pedidos de venta directa: con cliente, factura, sin cobro de la tienda, número `VD-`.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "ck_sales_orders_b2b"
    CHECK (channel <> 'b2b' OR (
          number ~ '^VD-[0-9]{6,}$'
      AND customer_id IS NOT NULL
      AND external_reference IS NOT NULL
      AND invoice_kind = 'factura'
      AND payment IS NULL
      AND payment_terms_days BETWEEN 0 AND 60
      AND (status <> 'credit_hold' OR approval_request_id IS NOT NULL))),
  ADD CONSTRAINT "ck_sales_orders_credit_hold_channel"
    CHECK (status NOT IN ('credit_hold', 'rejected') OR channel = 'b2b');

CREATE INDEX "sales_orders_b2b_open_idx" ON "sales_orders" ("customer_id")
  WHERE channel = 'b2b' AND status NOT IN ('cancelled', 'rejected');
CREATE INDEX "quotes_customer_idx" ON "quotes" ("customer_id", "created_at");
