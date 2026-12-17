-- Proyección de los despachos del ERP en el pedido (`ShipmentDispatched`/`ShipmentDelivered`,
-- doc 05 §6.5). La tabla no tenía filas: ningún proceso la escribía todavía.
ALTER TABLE "order_shipments"
  ADD COLUMN "number" VARCHAR(30) NOT NULL,
  ADD COLUMN "carrier_code" VARCHAR(40),
  ADD COLUMN "estimated_from" DATE,
  ADD COLUMN "estimated_to" DATE,
  ADD COLUMN "received_by" VARCHAR(120);

-- Solo los hitos que publica el ERP; entregado ⇒ fecha de entrega.
ALTER TABLE "order_shipments"
  ADD CONSTRAINT "ck_order_shipments_status" CHECK (status IN ('dispatched', 'delivered')),
  ADD CONSTRAINT "ck_order_shipments_delivered" CHECK (
    status <> 'delivered' OR delivered_at IS NOT NULL
  ),
  ADD CONSTRAINT "ck_order_shipments_dispatched" CHECK (dispatched_at IS NOT NULL);
