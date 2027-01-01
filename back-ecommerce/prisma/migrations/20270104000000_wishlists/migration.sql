-- Listas de deseos del cliente (doc 02 §7): una predeterminada por cliente, nombres sin repetir,
-- enlace para compartir solo en las públicas. Las tablas vienen de la migración inicial.

-- Una sola lista predeterminada por cliente (Prisma no modela índices parciales).
CREATE UNIQUE INDEX "wishlists_customer_default_key" ON "wishlists"("customer_id") WHERE ("is_default");

-- Nombre único por cliente sin importar mayúsculas (índice por expresión, fuera de Prisma).
CREATE UNIQUE INDEX "wishlists_customer_name_key" ON "wishlists"("customer_id", lower("name"));

ALTER TABLE "wishlists"
  ADD CONSTRAINT "ck_wishlists_name" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  ADD CONSTRAINT "ck_wishlists_share" CHECK ("is_public" = ("share_token" IS NOT NULL)),
  ADD CONSTRAINT "ck_wishlists_share_token" CHECK ("share_token" IS NULL OR length("share_token") >= 32);

ALTER TABLE "wishlist_items"
  ADD CONSTRAINT "ck_wishlist_items_price" CHECK ("price_at_add_cents" IS NULL OR "price_at_add_cents" >= 0);
