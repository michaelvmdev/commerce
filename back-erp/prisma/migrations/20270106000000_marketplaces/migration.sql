-- Marketplaces (doc 18): cuentas, publicaciones y pedidos importados.

-- CreateTable
CREATE TABLE "marketplace_accounts" (
    "id" UUID NOT NULL,
    "code" VARCHAR(6) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "stock_buffer_units" INTEGER NOT NULL DEFAULT 0,
    "price_list_id" UUID,
    "settlement_days" INTEGER NOT NULL DEFAULT 15,
    "order_cursor" VARCHAR(200),
    "last_order_sync_at" TIMESTAMPTZ(6),
    "last_offer_sync_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "marketplace_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_listings" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "external_sku" VARCHAR(80) NOT NULL,
    "external_listing_id" VARCHAR(80),
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "published_stock" INTEGER,
    "published_price_cents" BIGINT,
    "published_at" TIMESTAMPTZ(6),
    "sync_status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "sync_attempts" INTEGER NOT NULL DEFAULT 0,
    "next_sync_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "marketplace_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_orders" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "external_order_id" VARCHAR(80) NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'received',
    "payload" JSONB NOT NULL,
    "placed_at" TIMESTAMPTZ(6) NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "sales_order_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(300),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" VARCHAR(250),
    "shipment_reported_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "marketplace_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_accounts_code_key" ON "marketplace_accounts"("code");

-- CreateIndex
CREATE INDEX "marketplace_listings_sync_status_next_sync_at_idx" ON "marketplace_listings"("sync_status", "next_sync_at");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_listings_account_id_variant_id_key" ON "marketplace_listings"("account_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_listings_account_id_external_sku_key" ON "marketplace_listings"("account_id", "external_sku");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_orders_sales_order_id_key" ON "marketplace_orders"("sales_order_id");

-- CreateIndex
CREATE INDEX "marketplace_orders_status_next_attempt_at_idx" ON "marketplace_orders"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_orders_account_id_external_order_id_key" ON "marketplace_orders"("account_id", "external_order_id");

-- AddForeignKey
ALTER TABLE "marketplace_accounts" ADD CONSTRAINT "marketplace_accounts_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "marketplace_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_orders" ADD CONSTRAINT "marketplace_orders_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "marketplace_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_orders" ADD CONSTRAINT "marketplace_orders_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Reglas (doc 18) ───────────────────────────────────────────────────────

CREATE SEQUENCE marketplace_sales_order_number_seq START 1;

ALTER TABLE "marketplace_accounts"
  ADD CONSTRAINT "ck_marketplace_accounts" CHECK (
    code ~ '^[A-Z][A-Z0-9]{1,5}$'
    AND code NOT IN ('WEB', 'VD', 'CULQI', 'MKT')
    AND length(btrim(name)) BETWEEN 2 AND 120
    AND provider IN ('fake', 'mercadolibre', 'falabella', 'ripley')
    AND stock_buffer_units BETWEEN 0 AND 1000000
    AND settlement_days BETWEEN 0 AND 120
  );

ALTER TABLE "marketplace_listings"
  ADD CONSTRAINT "ck_marketplace_listings" CHECK (
    status IN ('active', 'paused')
    AND sync_status IN ('pending', 'synced', 'failed')
    AND length(btrim(external_sku)) > 0
    AND (external_listing_id IS NULL OR length(btrim(external_listing_id)) > 0)
    AND (published_stock IS NULL OR published_stock >= 0)
    AND (published_price_cents IS NULL OR published_price_cents > 0)
    AND (published_at IS NULL) = (published_stock IS NULL)
    AND (sync_status <> 'failed' OR last_error IS NOT NULL)
    AND sync_attempts >= 0
  );

ALTER TABLE "marketplace_orders"
  ADD CONSTRAINT "ck_marketplace_orders" CHECK (
    source IN ('api', 'manual')
    AND status IN ('received', 'imported', 'failed', 'cancelled')
    AND length(btrim(external_order_id)) > 0
    AND total_cents > 0
    AND (status <> 'imported' OR sales_order_id IS NOT NULL)
    AND (status <> 'failed' OR last_error IS NOT NULL)
    AND (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (cancelled_at IS NULL OR cancel_reason IS NOT NULL)
    AND (source <> 'manual' OR created_by_user_id IS NOT NULL)
    AND (shipment_reported_at IS NULL OR sales_order_id IS NOT NULL)
    AND attempts >= 0
  );

-- El pedido de un marketplace no cambia de cuenta ni de id, y una vez enlazado no se desenlaza.
CREATE FUNCTION fn_marketplace_orders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un pedido de marketplace no se borra' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.account_id <> OLD.account_id OR NEW.external_order_id <> OLD.external_order_id
     OR NEW.source <> OLD.source OR NEW.placed_at <> OLD.placed_at THEN
    RAISE EXCEPTION 'La cuenta, el id, el origen y la fecha del pedido no cambian' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.sales_order_id IS NOT NULL AND NEW.sales_order_id IS DISTINCT FROM OLD.sales_order_id THEN
    RAISE EXCEPTION 'El pedido ya tiene su pedido de venta' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'Un pedido cancelado no se reabre' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_marketplace_orders_guard
  BEFORE UPDATE OR DELETE ON "marketplace_orders"
  FOR EACH ROW EXECUTE FUNCTION fn_marketplace_orders_guard();

-- El código de la cuenta no cambia (arma referencias y el proveedor del cobro).
CREATE FUNCTION fn_marketplace_accounts_code_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code OR NEW.provider <> OLD.provider THEN
    RAISE EXCEPTION 'El código y el proveedor de la cuenta no cambian' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_marketplace_accounts_code_fixed
  BEFORE UPDATE ON "marketplace_accounts"
  FOR EACH ROW EXECUTE FUNCTION fn_marketplace_accounts_code_fixed();

-- Pedido de venta de un marketplace: número `MKT-`, referencia `<código>:<id>`, boleta o factura y el cobro.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "ck_sales_orders_marketplace"
    CHECK (channel <> 'marketplace' OR (
          number ~ '^MKT-[0-9]{6,}$'
      AND external_reference ~ '^[A-Z][A-Z0-9]{1,5}:.+$'
      AND payment IS NOT NULL
      AND payment_terms_days = 0));
