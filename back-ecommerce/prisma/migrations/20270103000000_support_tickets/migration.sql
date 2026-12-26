-- Tickets de atención al cliente (doc 21): conversación inmutable con notas internas, SLA en
-- horas hábiles y correos recibidos por el webhook de Resend.

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "number" BIGSERIAL NOT NULL,
    "channel" VARCHAR(12) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'open',
    "category" VARCHAR(20) NOT NULL,
    "priority" VARCHAR(8) NOT NULL DEFAULT 'normal',
    "subject" VARCHAR(150) NOT NULL,
    "customer_id" UUID,
    "requester_name" VARCHAR(200) NOT NULL,
    "requester_email" VARCHAR(254) NOT NULL,
    "order_id" UUID,
    "assignee_staff_id" UUID,
    "assignee_name" VARCHAR(200),
    "created_by_staff_id" UUID,
    "previous_ticket_id" UUID,
    "sla_policy" JSONB NOT NULL,
    "first_response_due_at" TIMESTAMPTZ(6) NOT NULL,
    "resolution_due_at" TIMESTAMPTZ(6) NOT NULL,
    "first_responded_at" TIMESTAMPTZ(6),
    "pending_since" TIMESTAMPTZ(6),
    "paused_minutes" INTEGER NOT NULL DEFAULT 0,
    "solved_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "last_customer_message_at" TIMESTAMPTZ(6),
    "last_staff_message_at" TIMESTAMPTZ(6),
    "anonymized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "author_kind" VARCHAR(8) NOT NULL,
    "author_name" VARCHAR(200) NOT NULL,
    "staff_id" UUID,
    "channel" VARCHAR(12) NOT NULL,
    "body" TEXT NOT NULL,
    "event" JSONB,
    "inbound_email_id" UUID,
    "notification_log_id" UUID,
    "email_status" VARCHAR(12),
    "redacted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_inbound_emails" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "provider_email_id" VARCHAR(100) NOT NULL,
    "from_address" VARCHAR(320) NOT NULL,
    "to_addresses" TEXT[],
    "subject" VARCHAR(300),
    "status" VARCHAR(10) NOT NULL,
    "reason" VARCHAR(250),
    "ticket_id" UUID,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_inbound_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_number_key" ON "support_tickets"("number");

-- CreateIndex
CREATE INDEX "support_tickets_status_first_response_due_at_idx" ON "support_tickets"("status", "first_response_due_at");

-- CreateIndex
CREATE INDEX "support_tickets_status_resolution_due_at_idx" ON "support_tickets"("status", "resolution_due_at");

-- CreateIndex
CREATE INDEX "support_tickets_customer_id_created_at_idx" ON "support_tickets"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "support_tickets_requester_email_created_at_idx" ON "support_tickets"("requester_email", "created_at");

-- CreateIndex
CREATE INDEX "support_tickets_order_id_idx" ON "support_tickets"("order_id");

