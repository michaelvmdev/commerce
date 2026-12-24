-- Contabilidad fase B (doc 16 §10–11): estados financieros con mapeo de cuentas a rubros editable.

ALTER TABLE "financial_statement_lines" ADD COLUMN "is_hidden" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "financial_statement_lines"
  ADD CONSTRAINT "ck_financial_statement_lines" CHECK (
    statement IN ('balance_sheet', 'income_nature', 'income_function')
    AND code ~ '^[A-Z][A-Z0-9_]{0,19}$'
    AND length(btrim(name)) BETWEEN 1 AND 160
    AND sign IN (-1, 1)
    AND sort_order BETWEEN 0 AND 9999
    AND NOT (is_hidden AND parent_id IS NOT NULL)
  );

ALTER TABLE "account_statement_mappings"
  ADD CONSTRAINT "ck_account_statement_mappings_sign" CHECK (sign IN (-1, 1));

-- Un rubro y su padre son del mismo estado; un rubro con cuentas no tiene hijos.
CREATE FUNCTION fn_financial_statement_lines_tree() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM financial_statement_lines p
        WHERE p.id = NEW.parent_id AND p.statement = NEW.statement AND NOT p.is_hidden) THEN
    RAISE EXCEPTION 'El rubro padre debe ser del mismo estado y visible' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.parent_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM account_statement_mappings m WHERE m.line_id = NEW.parent_id) THEN
    RAISE EXCEPTION 'Un rubro con cuentas no tiene rubros hijos' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_financial_statement_lines_tree
  BEFORE INSERT OR UPDATE OF parent_id, statement ON "financial_statement_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_financial_statement_lines_tree();

-- Una cuenta va en un solo rubro de cada estado y solo en rubros sin hijos.
CREATE FUNCTION fn_account_statement_mappings_unique() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM financial_statement_lines c WHERE c.parent_id = NEW.line_id) THEN
    RAISE EXCEPTION 'Un rubro con rubros hijos no lleva cuentas' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT 1
         FROM account_statement_mappings m
         JOIN financial_statement_lines l ON l.id = m.line_id
         JOIN financial_statement_lines n ON n.id = NEW.line_id
        WHERE m.account_code = NEW.account_code AND l.statement = n.statement AND m.id <> NEW.id) THEN
    RAISE EXCEPTION 'La cuenta % ya está en otro rubro del estado', NEW.account_code
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_account_statement_mappings_unique
  BEFORE INSERT OR UPDATE ON "account_statement_mappings"
  FOR EACH ROW EXECUTE FUNCTION fn_account_statement_mappings_unique();
