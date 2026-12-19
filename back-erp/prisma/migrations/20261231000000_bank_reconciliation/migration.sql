-- Conciliación bancaria (doc 14 §8.3 y §8.5, doc 15 §8.3): extractos importados en orden por cuenta,
-- inmutables, y cada línea conciliada una vez con partidas que suman su monto.

-- AlterTable
ALTER TABLE "bank_reconciliations" ADD COLUMN "note" VARCHAR(250);

-- CreateIndex
CREATE INDEX "bank_statements_company_bank_account_id_period_to_idx" ON "bank_statements"("company_bank_account_id", "period_to");

-- Un documento (pago, liquidación, detracción) aparece en una sola línea del banco.
CREATE UNIQUE INDEX "bank_reconciliations_entity_key" ON "bank_reconciliations"("match_type", "matched_entity_id")
  WHERE "matched_entity_id" IS NOT NULL;

ALTER TABLE "bank_statements"
  ADD CONSTRAINT "ck_bank_statements_period" CHECK (period_from <= period_to);

ALTER TABLE "bank_statement_lines"
  ADD CONSTRAINT "ck_bank_statement_lines_amount" CHECK (amount_cents <> 0),
  ADD CONSTRAINT "ck_bank_statement_lines_description" CHECK (length(btrim(description)) > 0);

ALTER TABLE "bank_reconciliations"
  ADD CONSTRAINT "ck_bank_reconciliations_type" CHECK (match_type IN (
    'supplier_payment', 'psp_settlement', 'detraction', 'bank_fee', 'itf', 'interest', 'internal_transfer', 'other')),
  ADD CONSTRAINT "ck_bank_reconciliations_amount" CHECK (amount_cents <> 0),
  ADD CONSTRAINT "ck_bank_reconciliations_entity" CHECK (
    (matched_entity_id IS NOT NULL) = (match_type IN ('supplier_payment', 'psp_settlement', 'detraction'))),
  ADD CONSTRAINT "ck_bank_reconciliations_sign" CHECK (
    (match_type IN ('supplier_payment', 'detraction', 'bank_fee', 'itf') AND amount_cents < 0)
    OR (match_type IN ('psp_settlement', 'interest') AND amount_cents > 0)
    OR match_type IN ('internal_transfer', 'other')),
  ADD CONSTRAINT "ck_bank_reconciliations_note" CHECK (
    match_type NOT IN ('internal_transfer', 'other') OR length(btrim(coalesce(note, ''))) >= 3);

-- Extractos: sin periodos superpuestos por cuenta, inmutables y borrables solo sin conciliaciones.
CREATE OR REPLACE FUNCTION fn_bank_statements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM bank_statements s
       WHERE s.company_bank_account_id = NEW.company_bank_account_id
         AND s.period_from <= NEW.period_to AND s.period_to >= NEW.period_from) THEN
      RAISE EXCEPTION 'Ya hay un extracto de la cuenta que se superpone con % – %', NEW.period_from, NEW.period_to;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM bank_statement_lines l WHERE l.statement_id = OLD.id AND l.status = 'reconciled') THEN
      RAISE EXCEPTION 'El extracto tiene líneas conciliadas';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Un extracto importado no cambia';
END $$;

CREATE TRIGGER trg_bank_statements_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "bank_statements"
  FOR EACH ROW EXECUTE FUNCTION fn_bank_statements_guard();

-- Líneas: solo cambia el estado; conciliada ⇔ sus partidas suman el monto.
CREATE OR REPLACE FUNCTION fn_bank_statement_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  matched BIGINT;
  parts INT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'reconciled' THEN
      RAISE EXCEPTION 'Una línea conciliada no se borra';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.statement_id <> OLD.statement_id OR NEW.line_date <> OLD.line_date OR NEW.amount_cents <> OLD.amount_cents
     OR NEW.description <> OLD.description OR NEW.reference IS DISTINCT FROM OLD.reference
     OR NEW.balance_cents IS DISTINCT FROM OLD.balance_cents OR NEW.external_id IS DISTINCT FROM OLD.external_id THEN
    RAISE EXCEPTION 'Una línea del extracto no cambia';
  END IF;
  SELECT coalesce(sum(amount_cents), 0), count(*) INTO matched, parts
    FROM bank_reconciliations WHERE statement_line_id = NEW.id;
  IF NEW.status = 'reconciled' AND matched <> NEW.amount_cents THEN
    RAISE EXCEPTION 'Las partidas (%) no suman la línea (%)', matched, NEW.amount_cents;
  END IF;
  IF NEW.status <> 'reconciled' AND parts > 0 THEN
    RAISE EXCEPTION 'La línea tiene partidas: deshaz la conciliación primero';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_bank_statement_lines_guard
  BEFORE UPDATE OR DELETE ON "bank_statement_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_bank_statement_lines_guard();

-- Partidas: se agregan a una línea sin conciliar y con su signo; no se editan (se borran al deshacer).
CREATE OR REPLACE FUNCTION fn_bank_reconciliations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line RECORD;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Una partida de conciliación no cambia';
  END IF;
  SELECT status, amount_cents INTO line FROM bank_statement_lines WHERE id = NEW.statement_line_id;
  IF line.status <> 'unreconciled' THEN
    RAISE EXCEPTION 'La línea ya está conciliada';
  END IF;
  IF sign(NEW.amount_cents) <> sign(line.amount_cents) THEN
    RAISE EXCEPTION 'La partida no tiene el signo de la línea';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_bank_reconciliations_guard
  BEFORE INSERT OR UPDATE ON "bank_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION fn_bank_reconciliations_guard();
