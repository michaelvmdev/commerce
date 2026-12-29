-- Un cobro aplicado en parte puede completarse después sobre la misma cuota (aplicar S/ 60 hoy y el
-- resto otro día). Las aplicaciones siguen siendo de solo inserción y con su fecha: el índice único por
-- cobro y cuota impedía la segunda.
DROP INDEX IF EXISTS "receipt_applications_receipt_installment_key";
