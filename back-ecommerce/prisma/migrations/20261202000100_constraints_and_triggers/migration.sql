-- ════════════════════════════════════════════════════════════════════════════
-- ecommerce_db — reglas de integridad que Prisma no expresa en el esquema:
-- CHECK, tablas de solo inserción, textos legales inmutables y secuencias.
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

-- ─── Tablas de solo inserción (hechos que no se reescriben) ─────────────────
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

CREATE TRIGGER trg_consents_append_only
  BEFORE UPDATE OR DELETE ON "consents"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

CREATE TRIGGER trg_order_events_append_only
  BEFORE UPDATE OR DELETE ON "order_events"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

CREATE TRIGGER trg_value_transactions_append_only
  BEFORE UPDATE OR DELETE ON "value_transactions"
  FOR EACH ROW EXECUTE FUNCTION fn_append_only();

-- ─── Textos legales: una versión publicada es inmutable ─────────────────────
CREATE OR REPLACE FUNCTION fn_legal_version_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'La versión % del documento legal ya fue publicada y no puede modificarse', OLD.version_number
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_legal_document_versions_immutable
  BEFORE UPDATE OR DELETE ON "legal_document_versions"
  FOR EACH ROW EXECUTE FUNCTION fn_legal_version_immutable();

-- ─── Secuencias ─────────────────────────────────────────────────────────────
-- Números de pedido legibles desde #10001.
ALTER SEQUENCE "orders_number_seq" RESTART WITH 10001;

-- ─── CHECK: catálogo y precios ──────────────────────────────────────────────
ALTER TABLE "variant_prices"
  ADD CONSTRAINT "ck_variant_prices_amounts" CHECK (
    price_cents >= 0
    AND (compare_at_price_cents IS NULL OR compare_at_price_cents > price_cents)
    AND (minimum_price_cents IS NULL OR minimum_price_cents >= 0)
  );

ALTER TABLE "variants"
  ADD CONSTRAINT "ck_variants_quantities" CHECK (
    min_per_order >= 1 AND quantity_step >= 1
    AND (max_per_order IS NULL OR max_per_order >= min_per_order)
  );

ALTER TABLE "variant_availability"
  ADD CONSTRAINT "ck_variant_availability_qty" CHECK (available_quantity >= 0);

-- ─── CHECK: carrito ─────────────────────────────────────────────────────────
ALTER TABLE "cart_lines"
  ADD CONSTRAINT "ck_cart_lines_quantity" CHECK (quantity > 0),
  ADD CONSTRAINT "ck_cart_lines_price" CHECK (unit_price_snapshot_cents >= 0);

-- ─── CHECK: promociones (límites garantizados por la BD) ────────────────────
ALTER TABLE "promotions"
  ADD CONSTRAINT "ck_promotions_dates" CHECK (ends_at IS NULL OR ends_at > starts_at),
  ADD CONSTRAINT "ck_promotions_counters" CHECK (used_count >= 0 AND reserved_count >= 0 AND budget_used_cents >= 0),
  ADD CONSTRAINT "ck_promotions_usage_limit" CHECK (usage_limit_total IS NULL OR used_count + reserved_count <= usage_limit_total),
  ADD CONSTRAINT "ck_promotions_budget" CHECK (budget_cents IS NULL OR budget_used_cents <= budget_cents),
  ADD CONSTRAINT "ck_promotions_limits_positive" CHECK (
    (usage_limit_total IS NULL OR usage_limit_total > 0)
    AND (usage_limit_per_customer IS NULL OR usage_limit_per_customer > 0)
    AND (max_applications_per_order IS NULL OR max_applications_per_order > 0)
    AND (max_discount_cents IS NULL OR max_discount_cents > 0)
    AND (minimum_subtotal_cents IS NULL OR minimum_subtotal_cents >= 0)
    AND (minimum_units_available IS NULL OR minimum_units_available > 0)
  );

ALTER TABLE "promotion_gifts"
  ADD CONSTRAINT "ck_promotion_gifts_qty" CHECK (
    quantity > 0 AND given_count >= 0 AND reference_unit_price_cents >= 0
    AND (allocated_stock IS NULL OR given_count <= allocated_stock)
  );

ALTER TABLE "coupon_codes"
  ADD CONSTRAINT "ck_coupon_codes_counters" CHECK (used_count >= 0 AND reserved_count >= 0),
  ADD CONSTRAINT "ck_coupon_codes_normalized" CHECK (code = upper(code) AND code !~ '\s');

ALTER TABLE "redemptions"
  ADD CONSTRAINT "ck_redemptions_discount" CHECK (discount_cents >= 0);

