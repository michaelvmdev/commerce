-- Pedidos de venta del e-commerce (doc 15 §1, doc 05 §5): nacen con `OrderPaid`, que trae el
-- cobro y el método de envío elegido por el cliente.
ALTER TABLE "sales_orders"
  ADD COLUMN "payment" JSONB,
  ADD COLUMN "shipping" JSONB;

-- Anulado ⇔ fecha y motivo de anulación.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "ck_sales_orders_cancelled" CHECK (
    (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (cancelled_at IS NULL OR cancel_reason IS NOT NULL)
  );

-- Un despacho despachado tiene fecha de despacho.
ALTER TABLE "shipments"
  ADD CONSTRAINT "ck_shipments_dispatched" CHECK (
    status IN ('pending', 'picking', 'packed', 'cancelled') OR dispatched_at IS NOT NULL
  );

ALTER TABLE "shipment_items"
  ADD CONSTRAINT "ck_shipment_items_quantity" CHECK (quantity > 0);

-- Una línea del pedido va una sola vez en un mismo despacho.
CREATE UNIQUE INDEX "shipment_items_shipment_id_sales_order_line_id_key"
  ON "shipment_items" ("shipment_id", "sales_order_line_id");
