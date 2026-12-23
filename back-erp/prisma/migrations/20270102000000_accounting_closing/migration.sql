-- Cierre de la contabilidad fase A (doc 16 §4.3, §7, §9.1 y §12): asientos manuales aprobados por
-- otra persona, diferencia de cambio de cierre y lista de verificación del cierre mensual.

-- Cuentas puente (por identificar, transitorias): deben quedar en cero al cierre (§12).
ALTER TABLE "accounts" ADD COLUMN "is_bridge" BOOLEAN NOT NULL DEFAULT false;

-- ─── Asientos manuales (propuesta hasta contabilizarse) ────────────────────
CREATE SEQUENCE "manual_journal_entry_number_seq";

CREATE TABLE "manual_journal_entries" (
    "id" UUID NOT NULL,
    "number" INTEGER NOT NULL DEFAULT nextval('manual_journal_entry_number_seq'),
    "kind" VARCHAR(10) NOT NULL,
    "journal_code" VARCHAR(5) NOT NULL,
    "entry_date" DATE NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "lines" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'draft',
    "status_reason" VARCHAR(500),
    "approval_request_id" UUID,
    "journal_entry_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),

    CONSTRAINT "manual_journal_entries_pkey" PRIMARY KEY ("id")
);
ALTER SEQUENCE "manual_journal_entry_number_seq" OWNED BY "manual_journal_entries"."number";

CREATE UNIQUE INDEX "manual_journal_entries_number_key" ON "manual_journal_entries"("number");
CREATE UNIQUE INDEX "manual_journal_entries_journal_entry_id_key" ON "manual_journal_entries"("journal_entry_id");
CREATE INDEX "manual_journal_entries_status_idx" ON "manual_journal_entries"("status");
CREATE INDEX "manual_journal_entries_entry_date_idx" ON "manual_journal_entries"("entry_date");

ALTER TABLE "manual_journal_entries" ADD CONSTRAINT "manual_journal_entries_journal_code_fkey"
  FOREIGN KEY ("journal_code") REFERENCES "journals"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "manual_journal_entries" ADD CONSTRAINT "manual_journal_entries_journal_entry_id_fkey"
  FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "manual_journal_entries" ADD CONSTRAINT "manual_journal_entries_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "manual_journal_entries"
  ADD CONSTRAINT "ck_manual_journal_entries_kind" CHECK (kind IN ('manual', 'opening', 'payroll')),
  ADD CONSTRAINT "ck_manual_journal_entries_status"
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'posted', 'cancelled')),
  ADD CONSTRAINT "ck_manual_journal_entries_opening"
    CHECK ((kind = 'opening') = (journal_code = 'APE') AND (kind <> 'opening' OR extract(doy FROM entry_date) = 1)),
  ADD CONSTRAINT "ck_manual_journal_entries_total" CHECK (total_cents > 0),
  ADD CONSTRAINT "ck_manual_journal_entries_lines"
    CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 2 AND 500),
  ADD CONSTRAINT "ck_manual_journal_entries_description" CHECK (length(btrim(description)) >= 3),
  ADD CONSTRAINT "ck_manual_journal_entries_approval"
    CHECK (status NOT IN ('pending_approval', 'approved', 'posted') OR approval_request_id IS NOT NULL),
  ADD CONSTRAINT "ck_manual_journal_entries_posted"
    CHECK ((status = 'posted') = (journal_entry_id IS NOT NULL AND posted_at IS NOT NULL)),
  ADD CONSTRAINT "ck_manual_journal_entries_cancelled"
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL) AND (status <> 'cancelled' OR status_reason IS NOT NULL));

-- Contabilizado o anulado es final; nada se borra; número y autor no cambian; solo se contabiliza lo aprobado.
CREATE OR REPLACE FUNCTION fn_manual_journal_entries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un asiento manual no se borra: se anula' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION 'El asiento manual % ya está %', OLD.number, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.number <> OLD.number OR NEW.created_by_user_id <> OLD.created_by_user_id THEN
    RAISE EXCEPTION 'El número y el autor de un asiento manual no cambian' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'posted' AND OLD.status <> 'approved' THEN
    RAISE EXCEPTION 'Solo se contabiliza un asiento manual aprobado' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.status <> 'draft'
     AND (NEW.lines <> OLD.lines OR NEW.entry_date <> OLD.entry_date OR NEW.total_cents <> OLD.total_cents
          OR NEW.journal_code <> OLD.journal_code) THEN
    RAISE EXCEPTION 'Solo un borrador se edita' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_manual_journal_entries_guard
  BEFORE UPDATE OR DELETE ON "manual_journal_entries"
  FOR EACH ROW EXECUTE FUNCTION fn_manual_journal_entries_guard();

-- ─── Diferencia de cambio y lista de verificación ──────────────────────────
ALTER TABLE "fx_revaluations"
  ADD CONSTRAINT "ck_fx_revaluations_difference"
    CHECK (difference_cents = new_pen_cents - previous_pen_cents AND difference_cents <> 0 AND rate > 0);

ALTER TABLE "closing_checklist_items"
  ADD COLUMN "blocking" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "ck_closing_checklist_items_status"
    CHECK (status IN ('pending', 'done', 'not_applicable', 'acknowledged')),
  ADD CONSTRAINT "ck_closing_checklist_items_blocking" CHECK (NOT blocking OR status <> 'acknowledged');
