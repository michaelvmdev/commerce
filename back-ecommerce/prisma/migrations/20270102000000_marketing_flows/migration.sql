-- Flujos de marketing, campañas, centro de preferencias y avisos de stock y precio (doc 09).

-- AlterTable
ALTER TABLE "marketing_campaigns" ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "started_at" TIMESTAMPTZ(6),
ADD COLUMN     "template_id" UUID,
ADD COLUMN     "topic" VARCHAR(30) NOT NULL DEFAULT 'offers',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "marketing_flow_steps" ADD COLUMN     "coupon_valid_days" SMALLINT;

-- AlterTable
ALTER TABLE "marketing_flows" ADD COLUMN     "activated_at" TIMESTAMPTZ(6),
ADD COLUMN     "inactivity_days" SMALLINT,
ADD COLUMN     "segment_id" UUID,
ADD COLUMN     "topic" VARCHAR(30) NOT NULL DEFAULT 'offers',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "price_drop_subscriptions" ADD COLUMN     "price_at_subscription_cents" BIGINT NOT NULL;

-- CreateTable
CREATE TABLE "marketing_campaign_recipients" (
    "campaign_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "skip_reason" VARCHAR(40),
    "notification_log_id" UUID,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "marketing_campaign_recipients_pkey" PRIMARY KEY ("campaign_id","customer_id")
);

-- CreateTable
CREATE TABLE "marketing_settings" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "weekly_cap" SMALLINT NOT NULL DEFAULT 3,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_staff_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_recipients_pending_idx" ON "marketing_campaign_recipients"("campaign_id") WHERE ((status)::text = 'pending'::text);

-- CreateIndex
CREATE INDEX "flow_enrollments_customer_active_idx" ON "marketing_flow_enrollments"("customer_id") WHERE (status = 'active');

-- CreateIndex
CREATE UNIQUE INDEX "flow_enrollments_context_key" ON "marketing_flow_enrollments"("flow_id", "context_type", "context_id") WHERE (context_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "marketing_flows" ADD CONSTRAINT "marketing_flows_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_flow_steps" ADD CONSTRAINT "marketing_flow_steps_coupon_promotion_id_fkey" FOREIGN KEY ("coupon_promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_campaigns" ADD CONSTRAINT "marketing_campaigns_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "notification_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_campaign_recipients" ADD CONSTRAINT "marketing_campaign_recipients_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "marketing_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Reglas de integridad (doc 09 §4–§5) ─────────────────────────────────────

INSERT INTO "marketing_settings" ("id", "weekly_cap") VALUES (1, 3) ON CONFLICT ("id") DO NOTHING;

ALTER TABLE "marketing_settings"
  ADD CONSTRAINT "ck_marketing_settings_values" CHECK (id = 1 AND weekly_cap BETWEEN 0 AND 20 AND version >= 0);

ALTER TABLE "marketing_flows"
  ADD CONSTRAINT "ck_marketing_flows_code" CHECK (code ~ '^[a-z0-9_]{3,60}$'),
  ADD CONSTRAINT "ck_marketing_flows_trigger" CHECK (trigger IN ('welcome', 'cart_abandoned', 'win_back', 'post_purchase')),
  ADD CONSTRAINT "ck_marketing_flows_topic" CHECK (topic IN ('offers', 'news', 'recommendations')),
  ADD CONSTRAINT "ck_marketing_flows_inactivity" CHECK (
    (trigger = 'win_back') = (inactivity_days IS NOT NULL)
    AND (inactivity_days IS NULL OR inactivity_days BETWEEN 30 AND 730)),
  ADD CONSTRAINT "ck_marketing_flows_values" CHECK (priority BETWEEN 0 AND 100 AND version >= 0),
  ADD CONSTRAINT "ck_marketing_flows_active" CHECK (NOT is_active OR activated_at IS NOT NULL);

ALTER TABLE "marketing_flow_steps"
  ADD CONSTRAINT "ck_marketing_flow_steps_values" CHECK (
    position BETWEEN 1 AND 5 AND delay_minutes BETWEEN 0 AND 525600),
  ADD CONSTRAINT "ck_marketing_flow_steps_coupon" CHECK (
    (coupon_promotion_id IS NULL) = (coupon_valid_days IS NULL)
    AND (coupon_valid_days IS NULL OR coupon_valid_days BETWEEN 1 AND 90));

ALTER TABLE "marketing_flow_enrollments"
  ADD CONSTRAINT "ck_marketing_flow_enrollments_state" CHECK (
    (status = 'active') = (next_run_at IS NOT NULL)
    AND (status = 'active') = (completed_at IS NULL)
    AND (status = 'exited') = (exit_reason IS NOT NULL)),
  ADD CONSTRAINT "ck_marketing_flow_enrollments_email" CHECK (email = lower(email));

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "ck_marketing_campaigns_code" CHECK (code ~ '^[a-z0-9_]{3,60}$'),
  ADD CONSTRAINT "ck_marketing_campaigns_topic" CHECK (topic IN ('offers', 'news', 'recommendations')),
  ADD CONSTRAINT "ck_marketing_campaigns_channel" CHECK (channel = 'email'),
  ADD CONSTRAINT "ck_marketing_campaigns_state" CHECK (
    (status <> 'scheduled' OR scheduled_at IS NOT NULL)
    AND (status IN ('sending', 'sent')) <= (started_at IS NOT NULL)
    AND (status = 'sent') = (sent_at IS NOT NULL)
    AND (status = 'cancelled') = (cancelled_at IS NOT NULL)
    AND (status = 'draft' OR template_version_id IS NOT NULL)
    AND recipients_count >= 0 AND version >= 0);

ALTER TABLE "marketing_campaign_recipients"
  ADD CONSTRAINT "ck_campaign_recipients_state" CHECK (
    status IN ('pending', 'sent', 'skipped')
    AND (status = 'skipped') = (skip_reason IS NOT NULL)
    AND (status = 'pending') = (processed_at IS NULL)),
  ADD CONSTRAINT "ck_campaign_recipients_email" CHECK (email = lower(email));

ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "ck_notification_preferences_topic" CHECK (topic IN ('offers', 'news', 'recommendations', 'surveys'));

ALTER TABLE "back_in_stock_subscriptions"
  ADD CONSTRAINT "ck_back_in_stock_email" CHECK (email = lower(email));

ALTER TABLE "price_drop_subscriptions"
  ADD CONSTRAINT "ck_price_drop_values" CHECK (
    email = lower(email) AND price_at_subscription_cents > 0
    AND (threshold_cents IS NULL OR (threshold_cents > 0 AND threshold_cents < price_at_subscription_cents)));
