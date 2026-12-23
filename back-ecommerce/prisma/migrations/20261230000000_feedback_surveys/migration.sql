-- Encuestas NPS/CSAT/CES (doc 07 §4–§6): definición con versión, una invitación por encuesta y
-- contexto con el resultado del envío, y el seguimiento de detractores con su cierre.

-- AlterTable
ALTER TABLE "survey_follow_ups" ADD COLUMN     "resolved_by_staff_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "survey_invitations" ADD COLUMN     "notification_log_id" UUID,
ADD COLUMN     "send_status" VARCHAR(12);

-- AlterTable
ALTER TABLE "surveys" ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "survey_follow_ups_response_id_key" ON "survey_follow_ups"("response_id");

-- CreateIndex
CREATE INDEX "survey_invitations_email_created_at_idx" ON "survey_invitations"("email", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "survey_invitations_survey_id_context_type_context_id_key" ON "survey_invitations"("survey_id", "context_type", "context_id");

-- ─── Reglas (escritas a mano) ───────────────────────────────────────────────
ALTER TABLE "surveys"
  ADD CONSTRAINT "ck_surveys_values" CHECK (
    code ~ '^[a-z0-9_]{3,60}$'
    AND btrim(name) <> ''
    AND (frequency_days IS NULL OR frequency_days BETWEEN 0 AND 730)
    AND version >= 0
  );

ALTER TABLE "survey_invitations"
  ADD CONSTRAINT "ck_survey_invitations_values" CHECK (
    email = lower(email)
    AND expires_at > created_at
    AND (send_status IS NULL OR send_status IN ('sent', 'duplicate', 'suppressed', 'failed'))
    AND (responded_at IS NULL OR responded_at >= created_at)
  );

-- La categoría NPS sale del puntaje; los temas son los de la guía de análisis.
ALTER TABLE "survey_responses"
  ADD CONSTRAINT "ck_survey_responses_values" CHECK (
    (nps_category IS NULL OR (
      (nps_category = 'promoter' AND score BETWEEN 9 AND 10)
      OR (nps_category = 'passive' AND score BETWEEN 7 AND 8)
      OR (nps_category = 'detractor' AND score BETWEEN 0 AND 6)))
    AND (comment IS NULL OR char_length(comment) BETWEEN 1 AND 2000)
    AND themes <@ ARRAY['delivery', 'packaging', 'price', 'quality', 'product', 'service', 'web', 'returns', 'other']::text[]
  );

ALTER TABLE "survey_follow_ups"
  ADD CONSTRAINT "ck_survey_follow_ups_values" CHECK (
    status IN ('open', 'resolved')
    AND ((status = 'resolved') = (resolved_at IS NOT NULL))
    AND ((status = 'resolved') = (resolved_by_staff_id IS NOT NULL))
    AND (status = 'open' OR char_length(btrim(coalesce(note, ''))) >= 5)
    AND version >= 0
  );

-- Una respuesta por invitación, y solo si la invitación está respondida.
CREATE OR REPLACE FUNCTION fn_survey_responses_guard() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM survey_invitations i
     WHERE i.id = NEW.invitation_id AND i.survey_id = NEW.survey_id AND i.responded_at IS NOT NULL
       AND i.customer_id IS NOT DISTINCT FROM NEW.customer_id
  ) THEN
    RAISE EXCEPTION 'survey_responses: la invitación no está respondida o es de otra encuesta o cliente'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_survey_responses_guard
  BEFORE INSERT ON survey_responses
  FOR EACH ROW EXECUTE FUNCTION fn_survey_responses_guard();
