-- Avisos al personal (ADR 0005): última foto de avisos de la tienda y registro del resumen
-- diario por correo (uno por persona y día de Lima).

-- CreateTable
CREATE TABLE "staff_alert_reports" (
    "source" VARCHAR(20) NOT NULL,
    "reported_at" TIMESTAMPTZ(6) NOT NULL,
    "version" BIGINT NOT NULL,
    "alerts" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_alert_reports_pkey" PRIMARY KEY ("source")
);

-- CreateTable
CREATE TABLE "staff_alert_digests" (
    "user_id" UUID NOT NULL,
    "digest_date" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "alert_count" INTEGER NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 1,
    "message_id" VARCHAR(120),
    "last_error" VARCHAR(500),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_alert_digests_pkey" PRIMARY KEY ("user_id","digest_date")
);

-- CreateIndex
CREATE INDEX "staff_alert_digests_digest_date_idx" ON "staff_alert_digests"("digest_date");

-- Reglas de integridad
ALTER TABLE "staff_alert_reports"
  ADD CONSTRAINT "ck_staff_alert_reports" CHECK (
    source IN ('ecommerce') AND version >= 0 AND jsonb_typeof(alerts) = 'array'
  );

ALTER TABLE "staff_alert_digests"
  ADD CONSTRAINT "ck_staff_alert_digests" CHECK (
    status IN ('sending', 'sent', 'failed')
    AND alert_count >= 0
    AND attempts BETWEEN 1 AND 10
    AND (status = 'sent') = (sent_at IS NOT NULL)
    AND (status <> 'failed' OR last_error IS NOT NULL)
  );
