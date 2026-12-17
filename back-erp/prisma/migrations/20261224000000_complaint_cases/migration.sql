-- Gestión interna del Libro de Reclamaciones (complaints, doc 06 §6.3): la hoja llega de la tienda
-- con `ComplaintFiled` y su estado con `ComplaintUpdated` (la tienda es dueña de la hoja y de la
-- respuesta); aquí viven el responsable y el historial de acciones.

-- La tabla no tenía consumidor: está vacía, las columnas obligatorias no necesitan valor previo.
ALTER TABLE "complaint_cases"
  ADD COLUMN "consumer_document_type" VARCHAR(10) NOT NULL,
  ADD COLUMN "consumer_document_number" VARCHAR(20) NOT NULL,
  ADD COLUMN "consumer_phone" VARCHAR(20),
  ADD COLUMN "is_minor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "good_type" VARCHAR(10) NOT NULL,
  ADD COLUMN "good_description" VARCHAR(500) NOT NULL,
  ADD COLUMN "order_number" VARCHAR(30),
  ADD COLUMN "external_order_id" UUID,
  ADD COLUMN "consumer_request" TEXT NOT NULL,
  ADD COLUMN "response_channel" VARCHAR(10) NOT NULL,
  ADD COLUMN "source_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "assigned_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "complaint_cases_assigned_to_user_id_idx" ON "complaint_cases"("assigned_to_user_id");

ALTER TABLE "complaint_cases" ADD CONSTRAINT "complaint_cases_assigned_to_user_id_fkey"
  FOREIGN KEY ("assigned_to_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "complaint_cases"
  ADD CONSTRAINT "ck_complaint_cases_values" CHECK (
    kind IN ('claim', 'grievance')
    AND status IN ('open', 'in_progress', 'answered', 'closed')
    AND consumer_document_type IN ('dni', 'ce', 'ruc', 'passport')
    AND good_type IN ('product', 'service')
    AND response_channel IN ('email', 'address')
    AND code ~ '^\d{4}-\d{6}$'
    AND (amount_claimed_cents IS NULL OR amount_claimed_cents >= 0)
    AND source_version >= 0 AND version >= 0
  ),
  -- Respondida o cerrada ⇔ tiene respuesta; cerrada ⇔ fecha de cierre; responsable ⇔ fecha.
  ADD CONSTRAINT "ck_complaint_cases_response" CHECK (
    (status IN ('answered', 'closed')) = (response IS NOT NULL AND responded_at IS NOT NULL)
    AND (status = 'closed') = (closed_at IS NOT NULL)
    AND (assigned_to_user_id IS NULL) = (assigned_at IS NULL)
  );

-- Acciones: sin autor solo las que llegan de la tienda (cambios de estado).
ALTER TABLE "complaint_actions" ALTER COLUMN "performed_by_user_id" DROP NOT NULL;

ALTER TABLE "complaint_actions" ADD CONSTRAINT "complaint_actions_performed_by_user_id_fkey"
  FOREIGN KEY ("performed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "complaint_actions"
  ADD CONSTRAINT "ck_complaint_actions" CHECK (
    action IN ('note', 'contact', 'remedy', 'assignment', 'status')
    AND length(btrim(note)) > 0
    AND (performed_by_user_id IS NOT NULL OR action = 'status')
  );

-- El historial es solo inserción (doc 06 §6.3: historial de acciones).
CREATE OR REPLACE FUNCTION fn_complaint_actions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial de un reclamo no se edita ni se borra' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER trg_complaint_actions_append_only
  BEFORE UPDATE OR DELETE ON "complaint_actions"
  FOR EACH ROW EXECUTE FUNCTION fn_complaint_actions_append_only();
