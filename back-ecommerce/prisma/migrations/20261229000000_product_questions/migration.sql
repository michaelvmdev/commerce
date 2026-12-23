-- Preguntas y respuestas de producto (doc 07 §2): moderación como las reseñas, respuesta de la
-- tienda publicada al darla y respuestas de compradores verificados moderadas.

-- AlterTable
ALTER TABLE "product_answers" ADD COLUMN     "display_name" VARCHAR(80) NOT NULL DEFAULT 'Cliente',
ADD COLUMN     "moderated_at" TIMESTAMPTZ(6),
ADD COLUMN     "moderated_by_staff_id" UUID,
ADD COLUMN     "moderation_flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "published_at" TIMESTAMPTZ(6),
ADD COLUMN     "rejection_code" VARCHAR(20),
ADD COLUMN     "rejection_reason" VARCHAR(250);

-- AlterTable
ALTER TABLE "product_questions" ADD COLUMN     "display_name" VARCHAR(80) NOT NULL DEFAULT 'Cliente',
ADD COLUMN     "moderated_at" TIMESTAMPTZ(6),
ADD COLUMN     "moderated_by_staff_id" UUID,
ADD COLUMN     "moderation_flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "published_at" TIMESTAMPTZ(6),
ADD COLUMN     "rejection_code" VARCHAR(20),
ADD COLUMN     "rejection_reason" VARCHAR(250),
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "product_answers_author_type_author_id_idx" ON "product_answers"("author_type", "author_id");

-- CreateIndex
CREATE INDEX "product_questions_customer_id_idx" ON "product_questions"("customer_id");

-- ─── Reglas (escritas a mano) ───────────────────────────────────────────────
ALTER TABLE "product_questions"
  ADD CONSTRAINT "ck_product_questions_texts" CHECK (
    char_length(btrim(body)) BETWEEN 10 AND 500
    AND btrim(display_name) <> ''
    AND moderation_flags <@ ARRAY['personal_data', 'link', 'profanity', 'spam']::text[]
    AND answers_count >= 0
    AND version >= 0
  ),
  ADD CONSTRAINT "ck_product_questions_moderation" CHECK (
    status <> 'flagged'
    AND ((status = 'approved') = (published_at IS NOT NULL))
    AND ((status = 'rejected') = (rejection_code IS NOT NULL))
    AND ((rejection_code IS NULL) = (rejection_reason IS NULL))
    AND (rejection_code IS NULL OR rejection_code IN ('offensive', 'personal_data', 'spam', 'unrelated', 'other'))
    AND ((moderated_at IS NULL) = (moderated_by_staff_id IS NULL))
    AND (status = 'pending' OR moderated_at IS NOT NULL)
  );

ALTER TABLE "product_answers"
  ADD CONSTRAINT "ck_product_answers_texts" CHECK (
    char_length(btrim(body)) BETWEEN 2 AND 2000
    AND btrim(display_name) <> ''
    AND moderation_flags <@ ARRAY['personal_data', 'link', 'profanity', 'spam']::text[]
  ),
  ADD CONSTRAINT "ck_product_answers_moderation" CHECK (
    status <> 'flagged'
    AND ((status = 'approved') = (published_at IS NOT NULL))
    AND ((status = 'rejected') = (rejection_code IS NOT NULL))
    AND ((rejection_code IS NULL) = (rejection_reason IS NULL))
    AND (rejection_code IS NULL OR rejection_code IN ('offensive', 'personal_data', 'spam', 'unrelated', 'other'))
    AND ((moderated_at IS NULL) = (moderated_by_staff_id IS NULL))
    AND (status = 'pending' OR moderated_at IS NOT NULL)
  ),
  -- La tienda publica al responder; un cliente solo responde si compró el producto.
  ADD CONSTRAINT "ck_product_answers_author" CHECK (
    (author_type = 'staff' AND NOT is_verified_buyer AND status = 'approved' AND moderated_by_staff_id = author_id)
    OR (author_type = 'customer' AND is_verified_buyer)
  );
