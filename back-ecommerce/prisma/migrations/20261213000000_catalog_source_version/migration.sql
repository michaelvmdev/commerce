-- Versión del producto en el ERP: el consumidor de ProductCreated/ProductUpdated ignora
-- eventos atrasados (ADR 0003), igual que variant_prices.source_version.
ALTER TABLE "products" ADD COLUMN "source_version" BIGINT NOT NULL DEFAULT 0;
