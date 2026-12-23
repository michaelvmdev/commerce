-- Reseñas de producto (doc 07 §1): moderación con filtros, respuesta de la tienda, reportes y la
-- solicitud de reseña por correo tras la entrega.
ALTER TABLE "reviews"
  ADD COLUMN "moderation_flags" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "rejection_code" VARCHAR(20),
  ADD COLUMN "moderated_at" TIMESTAMPTZ(6),
  ADD COLUMN "moderated_by_staff_id" UUID;

ALTER TABLE "review_reports"
  ADD COLUMN "resolved_at" TIMESTAMPTZ(6),
  ADD COLUMN "resolved_by_staff_id" UUID;

-- Un reporte por cliente y reseña.
CREATE UNIQUE INDEX "review_reports_reporter_key" ON "review_reports"("review_id", "reporter_customer_id");

CREATE TABLE "review_requests" (
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "product_count" SMALLINT NOT NULL,
    "notification_log_id" UUID,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_requests_pkey" PRIMARY KEY ("order_id")
);

CREATE INDEX "review_requests_customer_id_idx" ON "review_requests"("customer_id");

ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "review_requests"
  ADD CONSTRAINT "ck_review_requests_values" CHECK (
    status IN ('sent', 'duplicate', 'suppressed', 'failed') AND product_count > 0
  );

ALTER TABLE "reviews"
  ADD CONSTRAINT "ck_reviews_texts" CHECK (
    (title IS NULL OR char_length(btrim(title)) BETWEEN 1 AND 160)
    AND (body IS NULL OR char_length(body) BETWEEN 20 AND 5000)
    AND char_length(btrim(display_name)) > 0
    AND (fit IS NULL OR fit IN ('small', 'true_to_size', 'large'))
    AND moderation_flags <@ ARRAY['personal_data', 'link', 'profanity', 'spam']::text[]
    AND version >= 0
  ),
  -- Rechazada ⇔ con código y motivo de la guía de contenido.
  ADD CONSTRAINT "ck_reviews_rejected" CHECK (
    (status = 'rejected') = (rejection_code IS NOT NULL)
    AND (rejection_code IS NULL) = (rejection_reason IS NULL)
    AND (rejection_code IS NULL OR rejection_code IN ('offensive', 'personal_data', 'spam', 'unrelated', 'other'))
  ),
  -- Visible en la tienda (aprobada, o reportada mientras se revisa) ⇔ con fecha de publicación;
  -- aprobada o rechazada ⇒ con quién y cuándo la moderó.
  ADD CONSTRAINT "ck_reviews_published" CHECK (
    (status IN ('approved', 'flagged')) = (published_at IS NOT NULL)
    AND (moderated_at IS NULL) = (moderated_by_staff_id IS NULL)
    AND (status NOT IN ('approved', 'flagged', 'rejected') OR moderated_at IS NOT NULL)
  ),
  -- Una respuesta pública de la tienda, con quién y cuándo.
  ADD CONSTRAINT "ck_reviews_response" CHECK (
    (response_body IS NULL) = (responded_at IS NULL)
    AND (response_body IS NULL) = (responded_by_staff_id IS NULL)
    AND (response_body IS NULL OR char_length(btrim(response_body)) BETWEEN 2 AND 2000)
  );

ALTER TABLE "review_reports"
  ADD CONSTRAINT "ck_review_reports_values" CHECK (
    reason IN ('offensive', 'personal_data', 'spam', 'unrelated', 'fake', 'other')
    AND status IN ('open', 'dismissed', 'upheld')
    AND (details IS NULL OR char_length(details) <= 1000)
    -- Resuelto ⇔ con quién y cuándo.
    AND (status = 'open') = (resolved_at IS NULL)
    AND (resolved_at IS NULL) = (resolved_by_staff_id IS NULL)
  );

-- Compra verificada: la línea es de ese producto y de un pedido de ese cliente. Producto, cliente
-- y línea no cambian (una reseña editada sigue siendo la misma compra).
CREATE OR REPLACE FUNCTION fn_reviews_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
       NEW.product_id IS DISTINCT FROM OLD.product_id
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR (NEW.order_line_id IS DISTINCT FROM OLD.order_line_id AND NEW.order_line_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'reviews: producto, cliente y línea del pedido no cambian' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.order_line_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.order_line_id IS DISTINCT FROM OLD.order_line_id) AND NOT EXISTS (
    SELECT 1 FROM order_lines ol JOIN orders o ON o.id = ol.order_id
     WHERE ol.id = NEW.order_line_id AND ol.product_id = NEW.product_id AND o.customer_id = NEW.customer_id
  ) THEN
    RAISE EXCEPTION 'reviews: la línea no es una compra de ese producto por ese cliente' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.is_verified_purchase AND NEW.order_line_id IS NULL AND TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'reviews: una compra verificada necesita la línea del pedido' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_reviews_guard
  BEFORE INSERT OR UPDATE ON "reviews"
  FOR EACH ROW EXECUTE FUNCTION fn_reviews_guard();
