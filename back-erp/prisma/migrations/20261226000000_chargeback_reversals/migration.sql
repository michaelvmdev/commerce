-- Contracargos informados por la tienda (`ChargeDisputed` / `DisputeResolved`, doc 15 §8.3):
-- un contracargo ganado se anota como `reversal` (resta de lo acreditado).
ALTER TABLE "receivable_credits" DROP CONSTRAINT "ck_receivable_credits";
ALTER TABLE "receivable_credits"
  ADD CONSTRAINT "ck_receivable_credits" CHECK (
    kind IN ('refund', 'chargeback', 'reversal') AND amount_cents > 0
    AND (kind <> 'reversal' OR external_id LIKE 'dispute:%')
  );
