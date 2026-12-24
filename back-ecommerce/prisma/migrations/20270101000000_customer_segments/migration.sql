-- Segmentos de clientes (doc 08 §3): métricas del último año para el RFM, concurrencia y autoría de
-- los segmentos, y quién agregó a cada miembro de un segmento estático.

-- AlterTable
ALTER TABLE "customer_metrics" ADD COLUMN     "orders_last_365_days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "spent_last_365_days_cents" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "segment_memberships" ADD COLUMN     "added_by" UUID;

-- AlterTable
ALTER TABLE "segments" ADD COLUMN     "created_by" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- Reglas de integridad (no las expresa Prisma).
ALTER TABLE "segments"
  ADD CONSTRAINT "ck_segments_code" CHECK ("code" ~ '^[a-z0-9_]{3,60}$'),
  ADD CONSTRAINT "ck_segments_rules" CHECK (("type" = 'dynamic') = ("rules" IS NOT NULL)),
  ADD CONSTRAINT "ck_segments_values" CHECK ("members_count" >= 0 AND "version" >= 0);

ALTER TABLE "customer_metrics"
  ADD CONSTRAINT "ck_customer_metrics_values" CHECK (
    "orders_count" >= 0 AND "total_spent_cents" >= 0 AND "average_order_value_cents" >= 0
    AND "returns_count" >= 0 AND "orders_last_365_days" >= 0 AND "spent_last_365_days_cents" >= 0
    AND "orders_last_365_days" <= "orders_count"
  ),
  ADD CONSTRAINT "ck_customer_metrics_rfm" CHECK (
    ("rfm_recency" IS NULL AND "rfm_frequency" IS NULL AND "rfm_monetary" IS NULL AND "rfm_segment" IS NULL)
    OR ("rfm_recency" BETWEEN 1 AND 5 AND "rfm_frequency" BETWEEN 1 AND 5 AND "rfm_monetary" BETWEEN 1 AND 5
        AND "rfm_segment" IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_customer_metrics_nps" CHECK ("nps_last_score" IS NULL OR "nps_last_score" BETWEEN 0 AND 10);

-- Promociones por segmento: el valor de la elegibilidad es el id del segmento.
ALTER TABLE "promotion_eligibility"
  ADD CONSTRAINT "ck_promotion_eligibility_segment" CHECK (
    "kind" <> 'segment' OR "value" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );
CREATE INDEX "promotion_eligibility_segment_idx" ON "promotion_eligibility"("value") WHERE (kind = 'segment');
