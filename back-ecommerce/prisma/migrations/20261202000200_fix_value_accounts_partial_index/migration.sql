-- La condición `type IN (...)` del índice parcial se guarda en PostgreSQL como
-- `type = ANY (ARRAY[...])`, lo que hacía que Prisma detectara una diferencia y
-- quisiera recrear el índice en cada migración. Se reescribe con una condición
-- equivalente (los tipos son loyalty_points, store_credit y gift_card) que
-- PostgreSQL conserva tal cual.

-- DropIndex
DROP INDEX "value_accounts_customer_type_key";

-- CreateIndex
CREATE UNIQUE INDEX "value_accounts_customer_type_key" ON "value_accounts"("customer_id", "type") WHERE (type <> 'gift_card' AND customer_id IS NOT NULL);
