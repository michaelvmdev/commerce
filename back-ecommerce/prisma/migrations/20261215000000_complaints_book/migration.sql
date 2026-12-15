-- Libro de Reclamaciones virtual (doc 06 §6): registro y respuesta desde el backoffice del
-- e-commerce. La gestión interna (responsable, acciones) del ERP queda para después.

ALTER TABLE "complaints"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "user_agent" VARCHAR(500),
  ADD COLUMN "response_sent_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_at" TIMESTAMPTZ(6);

ALTER TABLE "complaints"
  ADD CONSTRAINT "ck_complaints_good_type" CHECK (good_type IN ('product', 'service')),
  ADD CONSTRAINT "ck_complaints_response_channel" CHECK (response_channel IN ('email', 'address')),
  ADD CONSTRAINT "ck_complaints_amount" CHECK (amount_claimed_cents IS NULL OR amount_claimed_cents >= 0),
  ADD CONSTRAINT "ck_complaints_code" CHECK (code = year::text || '-' || lpad(sequence::text, 6, '0')),
  ADD CONSTRAINT "ck_complaints_answered" CHECK (
    status NOT IN ('answered', 'closed') OR (response IS NOT NULL AND responded_at IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_complaints_closed" CHECK ((status = 'closed') = (closed_at IS NOT NULL));

-- La hoja es un registro legal: lo que declaró el consumidor y la respuesta enviada no se
-- modifican, y las hojas no se borran (conservar el plazo que exija la norma).
CREATE OR REPLACE FUNCTION fn_complaint_sheet_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'La hoja de reclamación % no puede borrarse', OLD.code
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.year, NEW.sequence, NEW.code, NEW.kind, NEW.consumer_name, NEW.consumer_document_type,
      NEW.consumer_document_number, NEW.consumer_address, NEW.consumer_phone, NEW.consumer_email,
      NEW.is_minor, NEW.guardian_name, NEW.good_type, NEW.good_description, NEW.amount_claimed_cents,
      NEW.order_number, NEW.order_id, NEW.detail, NEW.consumer_request, NEW.response_channel,
      NEW.filed_at, NEW.due_at)
     IS DISTINCT FROM
     (OLD.year, OLD.sequence, OLD.code, OLD.kind, OLD.consumer_name, OLD.consumer_document_type,
      OLD.consumer_document_number, OLD.consumer_address, OLD.consumer_phone, OLD.consumer_email,
      OLD.is_minor, OLD.guardian_name, OLD.good_type, OLD.good_description, OLD.amount_claimed_cents,
      OLD.order_number, OLD.order_id, OLD.detail, OLD.consumer_request, OLD.response_channel,
      OLD.filed_at, OLD.due_at) THEN
    RAISE EXCEPTION 'La hoja de reclamación % no puede modificarse', OLD.code
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.response IS NOT NULL
     AND (NEW.response, NEW.responded_at, NEW.responded_by_staff_id)
         IS DISTINCT FROM (OLD.response, OLD.responded_at, OLD.responded_by_staff_id) THEN
    RAISE EXCEPTION 'La respuesta a la hoja % ya fue registrada y no puede modificarse', OLD.code
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_complaints_sheet_immutable
  BEFORE UPDATE OR DELETE ON "complaints"
  FOR EACH ROW EXECUTE FUNCTION fn_complaint_sheet_immutable();
