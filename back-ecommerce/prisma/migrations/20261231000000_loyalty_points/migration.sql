-- Programa de puntos (doc 08 §4; decisiones en §4.3): canje por cupón personal de `promotions`,
-- montos de canje y vigencia del cupón en el programa, y promociones del sistema (`managed_by`)
-- que el backoffice no edita.

-- AlterTable
ALTER TABLE "loyalty_programs" ADD COLUMN     "coupon_valid_days" SMALLINT NOT NULL DEFAULT 90,
ADD COLUMN     "redemption_points" INTEGER[] DEFAULT ARRAY[500, 1000, 2000, 5000]::INTEGER[],
ADD COLUMN     "started_at" TIMESTAMPTZ(6),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "managed_by" VARCHAR(20);

-- AlterTable
ALTER TABLE "value_transactions" ADD COLUMN     "coupon_code_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "value_transactions_order_earn_key" ON "value_transactions"("account_id", "order_id") WHERE (type = 'earn');

-- CreateIndex
CREATE INDEX "value_transactions_source_transaction_id_idx" ON "value_transactions"("source_transaction_id");

-- CreateIndex
CREATE INDEX "value_transactions_coupon_code_id_idx" ON "value_transactions"("coupon_code_id");

-- CreateIndex
CREATE UNIQUE INDEX "value_transactions_coupon_refund_key" ON "value_transactions"("coupon_code_id") WHERE (type = 'refund');

-- AddForeignKey
ALTER TABLE "value_transactions" ADD CONSTRAINT "value_transactions_coupon_code_id_fkey" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Programa: opciones de canje, vigencia del cupón y activación coherentes.
ALTER TABLE "loyalty_programs"
  ADD CONSTRAINT "ck_loyalty_programs_redemption" CHECK (
    redemption_points IS NOT NULL
    AND cardinality(redemption_points) BETWEEN 1 AND 8
    AND coupon_valid_days BETWEEN 1 AND 365
    AND (expiration_months IS NULL OR expiration_months BETWEEN 1 AND 60)
  ),
  ADD CONSTRAINT "ck_loyalty_programs_active" CHECK (
    NOT is_active OR (started_at IS NOT NULL AND points_per_sol > 0 AND cents_per_hundred_points > 0)
  );

-- Movimientos: el signo sigue al tipo y solo el canje y su devolución apuntan a un cupón.
ALTER TABLE "value_transactions"
  ADD CONSTRAINT "ck_value_transactions_sign" CHECK (
    (type IN ('issue', 'earn', 'bonus', 'refund') AND amount > 0)
    OR (type IN ('redeem', 'expire', 'revert') AND amount < 0)
    OR type = 'adjust'
  ),
  ADD CONSTRAINT "ck_value_transactions_coupon" CHECK (
    coupon_code_id IS NULL OR type IN ('redeem', 'refund')
  ),
  ADD CONSTRAINT "ck_value_transactions_lot" CHECK (
    source_transaction_id IS NULL OR amount < 0
  );

ALTER TABLE "promotions"
  ADD CONSTRAINT "ck_promotions_managed_by" CHECK (managed_by IS NULL OR managed_by = 'loyalty');
