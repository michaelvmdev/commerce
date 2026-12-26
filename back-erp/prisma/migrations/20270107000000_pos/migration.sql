-- Punto de venta (doc 19): cajas, turnos, ventas presenciales con sus pagos, anulaciones y devoluciones.

-- CreateTable
CREATE TABLE "pos_registers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(10) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "price_list_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "cash_on_hand_cents" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pos_registers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_sessions" (
    "id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "register_id" UUID NOT NULL,
    "cashier_user_id" UUID NOT NULL,
    "cashier_name" VARCHAR(200) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'open',
    "previous_cash_cents" BIGINT NOT NULL,
    "opening_float_cents" BIGINT NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by_user_id" UUID,
    "closed_by_name" VARCHAR(200),
    "expected_cash_cents" BIGINT,
    "counted_cash_cents" BIGINT,
    "difference_cents" BIGINT,
    "deposit_cents" BIGINT,
    "closing_notes" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pos_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_cash_movements" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_cash_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_sales" (
    "id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "session_id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "inventory_document_id" UUID NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "total_cents" BIGINT NOT NULL,
    "change_cents" BIGINT NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(300),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "pos_sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_payments" (
    "id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "medium" VARCHAR(10) NOT NULL,
    "provider" VARCHAR(20),
    "amount_cents" BIGINT NOT NULL,
    "tendered_cents" BIGINT,
    "operation_number" VARCHAR(40),
    "card_brand" VARCHAR(20),
    "card_last4" CHAR(4),

    CONSTRAINT "pos_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_returns" (
    "id" UUID NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "sale_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "reason" VARCHAR(250) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "inventory_document_id" UUID NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(300),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "pos_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_return_lines" (
    "id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "sales_order_line_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "tax_cents" BIGINT NOT NULL,
    "to_status" VARCHAR(10) NOT NULL,

    CONSTRAINT "pos_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_refunds" (
    "id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "medium" VARCHAR(10) NOT NULL,
    "payment_id" UUID,
    "amount_cents" BIGINT NOT NULL,

    CONSTRAINT "pos_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pos_registers_code_key" ON "pos_registers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "pos_sessions_number_key" ON "pos_sessions"("number");

-- CreateIndex
CREATE INDEX "pos_sessions_register_id_opened_at_idx" ON "pos_sessions"("register_id", "opened_at");

-- CreateIndex
CREATE INDEX "pos_sessions_status_opened_at_idx" ON "pos_sessions"("status", "opened_at");

-- CreateIndex
CREATE INDEX "pos_cash_movements_session_id_idx" ON "pos_cash_movements"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_sales_number_key" ON "pos_sales"("number");

-- CreateIndex
CREATE UNIQUE INDEX "pos_sales_sales_order_id_key" ON "pos_sales"("sales_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_sales_inventory_document_id_key" ON "pos_sales"("inventory_document_id");

-- CreateIndex
CREATE INDEX "pos_sales_session_id_idx" ON "pos_sales"("session_id");

-- CreateIndex
CREATE INDEX "pos_sales_status_next_attempt_at_idx" ON "pos_sales"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "pos_payments_sale_id_line_number_key" ON "pos_payments"("sale_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "pos_returns_number_key" ON "pos_returns"("number");

-- CreateIndex
CREATE UNIQUE INDEX "pos_returns_inventory_document_id_key" ON "pos_returns"("inventory_document_id");

-- CreateIndex
CREATE INDEX "pos_returns_sale_id_idx" ON "pos_returns"("sale_id");

-- CreateIndex
CREATE INDEX "pos_returns_session_id_idx" ON "pos_returns"("session_id");

-- CreateIndex
CREATE INDEX "pos_returns_status_next_attempt_at_idx" ON "pos_returns"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "pos_return_lines_return_id_sales_order_line_id_key" ON "pos_return_lines"("return_id", "sales_order_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_refunds_return_id_line_number_key" ON "pos_refunds"("return_id", "line_number");

-- AddForeignKey
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_registers" ADD CONSTRAINT "pos_registers_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sessions" ADD CONSTRAINT "pos_sessions_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "pos_registers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "pos_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "pos_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_inventory_document_id_fkey" FOREIGN KEY ("inventory_document_id") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_payments" ADD CONSTRAINT "pos_payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "pos_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_returns" ADD CONSTRAINT "pos_returns_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "pos_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_returns" ADD CONSTRAINT "pos_returns_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "pos_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_returns" ADD CONSTRAINT "pos_returns_inventory_document_id_fkey" FOREIGN KEY ("inventory_document_id") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_return_lines" ADD CONSTRAINT "pos_return_lines_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "pos_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_return_lines" ADD CONSTRAINT "pos_return_lines_sales_order_line_id_fkey" FOREIGN KEY ("sales_order_line_id") REFERENCES "sales_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_refunds" ADD CONSTRAINT "pos_refunds_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "pos_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_refunds" ADD CONSTRAINT "pos_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "pos_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Reglas (doc 19) ───────────────────────────────────────────────────────

CREATE SEQUENCE pos_session_number_seq START 1;
CREATE SEQUENCE pos_sales_order_number_seq START 1;
CREATE SEQUENCE pos_return_number_seq START 1;

ALTER TABLE "pos_registers"
  ADD CONSTRAINT "ck_pos_registers" CHECK (
    code ~ '^[A-Z0-9]{2,10}$'
    AND length(btrim(name)) BETWEEN 2 AND 120
    AND cash_on_hand_cents >= 0
  );

-- Abierto: sin arqueo. Cerrado: arqueo completo, diferencia = contado − esperado y depósito ≤ contado.
ALTER TABLE "pos_sessions"
  ADD CONSTRAINT "ck_pos_sessions" CHECK (
    number ~ '^TUR-[0-9]{6,}$'
    AND status IN ('open', 'closed')
    AND previous_cash_cents >= 0
    AND opening_float_cents >= 0
    AND (status = 'closed') = (closed_at IS NOT NULL)
    AND (status = 'closed') = (closed_by_user_id IS NOT NULL)
    AND (status = 'closed') = (counted_cash_cents IS NOT NULL)
    AND (status = 'closed') = (expected_cash_cents IS NOT NULL)
    AND (status = 'closed') = (difference_cents IS NOT NULL)
    AND (status = 'closed') = (deposit_cents IS NOT NULL)
    AND (counted_cash_cents IS NULL OR (
          counted_cash_cents >= 0
      AND expected_cash_cents >= 0
      AND difference_cents = counted_cash_cents - expected_cash_cents
      AND deposit_cents BETWEEN 0 AND counted_cash_cents))
    AND (closed_at IS NULL OR closed_at >= opened_at)
  );

-- Una caja y un cajero tienen a lo más un turno abierto.
CREATE UNIQUE INDEX "pos_sessions_open_register_key" ON "pos_sessions"("register_id") WHERE status = 'open';
CREATE UNIQUE INDEX "pos_sessions_open_cashier_key" ON "pos_sessions"("cashier_user_id") WHERE status = 'open';

ALTER TABLE "pos_cash_movements"
  ADD CONSTRAINT "ck_pos_cash_movements" CHECK (
    kind IN ('pay_in', 'pay_out')
    AND amount_cents > 0
    AND length(btrim(reason)) BETWEEN 3 AND 200
  );

ALTER TABLE "pos_sales"
  ADD CONSTRAINT "ck_pos_sales" CHECK (
    number ~ '^POS-[0-9]{6,}$'
    AND status IN ('pending', 'completed')
    AND (status = 'completed') = (completed_at IS NOT NULL)
    AND total_cents > 0
    AND change_cents >= 0
    AND attempts >= 0
  );

-- Efectivo sin adquirente ni operación (con lo recibido); tarjeta y billetera con su adquirente y operación.
ALTER TABLE "pos_payments"
  ADD CONSTRAINT "ck_pos_payments" CHECK (
    amount_cents > 0
    AND line_number > 0
    AND (
         (medium = 'cash' AND provider IS NULL AND operation_number IS NULL
            AND tendered_cents IS NOT NULL AND tendered_cents >= amount_cents)
      OR (medium = 'card' AND provider IN ('niubiz', 'izipay') AND tendered_cents IS NULL)
      OR (medium = 'wallet' AND provider IN ('yape', 'plin') AND tendered_cents IS NULL))
    AND (medium = 'cash' OR operation_number ~ '^[A-Za-z0-9-]{1,40}$')
    AND (card_brand IS NULL OR medium = 'card')
    AND (card_last4 IS NULL OR (medium = 'card' AND card_last4 ~ '^[0-9]{4}$'))
  );

-- El número de operación identifica el cobro ante su adquirente (cruza con su liquidación).
CREATE UNIQUE INDEX "pos_payments_provider_operation_key"
  ON "pos_payments"("provider", "operation_number") WHERE provider IS NOT NULL;

ALTER TABLE "pos_returns"
  ADD CONSTRAINT "ck_pos_returns" CHECK (
    number ~ '^DPOS-[0-9]{6,}$'
    AND kind IN ('void', 'return')
    AND status IN ('pending', 'completed')
    AND (status = 'completed') = (completed_at IS NOT NULL)
    AND amount_cents > 0
    AND length(btrim(reason)) BETWEEN 3 AND 250
    AND attempts >= 0
  );

-- Una sola anulación por venta.
CREATE UNIQUE INDEX "pos_returns_void_key" ON "pos_returns"("sale_id") WHERE kind = 'void';

ALTER TABLE "pos_return_lines"
  ADD CONSTRAINT "ck_pos_return_lines" CHECK (
    quantity > 0
    AND amount_cents >= 0
    AND tax_cents BETWEEN 0 AND amount_cents
    AND to_status IN ('available', 'damaged')
  );

ALTER TABLE "pos_refunds"
  ADD CONSTRAINT "ck_pos_refunds" CHECK (
    medium IN ('cash', 'card', 'wallet')
    AND amount_cents > 0
    AND line_number > 0
    AND (medium = 'cash') = (payment_id IS NULL)
  );

-- Los códigos de los adquirentes de caja son proveedores de cobro: ninguna cuenta de marketplace los usa.
ALTER TABLE "marketplace_accounts" DROP CONSTRAINT "ck_marketplace_accounts";
ALTER TABLE "marketplace_accounts"
  ADD CONSTRAINT "ck_marketplace_accounts" CHECK (
    code ~ '^[A-Z][A-Z0-9]{1,5}$'
    AND code NOT IN ('WEB', 'VD', 'MKT', 'POS', 'CULQI', 'NIUBIZ', 'IZIPAY', 'YAPE', 'PLIN')
    AND length(btrim(name)) BETWEEN 2 AND 120
    AND provider IN ('fake', 'mercadolibre', 'falabella', 'ripley')
    AND stock_buffer_units BETWEEN 0 AND 1000000
    AND settlement_days BETWEEN 0 AND 120
  );

-- Pedido de venta de la tienda física: número `POS-`, referencia = número, cobrado y entregado en el acto.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "ck_sales_orders_pos"
    CHECK (channel <> 'pos' OR (
          number ~ '^POS-[0-9]{6,}$'
      AND external_reference = number
      AND payment_terms_days = 0));

-- La caja no cambia de código ni se borra (arma los números de sus turnos y su historia).
CREATE FUNCTION fn_pos_registers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una caja no se borra: se desactiva' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'El código de la caja no cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_pos_registers_guard
  BEFORE UPDATE OR DELETE ON "pos_registers"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_registers_guard();

-- Un turno no se borra, no cambia de caja, cajero ni apertura, y cerrado es final.
CREATE FUNCTION fn_pos_sessions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un turno de caja no se borra' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'Un turno cerrado no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.number <> OLD.number OR NEW.register_id <> OLD.register_id
     OR NEW.cashier_user_id <> OLD.cashier_user_id OR NEW.opened_at <> OLD.opened_at
     OR NEW.previous_cash_cents <> OLD.previous_cash_cents
     OR NEW.opening_float_cents <> OLD.opening_float_cents THEN
    RAISE EXCEPTION 'La caja, el cajero y la apertura del turno no cambian' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_pos_sessions_guard
  BEFORE UPDATE OR DELETE ON "pos_sessions"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_sessions_guard();

-- Movimientos, ventas y devoluciones solo se registran en un turno abierto.
CREATE FUNCTION fn_pos_session_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_sessions WHERE id = NEW.session_id AND status = 'open') THEN
    RAISE EXCEPTION 'El turno de caja no está abierto' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_pos_cash_movements_session_open
  BEFORE INSERT ON "pos_cash_movements"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_session_open();
CREATE TRIGGER trg_pos_sales_session_open
  BEFORE INSERT ON "pos_sales"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_session_open();
CREATE TRIGGER trg_pos_returns_session_open
  BEFORE INSERT ON "pos_returns"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_session_open();

-- Movimientos, pagos, líneas devueltas y reembolsos son solo de inserción.
CREATE FUNCTION fn_pos_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Este registro de caja no se modifica ni se borra' USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER trg_pos_cash_movements_append_only
  BEFORE UPDATE OR DELETE ON "pos_cash_movements"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_append_only();
CREATE TRIGGER trg_pos_payments_append_only
  BEFORE UPDATE OR DELETE ON "pos_payments"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_append_only();
CREATE TRIGGER trg_pos_return_lines_append_only
  BEFORE UPDATE OR DELETE ON "pos_return_lines"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_append_only();
CREATE TRIGGER trg_pos_refunds_append_only
  BEFORE UPDATE OR DELETE ON "pos_refunds"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_append_only();

-- Venta y devolución: solo avanzan sus pasos pendientes; lo demás es fijo y completada es final.
CREATE FUNCTION fn_pos_sales_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una venta de caja no se borra' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'completed' THEN
    RAISE EXCEPTION 'Una venta completada no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.number <> OLD.number OR NEW.session_id <> OLD.session_id
     OR NEW.sales_order_id <> OLD.sales_order_id
     OR NEW.inventory_document_id <> OLD.inventory_document_id
     OR NEW.total_cents <> OLD.total_cents OR NEW.change_cents <> OLD.change_cents
     OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'La venta de caja no cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_pos_sales_guard
  BEFORE UPDATE OR DELETE ON "pos_sales"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_sales_guard();

CREATE FUNCTION fn_pos_returns_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una devolución de caja no se borra' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'completed' THEN
    RAISE EXCEPTION 'Una devolución completada no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.number <> OLD.number OR NEW.sale_id <> OLD.sale_id OR NEW.session_id <> OLD.session_id
     OR NEW.kind <> OLD.kind OR NEW.reason <> OLD.reason OR NEW.amount_cents <> OLD.amount_cents
     OR NEW.inventory_document_id <> OLD.inventory_document_id
     OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'La devolución de caja no cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_pos_returns_guard
  BEFORE UPDATE OR DELETE ON "pos_returns"
  FOR EACH ROW EXECUTE FUNCTION fn_pos_returns_guard();
