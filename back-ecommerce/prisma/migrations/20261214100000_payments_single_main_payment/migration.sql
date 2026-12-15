-- Pagos (doc 04): un solo pago principal de Culqi por pedido. Dos pestañas que pagan a la vez
-- chocan aquí en lugar de crear dos pagos (y cobrar dos veces). Los cargos sueltos (duplicados o
-- tardíos, registrados para devolverlos) llevan metadata.stray = true y no cuentan.
CREATE UNIQUE INDEX "payments_order_main_key"
  ON "payments" ("order_id")
  WHERE "provider" = 'culqi' AND ("metadata" ->> 'stray') IS DISTINCT FROM 'true';