-- ─── CHECK: envíos ──────────────────────────────────────────────────────────
ALTER TABLE "shipping_rates"
  ADD CONSTRAINT "ck_shipping_rates_amounts" CHECK (
    price_cents >= 0 AND transit_days_min >= 0 AND transit_days_max >= transit_days_min
    AND volumetric_divisor > 0
  );

-- ─── CHECK: pedidos ─────────────────────────────────────────────────────────
ALTER TABLE "orders"
  ADD CONSTRAINT "ck_orders_amounts" CHECK (
    items_subtotal_cents >= 0 AND items_discount_cents >= 0 AND order_discount_cents >= 0
    AND shipping_cents >= 0 AND shipping_discount_cents >= 0 AND shipping_discount_cents <= shipping_cents
    AND tax_cents >= 0 AND total_cents >= 0
    AND refunded_cents >= 0 AND refunded_cents <= total_cents
  );

ALTER TABLE "order_lines"
  ADD CONSTRAINT "ck_order_lines_quantities" CHECK (
    quantity > 0 AND cancelled_quantity >= 0 AND returned_quantity >= 0
    AND cancelled_quantity + returned_quantity <= quantity
  ),
  ADD CONSTRAINT "ck_order_lines_amounts" CHECK (
    unit_price_cents >= 0 AND line_subtotal_cents >= 0 AND discount_cents >= 0
    AND total_cents >= 0 AND tax_cents >= 0
  ),
  ADD CONSTRAINT "ck_order_lines_gift" CHECK (NOT is_gift OR reference_unit_price_cents IS NOT NULL);

ALTER TABLE "order_line_adjustments"
  ADD CONSTRAINT "ck_order_line_adjustments_amount" CHECK (amount_cents >= 0);

ALTER TABLE "order_adjustments"
  ADD CONSTRAINT "ck_order_adjustments_amount" CHECK (amount_cents >= 0);

-- ─── CHECK: pagos ───────────────────────────────────────────────────────────
ALTER TABLE "payments"
  ADD CONSTRAINT "ck_payments_amounts" CHECK (
    amount_cents > 0 AND refunded_cents >= 0 AND refunded_cents <= amount_cents
  ),
  ADD CONSTRAINT "ck_payments_card_last4" CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$');

ALTER TABLE "refunds"
  ADD CONSTRAINT "ck_refunds_amount" CHECK (amount_cents > 0);

ALTER TABLE "disputes"
  ADD CONSTRAINT "ck_disputes_amount" CHECK (amount_cents > 0);

-- ─── CHECK: postventa ───────────────────────────────────────────────────────
ALTER TABLE "return_request_items"
  ADD CONSTRAINT "ck_return_request_items_qty" CHECK (quantity > 0);

ALTER TABLE "complaints"
  ADD CONSTRAINT "ck_complaints_sequence" CHECK (sequence > 0),
  ADD CONSTRAINT "ck_complaints_kind_minor" CHECK (NOT is_minor OR guardian_name IS NOT NULL);

-- ─── CHECK: reseñas y encuestas ─────────────────────────────────────────────
ALTER TABLE "reviews"
  ADD CONSTRAINT "ck_reviews_rating" CHECK (rating BETWEEN 1 AND 5),
  ADD CONSTRAINT "ck_reviews_votes" CHECK (helpful_yes >= 0 AND helpful_no >= 0);

ALTER TABLE "review_aspect_ratings"
  ADD CONSTRAINT "ck_review_aspect_ratings_rating" CHECK (rating BETWEEN 1 AND 5);

ALTER TABLE "survey_responses"
  ADD CONSTRAINT "ck_survey_responses_score" CHECK (score IS NULL OR score BETWEEN 0 AND 10);

ALTER TABLE "rating_settings"
  ADD CONSTRAINT "ck_rating_settings" CHECK (mean_rating BETWEEN 1 AND 5 AND confidence_weight >= 0);

-- ─── CHECK: fidelización ────────────────────────────────────────────────────
ALTER TABLE "value_accounts"
  ADD CONSTRAINT "ck_value_accounts_balance" CHECK (type = 'loyalty_points' OR balance >= 0),
  ADD CONSTRAINT "ck_value_accounts_gift_card" CHECK ((type = 'gift_card') = (gift_card_id IS NOT NULL));

ALTER TABLE "value_transactions"
  ADD CONSTRAINT "ck_value_transactions_amount" CHECK (amount <> 0);

ALTER TABLE "gift_cards"
  ADD CONSTRAINT "ck_gift_cards_amount" CHECK (initial_amount_cents > 0);

ALTER TABLE "loyalty_programs"
  ADD CONSTRAINT "ck_loyalty_programs" CHECK (
    points_per_sol >= 0 AND cents_per_hundred_points >= 0 AND min_redeem_points >= 0
    AND max_redeem_percent BETWEEN 0 AND 100 AND pending_days >= 0
  );
