-- Notificaciones transaccionales (doc 09 §6-7): asunto enviado, intentos y siguiente intento
-- con backoff; reglas de integridad del registro, la supresión y las versiones de plantillas.

ALTER TABLE "notification_log"
  ADD COLUMN "subject" VARCHAR(250),
  ADD COLUMN "attempts" SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6);

ALTER TABLE "notification_log"
  ADD CONSTRAINT "ck_notification_log_attempts" CHECK (attempts >= 0),
  ADD CONSTRAINT "ck_notification_log_sent" CHECK (
    status NOT IN ('sent', 'delivered', 'opened', 'clicked') OR sent_at IS NOT NULL
  ),
  ADD CONSTRAINT "ck_notification_log_suppressed" CHECK (
    (status = 'suppressed') = (suppressed_reason IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_notification_log_retry" CHECK (
    next_attempt_at IS NULL OR status IN ('queued', 'failed')
  );

-- Barrido de reintentos (Vercel Cron): pendientes con fecha de siguiente intento.
CREATE INDEX "notification_log_retry_idx" ON "notification_log" ("next_attempt_at")
  WHERE "next_attempt_at" IS NOT NULL;

ALTER TABLE "suppression_list"
  ADD CONSTRAINT "ck_suppression_list_reason" CHECK (
    reason IN ('hard_bounce', 'spam_complaint', 'unsubscribed', 'manual')
  ),
  ADD CONSTRAINT "ck_suppression_list_address" CHECK (address = lower(btrim(address)));

ALTER TABLE "notification_template_versions"
  ADD CONSTRAINT "ck_notification_template_versions_number" CHECK (version_number >= 1);

-- Una versión de plantilla es lo que se envió: no se edita ni se borra (se crea otra).
CREATE OR REPLACE FUNCTION fn_notification_template_version_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'La versión % de la plantilla no puede borrarse', OLD.version_number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'La versión % de la plantilla no puede modificarse', OLD.version_number
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "trg_notification_template_versions_immutable"
  BEFORE UPDATE OR DELETE ON "notification_template_versions"
  FOR EACH ROW EXECUTE FUNCTION fn_notification_template_version_immutable();
