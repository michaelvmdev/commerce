-- Cobros de Culqi (receivables, fase 3; doc 15 §6.1, §8.3 y §10): una cuenta por cobrar a Culqi
-- por cada cargo (`OrderPaid`), los reembolsos y contracargos que bajan lo que debe, las
-- liquidaciones que la pagan y el cierre diario de ventas.

-- ─── Cuenta por cobrar ──────────────────────────────────────────────────────
ALTER TABLE "receivables"
  ADD COLUMN "sales_order_id" UUID REFERENCES "sales_orders" ("id"),
  ADD COLUMN "credited_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "estimated_fee_cents" BIGINT,
  ADD COLUMN "charged_at" TIMESTAMPTZ(6);

CREATE INDEX "receivables_sales_order_idx" ON "receivables" ("sales_order_id");

-- Saldo = total − retenido − acreditado (reembolsos, contracargos) − pagado. Solo el de la
-- pasarela puede quedar negativo: un reembolso que Culqi descontará en una liquidación posterior.
ALTER TABLE "receivables" DROP CONSTRAINT "ck_receivables_amounts";
ALTER TABLE "receivables"
  ADD CONSTRAINT "ck_receivables_amounts" CHECK (
    total_cents >= 0 AND paid_cents >= 0 AND withheld_cents >= 0 AND credited_cents >= 0
    AND withheld_cents + credited_cents <= total_cents
    AND balance_cents = total_cents - withheld_cents - credited_cents - paid_cents
    AND (balance_cents >= 0 OR debtor_kind = 'psp')
  ),
  ADD CONSTRAINT "ck_receivables_psp" CHECK (
    debtor_kind <> 'psp' OR (external_charge_id IS NOT NULL AND charged_at IS NOT NULL)
  ),
  ADD CONSTRAINT "ck_receivables_fee" CHECK (estimated_fee_cents IS NULL OR estimated_fee_cents >= 0);

-- Reembolsos y contracargos: lo que la pasarela devolvió al cliente sobre el cargo.
CREATE TABLE "receivable_credits" (
  "id" UUID NOT NULL,
  "receivable_id" UUID NOT NULL REFERENCES "receivables" ("id"),
  "kind" VARCHAR(12) NOT NULL,
  "external_id" VARCHAR(80) NOT NULL,
  "return_external_id" VARCHAR(80),
  "amount_cents" BIGINT NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "receivable_credits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_receivable_credits" CHECK (kind IN ('refund', 'chargeback') AND amount_cents > 0)
);
CREATE UNIQUE INDEX "receivable_credits_external_key" ON "receivable_credits" ("kind", "external_id");
CREATE INDEX "receivable_credits_receivable_idx" ON "receivable_credits" ("receivable_id");
CREATE INDEX "receivable_credits_occurred_idx" ON "receivable_credits" ("occurred_at");

-- ─── Liquidaciones de Culqi ─────────────────────────────────────────────────
ALTER TABLE "psp_settlements"
  ADD COLUMN "deposited_at" TIMESTAMPTZ(6),
  ADD COLUMN "deposit_reference" VARCHAR(80),
  ADD COLUMN "created_by_user_id" UUID,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "psp_settlements"
  ADD CONSTRAINT "ck_psp_settlements_amounts" CHECK (
    gross_cents >= 0 AND fees_cents >= 0 AND fees_tax_cents >= 0 AND refunds_cents >= 0 AND chargebacks_cents >= 0
  ),
  ADD CONSTRAINT "ck_psp_settlements_deposited" CHECK ((status = 'deposited') = (deposited_at IS NOT NULL));

ALTER TABLE "psp_settlement_items"
  ADD COLUMN "fee_tax_cents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "exception" VARCHAR(160);

ALTER TABLE "psp_settlement_items"
  ADD CONSTRAINT "ck_psp_settlement_items" CHECK (
    kind IN ('charge', 'refund', 'chargeback') AND external_charge_id IS NOT NULL
    AND amount_cents > 0 AND fee_cents >= 0 AND fee_tax_cents >= 0
  ),
  ADD CONSTRAINT "ck_psp_settlement_items_match" CHECK (
    (matched AND receivable_id IS NOT NULL AND exception IS NULL) OR (NOT matched AND exception IS NOT NULL)
  );
CREATE UNIQUE INDEX "psp_settlement_items_charge_key"
  ON "psp_settlement_items" ("settlement_id", "kind", "external_charge_id");

-- ─── Cierre diario de ventas ────────────────────────────────────────────────
ALTER TABLE "daily_sales_closings"
  ADD CONSTRAINT "ck_daily_sales_closings" CHECK (
    status IN ('open', 'ok', 'exceptions', 'closed')
    AND (status = 'closed') = (closed_at IS NOT NULL AND closed_by_user_id IS NOT NULL)
  );
