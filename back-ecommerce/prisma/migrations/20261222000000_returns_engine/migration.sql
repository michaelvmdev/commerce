-- Devoluciones de la tienda (returns, fase 3; doc 06 §3): montos con su IGV para la nota de
-- crédito, envío devuelto, fechas de cada decisión y resultado de la inspección del ERP
-- (`ReturnInspected`). Las tablas no tenían filas: ningún proceso las escribía todavía.
ALTER TABLE "return_requests"
  ADD COLUMN "shipping_refund_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "shipping_tax_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "rejected_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN "inspected_at" TIMESTAMPTZ(6),
  ADD COLUMN "erp_receipt_number" VARCHAR(30);

ALTER TABLE "return_request_items"
  ADD COLUMN "tax_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "accepted" BOOLEAN,
  ADD COLUMN "inspection_notes" VARCHAR(500);

-- Cada línea del pedido aparece una vez por solicitud.
CREATE UNIQUE INDEX "return_request_items_line_key"
  ON "return_request_items" ("return_request_id", "order_line_id");

ALTER TABLE "return_requests"
  -- Estados que usa el flujo hoy (la logística inversa con courier llegará con su integración).
  ADD CONSTRAINT "ck_return_requests_status" CHECK (
    status IN ('requested', 'approved', 'rejected', 'cancelled', 'inspected', 'rejected_after_inspection', 'resolved')
  ),
  ADD CONSTRAINT "ck_return_requests_amounts" CHECK (
    estimated_refund_cents >= 0 AND shipping_refund_cents >= 0
    AND shipping_tax_cents BETWEEN 0 AND shipping_refund_cents
    AND shipping_refund_cents <= estimated_refund_cents
    AND (approved_refund_cents IS NULL OR approved_refund_cents BETWEEN 0 AND estimated_refund_cents)
  ),
  ADD CONSTRAINT "ck_return_requests_approved" CHECK (
    status IN ('requested', 'rejected', 'cancelled') OR approved_at IS NOT NULL
  ),
  ADD CONSTRAINT "ck_return_requests_rejected" CHECK (
    status <> 'rejected' OR (rejected_at IS NOT NULL AND rejection_reason IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_return_requests_cancelled" CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  ADD CONSTRAINT "ck_return_requests_inspected" CHECK (
    status NOT IN ('inspected', 'rejected_after_inspection', 'resolved')
    OR (inspected_at IS NOT NULL AND received_at IS NOT NULL AND approved_refund_cents IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_return_requests_resolved" CHECK (status <> 'resolved' OR resolved_at IS NOT NULL);

ALTER TABLE "return_request_items"
  ADD CONSTRAINT "ck_return_request_items_amounts" CHECK (
    refund_cents IS NOT NULL AND refund_cents >= 0 AND tax_cents BETWEEN 0 AND refund_cents
  );
