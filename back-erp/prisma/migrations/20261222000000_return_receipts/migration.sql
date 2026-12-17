-- Recepción e inspección de devoluciones del e-commerce (returns, fase 3; doc 06 §3 y doc 13 §10.2).
-- Nace con `ReturnRequested` (devolución aprobada en la tienda) y se inspecciona en el almacén: lo
-- aceptado vuelve al stock con un documento `customer_return` al costo con el que salió y la tienda
-- recibe `ReturnInspected`. Las tablas no tenían filas: ningún proceso las escribía todavía.
ALTER TABLE "return_receipts"
  ADD COLUMN "external_order_id" VARCHAR(80) NOT NULL,
  ADD COLUMN "external_return_number" BIGINT NOT NULL,
  ADD COLUMN "reason_code" VARCHAR(40) NOT NULL,
  ADD COLUMN "reason_name" VARCHAR(120) NOT NULL,
  ADD COLUMN "reason_restockable" BOOLEAN NOT NULL,
  ADD COLUMN "reason_is_defect" BOOLEAN NOT NULL,
  ADD COLUMN "customer_comment" VARCHAR(1000),
  ADD COLUMN "customer_name" VARCHAR(200) NOT NULL,
  ADD COLUMN "customer_email" VARCHAR(254) NOT NULL,
  ADD COLUMN "inspected_by_name" VARCHAR(200),
  ADD COLUMN "approved_at" TIMESTAMPTZ(6) NOT NULL,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "return_receipt_items"
  ADD COLUMN "external_line_id" VARCHAR(80) NOT NULL,
  ADD COLUMN "sku" VARCHAR(60) NOT NULL,
  ADD COLUMN "product_name" VARCHAR(250) NOT NULL,
  ADD COLUMN "requested_refund_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "accepted" BOOLEAN;

-- Cada línea del pedido aparece una vez por recepción.
CREATE UNIQUE INDEX "return_receipt_items_line_key"
  ON "return_receipt_items" ("receipt_id", "sales_order_line_id");
CREATE INDEX "return_receipts_status_idx" ON "return_receipts" ("status", "created_at");

ALTER TABLE "return_receipts"
  -- `received` y `closed` llegarán con la logística inversa (recojo por courier) y el cierre.
  ADD CONSTRAINT "ck_return_receipts_status" CHECK (status IN ('awaiting', 'inspected')),
  ADD CONSTRAINT "ck_return_receipts_inspected" CHECK (
    status <> 'inspected'
    OR (received_at IS NOT NULL AND inspected_at IS NOT NULL AND inspected_by_user_id IS NOT NULL
        AND received_at <= inspected_at)
  ),
  ADD CONSTRAINT "ck_return_receipts_number" CHECK (number ~ '^DEV-[0-9]+$');

ALTER TABLE "return_receipt_items"
  ADD CONSTRAINT "ck_return_receipt_items_quantity" CHECK (quantity > 0 AND requested_refund_cents >= 0),
  ADD CONSTRAINT "ck_return_receipt_items_condition" CHECK (
    condition IS NULL OR condition IN ('resellable', 'damaged', 'defective')
  ),
  ADD CONSTRAINT "ck_return_receipt_items_destination" CHECK (
    destination IS NULL OR destination IN ('stock', 'quarantine', 'scrap', 'supplier')
  ),
  -- Lo aceptado tiene estado y destino (solo lo revendible vuelve a la venta); lo rechazado no se
  -- mueve (vuelve al cliente).
  ADD CONSTRAINT "ck_return_receipt_items_inspection" CHECK (
    accepted IS NULL
    OR (accepted AND condition IS NOT NULL AND destination IS NOT NULL
        AND (destination <> 'stock' OR condition = 'resellable'))
    OR (NOT accepted AND condition IS NOT NULL AND destination IS NULL)
  );
