-- Retención y purga de datos (doc 17 §3.10): índices por la fecha que usa cada regla, para que
-- los lotes de la purga diaria no recorran las tablas completas.
CREATE INDEX "outbox_events_published_at_idx" ON "outbox_events"("published_at") WHERE published_at IS NOT NULL;
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");
CREATE INDEX "payment_webhook_events_received_at_idx" ON "payment_webhook_events"("received_at");
CREATE INDEX "customer_login_attempts_attempted_at_idx" ON "customer_login_attempts"("attempted_at");
CREATE INDEX "customer_refresh_tokens_expires_at_idx" ON "customer_refresh_tokens"("expires_at");
CREATE INDEX "email_verifications_expires_at_idx" ON "email_verifications"("expires_at");
CREATE INDEX "password_resets_expires_at_idx" ON "password_resets"("expires_at");
CREATE INDEX "payment_attempts_created_at_idx" ON "payment_attempts"("created_at");
CREATE INDEX "orders_placed_at_idx" ON "orders"("placed_at");
CREATE INDEX "notification_log_queued_at_idx" ON "notification_log"("queued_at");