-- CreateIndex
CREATE INDEX "support_tickets_assignee_staff_id_status_idx" ON "support_tickets"("assignee_staff_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "support_messages_inbound_email_id_key" ON "support_messages"("inbound_email_id");

-- CreateIndex
CREATE INDEX "support_messages_ticket_id_created_at_idx" ON "support_messages"("ticket_id", "created_at");

-- CreateIndex
CREATE INDEX "support_inbound_emails_created_at_idx" ON "support_inbound_emails"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "support_inbound_emails_provider_provider_email_id_key" ON "support_inbound_emails"("provider", "provider_email_id");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_previous_ticket_id_fkey" FOREIGN KEY ("previous_ticket_id") REFERENCES "support_tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_inbound_emails" ADD CONSTRAINT "support_inbound_emails_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── Reglas (escritas a mano) ───────────────────────────────────────────────
ALTER TABLE "support_tickets"
  ADD CONSTRAINT "ck_support_tickets_values" CHECK (
    channel IN ('web', 'email', 'whatsapp', 'phone')
    AND status IN ('open', 'pending', 'solved', 'closed')
    AND category IN ('order_status', 'shipping', 'returns', 'payments', 'product', 'invoice', 'account', 'other')
    AND priority IN ('low', 'normal', 'high', 'urgent')
    AND char_length(btrim(subject)) BETWEEN 3 AND 150
    AND btrim(requester_name) <> ''
    AND requester_email LIKE '%_@_%'
    AND paused_minutes >= 0
    AND version >= 0
    AND (previous_ticket_id IS NULL OR previous_ticket_id <> id)
  ),
  -- WhatsApp y teléfono los registra el personal.
  ADD CONSTRAINT "ck_support_tickets_origin" CHECK (
    channel NOT IN ('whatsapp', 'phone') OR created_by_staff_id IS NOT NULL
  ),
  ADD CONSTRAINT "ck_support_tickets_assignee" CHECK (
    (assignee_staff_id IS NULL) = (assignee_name IS NULL)
  ),
  ADD CONSTRAINT "ck_support_tickets_status" CHECK (
    ((status IN ('solved', 'closed')) = (solved_at IS NOT NULL))
    AND ((status = 'closed') = (closed_at IS NOT NULL))
    AND ((status IN ('pending', 'solved')) = (pending_since IS NOT NULL))
    AND (closed_at IS NULL OR closed_at >= solved_at)
  ),
  ADD CONSTRAINT "ck_support_tickets_sla" CHECK (
    first_response_due_at >= created_at
    AND resolution_due_at >= first_response_due_at
    AND (first_responded_at IS NULL OR first_responded_at >= created_at)
    AND jsonb_typeof(sla_policy) = 'object'
  );

ALTER TABLE "support_messages"
  ADD CONSTRAINT "ck_support_messages_values" CHECK (
    kind IN ('message', 'note', 'event')
    AND author_kind IN ('customer', 'staff', 'system')
    AND channel IN ('web', 'email', 'whatsapp', 'phone', 'backoffice', 'system')
    AND btrim(author_name) <> ''
    AND (redacted_at IS NOT NULL OR char_length(btrim(body)) BETWEEN 1 AND 10000)
    AND (email_status IS NULL OR email_status IN ('sent', 'duplicate', 'suppressed', 'failed'))
  ),
  ADD CONSTRAINT "ck_support_messages_author" CHECK (
    ((kind = 'event') = (event IS NOT NULL))
    AND (author_kind <> 'system' OR (kind = 'event' AND channel = 'system' AND staff_id IS NULL))
    AND (kind <> 'note' OR author_kind = 'staff')
    AND (kind <> 'message' OR author_kind IN ('customer', 'staff'))
    AND (author_kind <> 'staff' OR (staff_id IS NOT NULL AND channel = 'backoffice'))
    AND (author_kind <> 'customer' OR (kind = 'message' AND channel IN ('web', 'email', 'whatsapp', 'phone')))
    -- Lo que llega por WhatsApp o teléfono lo registra alguien del personal.
    AND (channel NOT IN ('whatsapp', 'phone') OR staff_id IS NOT NULL)
    AND (inbound_email_id IS NULL OR (channel = 'email' AND author_kind = 'customer'))
    AND (notification_log_id IS NULL OR email_status IS NOT NULL)
    AND (email_status IS NULL OR kind = 'message')
    AND (redacted_at IS NULL OR author_kind = 'customer')
  );

ALTER TABLE "support_inbound_emails"
  ADD CONSTRAINT "ck_support_inbound_emails_values" CHECK (
    provider IN ('resend')
    AND btrim(provider_email_id) <> ''
    AND status IN ('attached', 'created', 'ignored', 'rejected')
    AND ((status IN ('attached', 'created')) = (ticket_id IS NOT NULL))
    AND (status IN ('attached', 'created') OR reason IS NOT NULL)
  );

-- El ticket no se borra; número, canal, origen y fecha son fijos; uno cerrado solo cambia por la
-- anonimización ARCO (datos del solicitante).
CREATE FUNCTION fn_support_tickets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un ticket de soporte no se borra';
  END IF;
  IF NEW.number <> OLD.number OR NEW.channel <> OLD.channel OR NEW.created_at <> OLD.created_at
     OR NEW.created_by_staff_id IS DISTINCT FROM OLD.created_by_staff_id
     OR NEW.previous_ticket_id IS DISTINCT FROM OLD.previous_ticket_id THEN
    RAISE EXCEPTION 'Número, canal, origen y fecha del ticket no cambian';
  END IF;
  IF OLD.status = 'closed' AND (
       NEW.status, NEW.priority, NEW.category, NEW.subject, NEW.order_id, NEW.assignee_staff_id,
       NEW.solved_at, NEW.closed_at, NEW.first_response_due_at, NEW.resolution_due_at,
       NEW.first_responded_at, NEW.paused_minutes
     ) IS DISTINCT FROM (
       OLD.status, OLD.priority, OLD.category, OLD.subject, OLD.order_id, OLD.assignee_staff_id,
       OLD.solved_at, OLD.closed_at, OLD.first_response_due_at, OLD.resolution_due_at,
       OLD.first_responded_at, OLD.paused_minutes
     ) THEN
    RAISE EXCEPTION 'Un ticket cerrado no cambia';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_support_tickets_guard
  BEFORE UPDATE OR DELETE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION fn_support_tickets_guard();

-- La conversación es inmutable: solo se anota el resultado del correo y la anonimización ARCO
-- borra el texto de los mensajes del cliente. Un ticket cerrado no recibe mensajes (sí notas
-- internas y el evento del cierre).
CREATE FUNCTION fn_support_messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un mensaje de soporte no se borra';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- El evento del cierre se inserta después de cerrar; las notas internas siguen permitidas.
    IF NEW.kind = 'message'
       AND (SELECT status FROM support_tickets WHERE id = NEW.ticket_id) = 'closed' THEN
      RAISE EXCEPTION 'El ticket está cerrado';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.ticket_id, NEW.kind, NEW.author_kind, NEW.staff_id, NEW.channel, NEW.event::text,
      NEW.inbound_email_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.ticket_id, OLD.kind, OLD.author_kind, OLD.staff_id, OLD.channel, OLD.event::text,
      OLD.inbound_email_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Un mensaje de soporte no se edita';
  END IF;
  IF (NEW.body <> OLD.body OR NEW.author_name <> OLD.author_name)
     AND NOT (OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'El texto y el autor de un mensaje solo cambian al anonimizarse';
  END IF;
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'La anonimización de un mensaje es definitiva';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_support_messages_guard
  BEFORE INSERT OR UPDATE OR DELETE ON support_messages
  FOR EACH ROW EXECUTE FUNCTION fn_support_messages_guard();
