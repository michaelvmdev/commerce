-- Motor de inventario (doc 13): correlativo de documentos, anulación de ajustes y reglas de estado.

CREATE SEQUENCE IF NOT EXISTS "inventory_document_number_seq" START WITH 1;

ALTER TABLE "inventory_documents"
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancel_reason" VARCHAR(500);

ALTER TABLE "inventory_document_lines" ADD COLUMN "direction" "movement_direction";

-- Contabilizado ⇔ con fecha de contabilización; anulado ⇔ con fecha de anulación.
ALTER TABLE "inventory_documents"
  ADD CONSTRAINT "ck_inventory_documents_state" CHECK (
    (status = 'posted') = (posted_at IS NOT NULL)
    AND (status = 'cancelled') = (cancelled_at IS NOT NULL)
  );

-- Una reserva de red pendiente siempre vence.
ALTER TABLE "stock_reservations"
  ADD CONSTRAINT "ck_stock_reservations_soft_expiry" CHECK (status <> 'soft' OR expires_at IS NOT NULL);

-- Un documento contabilizado o anulado ya no cambia (sus movimientos son el ledger inmutable).
CREATE OR REPLACE FUNCTION fn_inventory_documents_closed() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION 'El documento de inventario % ya está %: no se modifica', OLD.number, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_inventory_documents_closed
  BEFORE UPDATE ON "inventory_documents"
  FOR EACH ROW EXECUTE FUNCTION fn_inventory_documents_closed();

-- Los documentos no se borran: se anulan (pendientes) o se corrigen con otro documento.
CREATE OR REPLACE FUNCTION fn_inventory_documents_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Los documentos de inventario no se borran (%)', OLD.number USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_inventory_documents_no_delete
  BEFORE DELETE ON "inventory_documents"
  FOR EACH ROW EXECUTE FUNCTION fn_inventory_documents_no_delete();
