-- Entrega de despachos y couriers (doc 05 §6.5): el ERP registra la entrega a mano y la publica
-- a la tienda (`ShipmentDelivered`).

-- Entregado ⇒ fecha de entrega, nunca anterior al despacho.
ALTER TABLE "shipments"
  ADD CONSTRAINT "ck_shipments_delivered" CHECK (
    (status <> 'delivered' OR delivered_at IS NOT NULL)
    AND (delivered_at IS NULL OR (dispatched_at IS NOT NULL AND delivered_at >= dispatched_at))
  );

-- Código del courier en mayúsculas; el enlace de seguimiento es https y lleva {tracking}.
ALTER TABLE "carriers"
  ADD CONSTRAINT "ck_carriers_code" CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'),
  ADD CONSTRAINT "ck_carriers_tracking_url_template" CHECK (
    tracking_url_template IS NULL
    OR (tracking_url_template LIKE 'https://%' AND strpos(tracking_url_template, '{tracking}') > 0)
  );

-- Bandeja de seguimiento: despachos en camino, los más antiguos primero.
CREATE INDEX "shipments_status_dispatched_at_idx" ON "shipments" ("status", "dispatched_at");
