-- Notas de crédito parciales por devolución (billing, fase 3; doc 15 §5.4): `RefundCompleted` del
-- e-commerce trae lo reembolsado por línea y la nota (motivo 07) guarda el id del reembolso para
-- no emitirla dos veces. El tope acumulado sobre el comprobante ya lo controla
-- `fn_credit_note_within_reference`.
ALTER TABLE "invoices" ADD COLUMN "external_reference" VARCHAR(80);

CREATE UNIQUE INDEX "invoices_external_reference_key" ON "invoices" ("external_reference")
  WHERE external_reference IS NOT NULL AND status <> 'rejected';

ALTER TABLE "invoices"
  ADD CONSTRAINT "ck_invoices_external_reference" CHECK (
    external_reference IS NULL OR doc_type = 'nota_credito'
  );
