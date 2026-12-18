-- Retención y purga de datos (doc 17 §3.10): índices por la fecha que usa cada regla, para que
-- los lotes de la purga diaria no recorran las tablas completas.
CREATE INDEX "outbox_events_published_at_idx" ON "outbox_events"("published_at") WHERE published_at IS NOT NULL;
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");
CREATE INDEX "user_login_attempts_attempted_at_idx" ON "user_login_attempts"("attempted_at");
CREATE INDEX "user_refresh_tokens_expires_at_idx" ON "user_refresh_tokens"("expires_at");
