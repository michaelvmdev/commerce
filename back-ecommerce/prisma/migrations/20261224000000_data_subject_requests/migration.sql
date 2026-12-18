-- Derechos ARCO (Ley 29733, doc 08 §2.2): canal y concurrencia optimista de las solicitudes.
ALTER TABLE "data_subject_requests"
  ADD COLUMN "channel" VARCHAR(20) NOT NULL DEFAULT 'staff',
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "data_subject_requests_customer_id_idx" ON "data_subject_requests"("customer_id");

ALTER TABLE "data_subject_requests"
  ADD CONSTRAINT "ck_data_subject_requests_values" CHECK (
    channel IN ('self_service', 'staff')
    AND version >= 0
    AND email = lower(email)
    AND (details IS NULL OR length(details) <= 2000)
  ),
  -- Atendida o denegada ⇔ tiene respuesta y fecha; abierta ⇔ ninguna de las dos.
  ADD CONSTRAINT "ck_data_subject_requests_closed" CHECK (
    (status IN ('completed', 'rejected')) = (completed_at IS NOT NULL)
    AND (status IN ('completed', 'rejected')) = (response IS NOT NULL)
  ),
  -- Una solicitud desde la cuenta siempre es del titular con cuenta.
  ADD CONSTRAINT "ck_data_subject_requests_self_service" CHECK (
    channel <> 'self_service' OR customer_id IS NOT NULL
  );

-- Cliente anonimizado ⇔ con fecha de anonimización.
ALTER TABLE "customers"
  ADD CONSTRAINT "ck_customers_anonymized" CHECK ((status = 'anonymized') = (anonymized_at IS NOT NULL));
