-- Contabilidad fase A (doc 16 §4, §5, §9 y §12): asientos automáticos desde los módulos.

-- Documentos que no se pudieron contabilizar (se reintentan en cada corrida del generador).
CREATE TABLE "posting_issues" (
    "id" UUID NOT NULL,
    "source_type" VARCHAR(40) NOT NULL,
    "source_id" UUID NOT NULL,
    "source_date" DATE NOT NULL,
    "reference" VARCHAR(250) NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "posting_issues_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "posting_issues_source_type_source_id_key" ON "posting_issues"("source_type", "source_id");
CREATE INDEX "posting_issues_source_date_idx" ON "posting_issues"("source_date");

-- Un solo asiento automático vigente por documento (los extornos y los extornados no cuentan).
CREATE UNIQUE INDEX "journal_entries_automatic_source_key" ON "journal_entries" ("source_type", "source_id")
  WHERE is_automatic AND reversal_of_id IS NULL AND status IN ('draft', 'pending_approval', 'posted');

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "ck_journal_entries_number" CHECK (entry_number > 0 AND length(cuo) > 0),
  ADD CONSTRAINT "ck_journal_entries_source" CHECK ((source_type IS NULL) = (source_id IS NULL)),
  ADD CONSTRAINT "ck_journal_entries_automatic" CHECK (NOT is_automatic OR source_id IS NOT NULL),
  ADD CONSTRAINT "ck_journal_entries_not_self_reversal" CHECK (reversal_of_id IS DISTINCT FROM id),
  ADD CONSTRAINT "ck_journal_entries_posted" CHECK ((status IN ('posted', 'reversed')) = (posted_at IS NOT NULL));

ALTER TABLE "accounting_periods"
  ADD CONSTRAINT "ck_accounting_periods_closed" CHECK ((status = 'closed') = (closed_at IS NOT NULL));

ALTER TABLE "posting_rule_lines"
  ADD CONSTRAINT "ck_posting_rule_lines_target" CHECK ((account_code IS NULL) <> (determination_key IS NULL)),
  ADD CONSTRAINT "ck_posting_rule_lines_amount" CHECK (length(amount_source) > 0);

ALTER TABLE "posting_rules"
  ADD CONSTRAINT "ck_posting_rules_validity" CHECK (valid_to IS NULL OR valid_to >= valid_from);

ALTER TABLE "account_determinations"
  ADD CONSTRAINT "ck_account_determinations_validity" CHECK (valid_to IS NULL OR valid_to >= valid_from);

-- Asientos: además de lo anterior (partida doble y periodo abierto al contabilizar, inmutables),
-- un asiento solo pasa a `reversed` si ya existe su extorno contabilizado, y un extorno apunta a un
-- asiento contabilizado.
CREATE OR REPLACE FUNCTION fn_journal_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_debit       bigint;
  v_credit      bigint;
  v_lines       int;
  v_period      text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'reversed') THEN
      RAISE EXCEPTION 'Asiento contabilizado: no puede eliminarse (use un extorno)'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('posted', 'reversed') THEN
    IF NOT (OLD.status = 'posted' AND NEW.status = 'reversed')
       OR (NEW.period_id, NEW.journal_code, NEW.entry_number, NEW.cuo, NEW.entry_date, NEW.total_debit_cents, NEW.total_credit_cents)
          IS DISTINCT FROM
          (OLD.period_id, OLD.journal_code, OLD.entry_number, OLD.cuo, OLD.entry_date, OLD.total_debit_cents, OLD.total_credit_cents) THEN
      RAISE EXCEPTION 'Asiento contabilizado: es inmutable (solo puede marcarse como extornado)'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE reversal_of_id = OLD.id AND status = 'posted') THEN
      RAISE EXCEPTION 'Un asiento se marca extornado solo con su extorno contabilizado'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.reversal_of_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.reversal_of_id IS DISTINCT FROM OLD.reversal_of_id) THEN
    IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE id = NEW.reversal_of_id AND status = 'posted') THEN
      RAISE EXCEPTION 'Solo se extorna un asiento contabilizado' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.status = 'posted' THEN
    SELECT status::text INTO v_period FROM "accounting_periods" WHERE id = NEW.period_id;
    IF v_period <> 'open' THEN
      RAISE EXCEPTION 'No se puede contabilizar en un periodo cerrado' USING ERRCODE = 'check_violation';
    END IF;

    SELECT COALESCE(SUM(debit_cents), 0), COALESCE(SUM(credit_cents), 0), COUNT(*)
      INTO v_debit, v_credit, v_lines
      FROM "journal_entry_lines" WHERE entry_id = NEW.id;

    IF v_lines < 2 OR v_debit = 0 OR v_debit <> v_credit THEN
      RAISE EXCEPTION 'Partida doble: el asiento no cuadra (debe %, haber %, líneas %)', v_debit, v_credit, v_lines
        USING ERRCODE = 'check_violation';
    END IF;

    NEW.total_debit_cents  := v_debit;
    NEW.total_credit_cents := v_credit;
    NEW.posted_at          := COALESCE(NEW.posted_at, now());
  END IF;

  RETURN NEW;
END;
$$;

-- Líneas: solo en cuentas imputables y activas, y nunca en un asiento contabilizado.
CREATE OR REPLACE FUNCTION fn_journal_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM "journal_entries" WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);
  IF v_status IN ('posted', 'reversed') THEN
    RAISE EXCEPTION 'Las líneas de un asiento contabilizado no pueden modificarse'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NOT EXISTS (SELECT 1 FROM "accounts" WHERE code = NEW.account_code AND is_postable AND is_active) THEN
    RAISE EXCEPTION 'La cuenta % no es imputable o está inactiva', NEW.account_code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Plan de cuentas: una cuenta con asientos no deja de ser imputable (no puede tener subcuentas).
CREATE OR REPLACE FUNCTION fn_accounts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_postable AND NOT NEW.is_postable
     AND EXISTS (SELECT 1 FROM "journal_entry_lines" WHERE account_code = OLD.code) THEN
    RAISE EXCEPTION 'La cuenta % tiene asientos: debe seguir siendo imputable', OLD.code
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.code, NEW.parent_code, NEW.level, NEW.element) IS DISTINCT FROM (OLD.code, OLD.parent_code, OLD.level, OLD.element) THEN
    RAISE EXCEPTION 'El código y la ubicación de una cuenta no cambian' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_accounts_guard
  BEFORE UPDATE ON "accounts"
  FOR EACH ROW EXECUTE FUNCTION fn_accounts_guard();
