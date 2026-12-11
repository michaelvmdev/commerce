-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "cart_status" AS ENUM ('active', 'converted', 'abandoned', 'merged', 'expired');

-- CreateEnum
CREATE TYPE "cart_line_source" AS ENUM ('manual', 'promotion_gift', 'reorder', 'shared_link');

-- CreateEnum
CREATE TYPE "cart_coupon_status" AS ENUM ('pending', 'applied', 'not_applied', 'invalid');

-- CreateEnum
CREATE TYPE "product_kind" AS ENUM ('simple', 'variant', 'bundle', 'digital', 'service', 'gift_card', 'gift_only');

-- CreateEnum
CREATE TYPE "erp_item_status" AS ENUM ('active', 'inactive', 'archived');

-- CreateEnum
CREATE TYPE "tax_category" AS ENUM ('gravado', 'exonerado', 'inafecto');

-- CreateEnum
CREATE TYPE "collection_type" AS ENUM ('manual', 'automatic');

-- CreateEnum
CREATE TYPE "attribute_data_type" AS ENUM ('text', 'number', 'boolean', 'select', 'multiselect');

-- CreateEnum
CREATE TYPE "media_type" AS ENUM ('image', 'video');

-- CreateEnum
CREATE TYPE "availability_status" AS ENUM ('in_stock', 'low_stock', 'out_of_stock', 'preorder', 'backorder');

-- CreateEnum
CREATE TYPE "publication_status" AS ENUM ('draft', 'published', 'hidden', 'archived');

-- CreateEnum
CREATE TYPE "legal_document_type" AS ENUM ('terms', 'privacy', 'returns_policy', 'shipping_policy', 'cookies', 'promotion_terms', 'complaints_book_info', 'other');

-- CreateEnum
CREATE TYPE "customer_status" AS ENUM ('active', 'blocked', 'anonymized');

-- CreateEnum
CREATE TYPE "customer_type" AS ENUM ('person', 'company');

-- CreateEnum
CREATE TYPE "identity_document_type" AS ENUM ('dni', 'ce', 'ruc', 'passport', 'other');

-- CreateEnum
CREATE TYPE "consent_purpose" AS ENUM ('terms', 'privacy', 'marketing_email', 'marketing_whatsapp', 'marketing_sms', 'profiling', 'analytics_cookies', 'third_party_sharing');

-- CreateEnum
CREATE TYPE "consent_action" AS ENUM ('granted', 'revoked');

-- CreateEnum
CREATE TYPE "data_subject_request_type" AS ENUM ('access', 'rectification', 'cancellation', 'opposition');

-- CreateEnum
CREATE TYPE "data_subject_request_status" AS ENUM ('received', 'in_progress', 'completed', 'rejected');

-- CreateEnum
CREATE TYPE "segment_type" AS ENUM ('static', 'dynamic');

-- CreateEnum
CREATE TYPE "idempotency_status" AS ENUM ('in_progress', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "actor_type" AS ENUM ('customer', 'staff', 'system');

-- CreateEnum
CREATE TYPE "file_classification" AS ENUM ('public', 'private', 'fiscal');

-- CreateEnum
CREATE TYPE "value_account_type" AS ENUM ('loyalty_points', 'gift_card', 'store_credit');

-- CreateEnum
CREATE TYPE "value_account_status" AS ENUM ('active', 'frozen', 'closed', 'expired');

-- CreateEnum
CREATE TYPE "value_transaction_type" AS ENUM ('issue', 'earn', 'bonus', 'redeem', 'refund', 'revert', 'expire', 'adjust');

-- CreateEnum
CREATE TYPE "value_transaction_state" AS ENUM ('pending', 'available');

-- CreateEnum
CREATE TYPE "gift_card_status" AS ENUM ('pending_activation', 'active', 'depleted', 'expired', 'cancelled');

-- CreateEnum
CREATE TYPE "referral_status" AS ENUM ('pending', 'qualified', 'rewarded', 'rejected');

-- CreateEnum
CREATE TYPE "notification_channel" AS ENUM ('email', 'whatsapp', 'sms', 'push', 'in_app');

-- CreateEnum
CREATE TYPE "notification_category" AS ENUM ('transactional', 'marketing');

-- CreateEnum
CREATE TYPE "notification_status" AS ENUM ('queued', 'suppressed', 'sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed');

-- CreateEnum
CREATE TYPE "flow_enrollment_status" AS ENUM ('active', 'completed', 'exited');

-- CreateEnum
CREATE TYPE "campaign_status" AS ENUM ('draft', 'scheduled', 'sending', 'sent', 'cancelled');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('pending_payment', 'confirmed', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "order_payment_status" AS ENUM ('pending', 'paid', 'partially_refunded', 'refunded', 'failed', 'disputed');

-- CreateEnum
CREATE TYPE "fulfillment_status" AS ENUM ('unfulfilled', 'processing', 'on_hold', 'partially_shipped', 'shipped', 'delivered', 'delivery_failed', 'returned_to_sender');

-- CreateEnum
CREATE TYPE "invoice_kind" AS ENUM ('boleta', 'factura');

-- CreateEnum
CREATE TYPE "adjustment_source" AS ENUM ('line_promotion', 'order_allocation', 'manual');

-- CreateEnum
CREATE TYPE "adjustment_scope" AS ENUM ('order', 'shipping');

-- CreateEnum
CREATE TYPE "address_kind" AS ENUM ('shipping', 'billing');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('card', 'yape', 'plin', 'wallet', 'bank_transfer', 'cash_voucher', 'cash_on_delivery', 'gift_card', 'store_credit', 'loyalty_points', 'other');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('pending', 'requires_action', 'paid', 'partially_refunded', 'refunded', 'failed', 'expired', 'cancelled', 'disputed');

-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('pending', 'processing', 'succeeded', 'failed');

-- CreateEnum
CREATE TYPE "dispute_status" AS ENUM ('open', 'evidence_submitted', 'won', 'lost');

-- CreateEnum
CREATE TYPE "return_status" AS ENUM ('requested', 'approved', 'rejected', 'awaiting_shipment', 'in_transit', 'received', 'inspected', 'resolved', 'closed', 'cancelled', 'rejected_after_inspection');

-- CreateEnum
CREATE TYPE "return_resolution" AS ENUM ('refund', 'store_credit', 'exchange', 'repair', 'reject');

-- CreateEnum
CREATE TYPE "complaint_kind" AS ENUM ('claim', 'grievance');

-- CreateEnum
CREATE TYPE "complaint_status" AS ENUM ('filed', 'in_review', 'answered', 'closed');

-- CreateEnum
CREATE TYPE "promotion_class" AS ENUM ('product', 'order', 'shipping');

-- CreateEnum
CREATE TYPE "promotion_trigger" AS ENUM ('automatic', 'coupon');

-- CreateEnum
CREATE TYPE "promotion_status" AS ENUM ('draft', 'pending_approval', 'scheduled', 'active', 'paused', 'expired', 'archived');

-- CreateEnum
CREATE TYPE "condition_logic" AS ENUM ('all', 'any');

-- CreateEnum
CREATE TYPE "target_role" AS ENUM ('apply', 'buy', 'get');

-- CreateEnum
CREATE TYPE "target_kind" AS ENUM ('product', 'variant', 'category', 'collection', 'brand', 'tag');

-- CreateEnum
CREATE TYPE "eligibility_kind" AS ENUM ('all_customers', 'authenticated', 'first_order', 'segment', 'customer', 'channel', 'payment_method', 'payment_bin', 'ubigeo_prefix');

-- CreateEnum
CREATE TYPE "coupon_kind" AS ENUM ('generic', 'unique', 'customer_bound', 'referral');

-- CreateEnum
CREATE TYPE "redemption_status" AS ENUM ('reserved', 'confirmed', 'released');

-- CreateEnum
CREATE TYPE "moderation_status" AS ENUM ('pending', 'approved', 'rejected', 'flagged');

-- CreateEnum
CREATE TYPE "survey_type" AS ENUM ('nps', 'csat', 'ces', 'custom');

-- CreateEnum
CREATE TYPE "shipping_method_kind" AS ENUM ('home_delivery', 'express', 'same_day', 'agency_pickup', 'store_pickup', 'scheduled');

-- CreateEnum
CREATE TYPE "shipping_rate_type" AS ENUM ('flat', 'weight_based', 'order_value');

-- CreateEnum
CREATE TYPE "pickup_point_kind" AS ENUM ('store', 'agency', 'locker');

-- CreateTable
CREATE TABLE "carts" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64),
    "customer_id" UUID,
    "status" "cart_status" NOT NULL DEFAULT 'active',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "channel" VARCHAR(20) NOT NULL DEFAULT 'web',
    "email" VARCHAR(254),
    "utm" JSONB,
    "last_activity_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "abandoned_at" TIMESTAMPTZ(6),
    "converted_order_id" UUID,
    "merged_into_cart_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_lines" (
    "id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_snapshot_cents" BIGINT NOT NULL,
    "is_gift" BOOLEAN NOT NULL DEFAULT false,
    "promotion_id" UUID,
    "source" "cart_line_source" NOT NULL DEFAULT 'manual',
    "customization" JSONB,
    "saved_for_later" BOOLEAN NOT NULL DEFAULT false,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_coupons" (
    "id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "status" "cart_coupon_status" NOT NULL DEFAULT 'pending',
    "message" VARCHAR(250),
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wishlists" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL DEFAULT 'Mi lista',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "share_token" VARCHAR(40),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wishlists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wishlist_items" (
    "wishlist_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "price_at_add_cents" BIGINT,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wishlist_items_pkey" PRIMARY KEY ("wishlist_id","variant_id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(140) NOT NULL,
    "description" TEXT,
    "logo_url" TEXT,
    "status" "publication_status" NOT NULL DEFAULT 'published',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "parent_id" UUID,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(140) NOT NULL,
    "path" VARCHAR(600) NOT NULL,
    "depth" SMALLINT NOT NULL DEFAULT 0,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "image_url" TEXT,
    "seo_title" VARCHAR(200),
    "seo_description" VARCHAR(320),
    "status" "publication_status" NOT NULL DEFAULT 'published',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "subtitle" VARCHAR(200),
    "description" TEXT,
    "kind" "product_kind" NOT NULL DEFAULT 'simple',
    "brand_id" UUID,
    "primary_category_id" UUID,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "seo_title" VARCHAR(200),
    "seo_description" VARCHAR(320),
    "publication_status" "publication_status" NOT NULL DEFAULT 'draft',
    "published_at" TIMESTAMPTZ(6),
    "erp_status" "erp_item_status" NOT NULL DEFAULT 'active',
    "is_sellable" BOOLEAN NOT NULL DEFAULT true,
    "warranty_months" SMALLINT,
    "warranty_terms" TEXT,
    "rating_count" INTEGER NOT NULL DEFAULT 0,
    "rating_average" DECIMAL(3,2),
    "rating_bayesian" DECIMAL(4,3),
    "rating_histogram" JSONB NOT NULL DEFAULT '{}',
    "fit_summary" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_options" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "position" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "product_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_option_values" (
    "id" UUID NOT NULL,
    "option_id" UUID NOT NULL,
    "value" VARCHAR(80) NOT NULL,
    "position" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "product_option_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variants" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "sku" VARCHAR(60) NOT NULL,
    "barcode" VARCHAR(32),
    "title" VARCHAR(200),
    "position" SMALLINT NOT NULL DEFAULT 0,
    "weight_grams" INTEGER,
    "is_sellable" BOOLEAN NOT NULL DEFAULT true,
    "min_per_order" INTEGER NOT NULL DEFAULT 1,
    "max_per_order" INTEGER,
    "quantity_step" INTEGER NOT NULL DEFAULT 1,
    "erp_status" "erp_item_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variant_option_values" (
    "variant_id" UUID NOT NULL,
    "option_value_id" UUID NOT NULL,

    CONSTRAINT "variant_option_values_pkey" PRIMARY KEY ("variant_id","option_value_id")
);

-- CreateTable
CREATE TABLE "product_categories" (
    "product_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_categories_pkey" PRIMARY KEY ("product_id","category_id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(140) NOT NULL,
    "description" TEXT,
    "type" "collection_type" NOT NULL DEFAULT 'manual',
    "rules" JSONB,
    "image_url" TEXT,
    "sort_mode" VARCHAR(30) NOT NULL DEFAULT 'manual',
    "status" "publication_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_products" (
    "collection_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "collection_products_pkey" PRIMARY KEY ("collection_id","product_id")
);

-- CreateTable
CREATE TABLE "attribute_definitions" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "data_type" "attribute_data_type" NOT NULL,
    "unit" VARCHAR(20),
    "options" JSONB,
    "is_filterable" BOOLEAN NOT NULL DEFAULT false,
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "attribute_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_media" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "variant_id" UUID,
    "option_value_id" UUID,
    "file_id" UUID,
    "url" TEXT NOT NULL,
    "alt_text" VARCHAR(200) NOT NULL,
    "media_type" "media_type" NOT NULL DEFAULT 'image',
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slug_redirects" (
    "id" UUID NOT NULL,
    "entity_type" VARCHAR(30) NOT NULL,
    "from_slug" VARCHAR(220) NOT NULL,
    "to_entity_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slug_redirects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variant_prices" (
    "variant_id" UUID NOT NULL,
    "price_list_code" VARCHAR(40) NOT NULL DEFAULT 'default',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "price_cents" BIGINT NOT NULL,
    "compare_at_price_cents" BIGINT,
    "minimum_price_cents" BIGINT,
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "source_version" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "variant_prices_pkey" PRIMARY KEY ("variant_id","price_list_code")
);

-- CreateTable
CREATE TABLE "variant_availability" (
    "variant_id" UUID NOT NULL,
    "available_quantity" INTEGER NOT NULL DEFAULT 0,
    "status" "availability_status" NOT NULL DEFAULT 'out_of_stock',
    "allow_backorder" BOOLEAN NOT NULL DEFAULT false,
    "expected_at" DATE,
    "source_version" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "variant_availability_pkey" PRIMARY KEY ("variant_id")
);

-- CreateTable
CREATE TABLE "pages" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "blocks" JSONB NOT NULL DEFAULT '[]',
    "seo_title" VARCHAR(200),
    "seo_description" VARCHAR(320),
    "status" "publication_status" NOT NULL DEFAULT 'draft',
    "publish_at" TIMESTAMPTZ(6),
    "unpublish_at" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "banners" (
    "id" UUID NOT NULL,
    "placement" VARCHAR(60) NOT NULL,
    "title" VARCHAR(160),
    "image_url" TEXT NOT NULL,
    "alt_text" VARCHAR(200) NOT NULL,
    "link_url" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "segment_id" UUID,
    "starts_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "status" "publication_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "banners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menus" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "menus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_items" (
    "id" UUID NOT NULL,
    "menu_id" UUID NOT NULL,
    "parent_id" UUID,
    "label" VARCHAR(120) NOT NULL,
    "url" TEXT,
    "category_id" UUID,
    "page_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_documents" (
    "id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "type" "legal_document_type" NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_document_versions" (
    "id" UUID NOT NULL,
    "legal_document_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "summary_of_changes" TEXT,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "published_by_staff_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_settings" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_staff_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "email_normalized" VARCHAR(254) NOT NULL,
    "email_verified_at" TIMESTAMPTZ(6),
    "phone" VARCHAR(20),
    "first_name" VARCHAR(100) NOT NULL,
    "last_name" VARCHAR(100) NOT NULL,
    "document_type" "identity_document_type",
    "document_number" VARCHAR(20),
    "birth_date" DATE,
    "customer_type" "customer_type" NOT NULL DEFAULT 'person',
    "status" "customer_status" NOT NULL DEFAULT 'active',
    "source" VARCHAR(40) NOT NULL DEFAULT 'registration',
    "locale" VARCHAR(10) NOT NULL DEFAULT 'es-PE',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_activity_at" TIMESTAMPTZ(6),
    "anonymized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "label" VARCHAR(60),
    "recipient_name" VARCHAR(160) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "ubigeo_code" CHAR(6) NOT NULL,
    "address_line1" VARCHAR(200) NOT NULL,
    "address_line2" VARCHAR(200),
    "reference" VARCHAR(250),
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "is_default_shipping" BOOLEAN NOT NULL DEFAULT false,
    "is_default_billing" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_companies" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "ruc" CHAR(11) NOT NULL,
    "legal_name" VARCHAR(200) NOT NULL,
    "fiscal_address" VARCHAR(250) NOT NULL,
    "ubigeo_code" CHAR(6),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254),
    "purpose" "consent_purpose" NOT NULL,
    "action" "consent_action" NOT NULL,
    "legal_document_version_id" UUID,
    "channel" VARCHAR(40) NOT NULL,
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_subject_requests" (
    "id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "type" "data_subject_request_type" NOT NULL,
    "status" "data_subject_request_status" NOT NULL DEFAULT 'received',
    "details" TEXT,
    "due_at" DATE NOT NULL,
    "response" TEXT,
    "handled_by_staff_id" UUID,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_subject_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_metrics" (
    "customer_id" UUID NOT NULL,
    "orders_count" INTEGER NOT NULL DEFAULT 0,
    "total_spent_cents" BIGINT NOT NULL DEFAULT 0,
    "average_order_value_cents" BIGINT NOT NULL DEFAULT 0,
    "first_order_at" TIMESTAMPTZ(6),
    "last_order_at" TIMESTAMPTZ(6),
    "returns_count" INTEGER NOT NULL DEFAULT 0,
    "lifetime_margin_cents" BIGINT,
    "rfm_recency" SMALLINT,
    "rfm_frequency" SMALLINT,
    "rfm_monetary" SMALLINT,
    "rfm_segment" VARCHAR(40),
    "nps_last_score" SMALLINT,
    "computed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_metrics_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "segments" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "type" "segment_type" NOT NULL,
    "rules" JSONB,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "members_count" INTEGER NOT NULL DEFAULT 0,
    "last_computed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segment_memberships" (
    "segment_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segment_memberships_pkey" PRIMARY KEY ("segment_id","customer_id")
);

-- CreateTable
CREATE TABLE "customer_notes" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "author_staff_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credentials" (
    "customer_id" UUID NOT NULL,
    "password_hash" TEXT NOT NULL,
    "password_updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credentials_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "customer_refresh_tokens" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "family_id" UUID NOT NULL,
    "parent_id" UUID,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" VARCHAR(60),
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_verifications" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "requested_ip" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_login_attempts" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "customer_id" UUID,
    "succeeded" BOOLEAN NOT NULL,
    "reason" VARCHAR(60),
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "attempted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_login_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(80) NOT NULL,
    "aggregate_id" VARCHAR(80) NOT NULL,
    "event_type" VARCHAR(120) NOT NULL,
    "event_version" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "correlation_id" VARCHAR(80),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "event_id" UUID NOT NULL,
    "consumer" VARCHAR(120) NOT NULL,
    "event_type" VARCHAR(120) NOT NULL,
    "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id","consumer")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "scope" VARCHAR(80) NOT NULL,
    "key" VARCHAR(120) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status" "idempotency_status" NOT NULL DEFAULT 'in_progress',
    "response_status" INTEGER,
    "response_body" JSONB,
    "locked_until" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("scope","key")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "actor_type" "actor_type" NOT NULL,
    "actor_id" VARCHAR(80),
    "action" VARCHAR(120) NOT NULL,
    "entity_type" VARCHAR(80) NOT NULL,
    "entity_id" VARCHAR(80) NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "files" (
    "id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "url" TEXT,
    "original_name" TEXT NOT NULL,
    "content_type" VARCHAR(120) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "classification" "file_classification" NOT NULL DEFAULT 'private',
    "owner_type" VARCHAR(80),
    "owner_id" VARCHAR(80),
    "uploaded_by_type" "actor_type" NOT NULL,
    "uploaded_by_id" VARCHAR(80),
    "retention_until" DATE,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ubigeos" (
    "code" CHAR(6) NOT NULL,
    "department_code" CHAR(2) NOT NULL,
    "province_code" CHAR(4) NOT NULL,
    "department" VARCHAR(80) NOT NULL,
    "province" VARCHAR(80) NOT NULL,
    "district" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ubigeos_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "holidays" (
    "date" DATE NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_national" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("date")
);

-- CreateTable
CREATE TABLE "synced_parameters" (
    "key" VARCHAR(80) NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "value" JSONB NOT NULL,
    "source_version" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "synced_parameters_pkey" PRIMARY KEY ("key","valid_from")
);

-- CreateTable
CREATE TABLE "value_accounts" (
    "id" UUID NOT NULL,
    "type" "value_account_type" NOT NULL,
    "customer_id" UUID,
    "gift_card_id" UUID,
    "unit" VARCHAR(3) NOT NULL,
    "balance" BIGINT NOT NULL DEFAULT 0,
    "status" "value_account_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "value_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "value_transactions" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "type" "value_transaction_type" NOT NULL,
    "amount" BIGINT NOT NULL,
    "balance_after" BIGINT NOT NULL,
    "state" "value_transaction_state" NOT NULL DEFAULT 'available',
    "available_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "source_transaction_id" UUID,
    "order_id" UUID,
    "return_request_id" UUID,
    "reason" VARCHAR(250),
    "created_by_type" "actor_type" NOT NULL,
    "created_by_id" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "value_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_programs" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "points_per_sol" DECIMAL(10,4) NOT NULL,
    "cents_per_hundred_points" INTEGER NOT NULL,
    "min_redeem_points" INTEGER NOT NULL DEFAULT 0,
    "max_redeem_percent" SMALLINT NOT NULL DEFAULT 100,
    "expiration_months" SMALLINT,
    "pending_days" SMALLINT NOT NULL DEFAULT 30,
    "action_rewards" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_programs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_tiers" (
    "id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "min_annual_spend_cents" BIGINT NOT NULL,
    "multiplier" DECIMAL(5,2) NOT NULL DEFAULT 1,
    "benefits" JSONB NOT NULL DEFAULT '{}',
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "loyalty_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_loyalty" (
    "customer_id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "tier_id" UUID,
    "annual_spend_cents" BIGINT NOT NULL DEFAULT 0,
    "tier_assigned_at" TIMESTAMPTZ(6),
    "enrolled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_loyalty_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "gift_cards" (
    "id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "last4" CHAR(4) NOT NULL,
    "initial_amount_cents" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "status" "gift_card_status" NOT NULL DEFAULT 'pending_activation',
    "issued_reason" VARCHAR(20) NOT NULL,
    "purchaser_customer_id" UUID,
    "order_line_id" UUID,
    "recipient_email" VARCHAR(254),
    "recipient_name" VARCHAR(160),
    "message" VARCHAR(500),
    "deliver_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gift_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_codes" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "referral_code_id" UUID NOT NULL,
    "referrer_customer_id" UUID NOT NULL,
    "referred_customer_id" UUID NOT NULL,
    "first_order_id" UUID,
    "status" "referral_status" NOT NULL DEFAULT 'pending',
    "reward_transaction_id" UUID,
    "rejected_reason" VARCHAR(250),
    "qualified_at" TIMESTAMPTZ(6),
    "rewarded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "category" "notification_category" NOT NULL,
    "description" TEXT,
    "active_version_number" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_template_versions" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "locale" VARCHAR(10) NOT NULL DEFAULT 'es-PE',
    "subject" VARCHAR(250),
    "body_html" TEXT,
    "body_text" TEXT,
    "variables" JSONB,
    "created_by_staff_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_log" (
    "id" UUID NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "template_id" UUID,
    "template_version_id" UUID,
    "channel" "notification_channel" NOT NULL,
    "category" "notification_category" NOT NULL,
    "recipient" VARCHAR(254) NOT NULL,
    "customer_id" UUID,
    "source_event_type" VARCHAR(120),
    "source_event_id" UUID,
    "campaign_id" UUID,
    "flow_enrollment_id" UUID,
    "status" "notification_status" NOT NULL DEFAULT 'queued',
    "suppressed_reason" VARCHAR(60),
    "provider" VARCHAR(30),
    "provider_message_id" VARCHAR(120),
    "variables" JSONB,
    "error" TEXT,
    "queued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "opened_at" TIMESTAMPTZ(6),
    "clicked_at" TIMESTAMPTZ(6),
    "bounced_at" TIMESTAMPTZ(6),

    CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "customer_id" UUID NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "topic" VARCHAR(40) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("customer_id","channel","topic")
);

-- CreateTable
CREATE TABLE "suppression_list" (
    "id" UUID NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "address" VARCHAR(254) NOT NULL,
    "reason" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppression_list_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_flows" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "trigger" VARCHAR(80) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "exit_conditions" JSONB,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_flows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_flow_steps" (
    "id" UUID NOT NULL,
    "flow_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "delay_minutes" INTEGER NOT NULL,
    "conditions" JSONB,
    "template_id" UUID NOT NULL,
    "coupon_promotion_id" UUID,

    CONSTRAINT "marketing_flow_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_flow_enrollments" (
    "id" UUID NOT NULL,
    "flow_id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "context_type" VARCHAR(40),
    "context_id" UUID,
    "current_step" SMALLINT NOT NULL DEFAULT 0,
    "next_run_at" TIMESTAMPTZ(6),
    "status" "flow_enrollment_status" NOT NULL DEFAULT 'active',
    "exit_reason" VARCHAR(60),
    "enrolled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "marketing_flow_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_campaigns" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "template_version_id" UUID,
    "segment_id" UUID,
    "status" "campaign_status" NOT NULL DEFAULT 'draft',
    "scheduled_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "recipients_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_staff_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketing_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "back_in_stock_subscriptions" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMPTZ(6),

    CONSTRAINT "back_in_stock_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_drop_subscriptions" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "threshold_cents" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMPTZ(6),

    CONSTRAINT "price_drop_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbox_notifications" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "body" TEXT NOT NULL,
    "link_url" TEXT,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbox_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "number" BIGSERIAL NOT NULL,
    "customer_id" UUID,
    "cart_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "phone" VARCHAR(20),
    "customer_name" VARCHAR(200) NOT NULL,
    "status" "order_status" NOT NULL DEFAULT 'pending_payment',
    "payment_status" "order_payment_status" NOT NULL DEFAULT 'pending',
    "fulfillment_status" "fulfillment_status" NOT NULL DEFAULT 'unfulfilled',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "channel" VARCHAR(20) NOT NULL DEFAULT 'web',
    "items_subtotal_cents" BIGINT NOT NULL,
    "items_discount_cents" BIGINT NOT NULL DEFAULT 0,
    "order_discount_cents" BIGINT NOT NULL DEFAULT 0,
    "shipping_cents" BIGINT NOT NULL DEFAULT 0,
    "shipping_discount_cents" BIGINT NOT NULL DEFAULT 0,
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "refunded_cents" BIGINT NOT NULL DEFAULT 0,
    "invoice_kind" "invoice_kind" NOT NULL DEFAULT 'boleta',
    "terms_version_id" UUID,
    "privacy_version_id" UUID,
    "placed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "paid_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" VARCHAR(250),
    "cancelled_by" "actor_type",
    "completed_at" TIMESTAMPTZ(6),
    "customer_note" VARCHAR(500),
    "utm_source" VARCHAR(120),
    "utm_medium" VARCHAR(120),
    "utm_campaign" VARCHAR(120),
    "referrer" TEXT,
    "landing_page" TEXT,
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_lines" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL DEFAULT 0,
    "variant_id" UUID,
    "product_id" UUID,
    "sku" VARCHAR(60) NOT NULL,
    "product_title" VARCHAR(200) NOT NULL,
    "variant_title" VARCHAR(200),
    "options" JSONB NOT NULL DEFAULT '{}',
    "image_url" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_price_cents" BIGINT NOT NULL,
    "line_subtotal_cents" BIGINT NOT NULL,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "is_gift" BOOLEAN NOT NULL DEFAULT false,
    "reference_unit_price_cents" BIGINT,
    "promotion_id" UUID,
    "cancelled_quantity" INTEGER NOT NULL DEFAULT 0,
    "returned_quantity" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_line_adjustments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "source" "adjustment_source" NOT NULL,
    "promotion_id" UUID,
    "coupon_code_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "units_affected" INTEGER,
    "description" VARCHAR(250) NOT NULL,

    CONSTRAINT "order_line_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_adjustments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "scope" "adjustment_scope" NOT NULL,
    "promotion_id" UUID,
    "coupon_code_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "description" VARCHAR(250) NOT NULL,

    CONSTRAINT "order_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_addresses" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "kind" "address_kind" NOT NULL,
    "recipient_name" VARCHAR(160) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "ubigeo_code" CHAR(6) NOT NULL,
    "department" VARCHAR(80) NOT NULL,
    "province" VARCHAR(80) NOT NULL,
    "district" VARCHAR(120) NOT NULL,
    "address_line1" VARCHAR(200) NOT NULL,
    "address_line2" VARCHAR(200),
    "reference" VARCHAR(250),
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),

    CONSTRAINT "order_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_invoice_data" (
    "order_id" UUID NOT NULL,
    "kind" "invoice_kind" NOT NULL,
    "document_type" "identity_document_type" NOT NULL,
    "document_number" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "fiscal_address" VARCHAR(250),
    "email" VARCHAR(254),

    CONSTRAINT "order_invoice_data_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_shipping_lines" (
    "order_id" UUID NOT NULL,
    "method_id" UUID,
    "method_code" VARCHAR(40) NOT NULL,
    "method_name" VARCHAR(120) NOT NULL,
    "zone_code" VARCHAR(40),
    "pickup_point_id" UUID,
    "carrier_code" VARCHAR(40),
    "price_cents" BIGINT NOT NULL,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "estimated_from" DATE,
    "estimated_to" DATE,

    CONSTRAINT "order_shipping_lines_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "type" VARCHAR(80) NOT NULL,
    "from_status" VARCHAR(40),
    "to_status" VARCHAR(40),
    "actor_type" "actor_type" NOT NULL,
    "actor_id" VARCHAR(80),
    "note" TEXT,
    "visible_to_customer" BOOLEAN NOT NULL DEFAULT false,
    "data" JSONB,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_shipments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "carrier_name" VARCHAR(120),
    "tracking_number" VARCHAR(80),
    "tracking_url" TEXT,
    "items" JSONB NOT NULL DEFAULT '[]',
    "dispatched_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "source_version" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_documents" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "doc_type" VARCHAR(20) NOT NULL,
    "series" VARCHAR(4) NOT NULL,
    "number" INTEGER NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "pdf_url" TEXT,
    "xml_url" TEXT,
    "sunat_status" VARCHAR(20) NOT NULL,
    "emailed_at" TIMESTAMPTZ(6),

    CONSTRAINT "order_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "method" "payment_method" NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "status" "payment_status" NOT NULL DEFAULT 'pending',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "amount_cents" BIGINT NOT NULL,
    "refunded_cents" BIGINT NOT NULL DEFAULT 0,
    "provider_charge_id" VARCHAR(80),
    "provider_order_id" VARCHAR(80),
    "card_brand" VARCHAR(20),
    "card_last4" CHAR(4),
    "card_bin" VARCHAR(8),
    "installments" SMALLINT,
    "provider_fee_cents" BIGINT,
    "value_account_id" UUID,
    "failure_code" VARCHAR(60),
    "failure_message" TEXT,
    "metadata" JSONB,
    "authorized_at" TIMESTAMPTZ(6),
    "paid_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(120) NOT NULL,
    "status" "payment_status" NOT NULL,
    "request_summary" JSONB,
    "response_summary" JSONB,
    "error_code" VARCHAR(60),
    "fraud_score" DECIMAL(6,2),
    "fraud_decision" VARCHAR(30),
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "return_request_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "reason" VARCHAR(250) NOT NULL,
    "status" "refund_status" NOT NULL DEFAULT 'pending',
    "provider_refund_id" VARCHAR(80),
    "requested_by_type" "actor_type" NOT NULL,
    "requested_by_id" VARCHAR(80),
    "processed_at" TIMESTAMPTZ(6),
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "external_event_id" VARCHAR(120) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "payload" JSONB NOT NULL,
    "signature_valid" BOOLEAN NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),
    "processing_error" TEXT,

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "disputes" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "provider_dispute_id" VARCHAR(80),
    "reason" VARCHAR(250),
    "amount_cents" BIGINT NOT NULL,
    "status" "dispute_status" NOT NULL DEFAULT 'open',
    "evidence_due_at" TIMESTAMPTZ(6),
    "evidence" JSONB,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "disputes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_reasons" (
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "store_pays_shipping" BOOLEAN NOT NULL,
    "restockable" BOOLEAN NOT NULL,
    "is_defect" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "return_reasons_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "return_requests" (
    "id" UUID NOT NULL,
    "number" BIGSERIAL NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID,
    "status" "return_status" NOT NULL DEFAULT 'requested',
    "reason_code" VARCHAR(40) NOT NULL,
    "comment" TEXT,
    "return_method" VARCHAR(40),
    "estimated_refund_cents" BIGINT NOT NULL DEFAULT 0,
    "approved_refund_cents" BIGINT,
    "resolution" "return_resolution",
    "refund_to_store_credit" BOOLEAN NOT NULL DEFAULT false,
    "exchange_order_id" UUID,
    "approved_by_staff_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejection_reason" VARCHAR(250),
    "received_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "return_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_request_items" (
    "id" UUID NOT NULL,
    "return_request_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason_code" VARCHAR(40),
    "declared_condition" VARCHAR(120),
    "inspection_result" VARCHAR(40),
    "refund_cents" BIGINT,

    CONSTRAINT "return_request_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_media" (
    "return_request_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,

    CONSTRAINT "return_media_pkey" PRIMARY KEY ("return_request_id","file_id")
);

-- CreateTable
CREATE TABLE "complaints" (
    "id" UUID NOT NULL,
    "year" SMALLINT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "kind" "complaint_kind" NOT NULL,
    "status" "complaint_status" NOT NULL DEFAULT 'filed',
    "consumer_name" VARCHAR(200) NOT NULL,
    "consumer_document_type" "identity_document_type" NOT NULL,
    "consumer_document_number" VARCHAR(20) NOT NULL,
    "consumer_address" VARCHAR(250) NOT NULL,
    "consumer_phone" VARCHAR(20),
    "consumer_email" VARCHAR(254) NOT NULL,
    "is_minor" BOOLEAN NOT NULL DEFAULT false,
    "guardian_name" VARCHAR(200),
    "good_type" VARCHAR(20) NOT NULL,
    "good_description" VARCHAR(500) NOT NULL,
    "amount_claimed_cents" BIGINT,
    "order_number" VARCHAR(30),
    "order_id" UUID,
    "detail" TEXT NOT NULL,
    "consumer_request" TEXT NOT NULL,
    "response_channel" VARCHAR(20) NOT NULL DEFAULT 'email',
    "filed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" DATE NOT NULL,
    "acknowledgment_sent_at" TIMESTAMPTZ(6),
    "response" TEXT,
    "responded_at" TIMESTAMPTZ(6),
    "responded_by_staff_id" UUID,
    "ip" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaint_counters" (
    "year" SMALLINT NOT NULL,
    "last_sequence" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "complaint_counters_pkey" PRIMARY KEY ("year")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "starts_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "status" "promotion_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "campaign_id" UUID,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "public_name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "class" "promotion_class" NOT NULL,
    "trigger" "promotion_trigger" NOT NULL,
    "status" "promotion_status" NOT NULL DEFAULT 'draft',
    "condition_logic" "condition_logic" NOT NULL DEFAULT 'all',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6),
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "stop_further_rules" BOOLEAN NOT NULL DEFAULT false,
    "combines_with_product" BOOLEAN NOT NULL DEFAULT false,
    "combines_with_order" BOOLEAN NOT NULL DEFAULT false,
    "combines_with_shipping" BOOLEAN NOT NULL DEFAULT true,
    "usage_limit_total" INTEGER,
    "usage_limit_per_customer" INTEGER,
    "max_applications_per_order" INTEGER,
    "max_discount_cents" BIGINT,
    "minimum_subtotal_cents" BIGINT,
    "budget_cents" BIGINT,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "reserved_count" INTEGER NOT NULL DEFAULT 0,
    "budget_used_cents" BIGINT NOT NULL DEFAULT 0,
    "minimum_units_available" INTEGER,
    "terms_version_id" UUID,
    "exclude_discounted_items" BOOLEAN NOT NULL DEFAULT true,
    "requires_approval" BOOLEAN NOT NULL DEFAULT false,
    "approval_request_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_by_staff_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_conditions" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "position" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "promotion_conditions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_actions" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "position" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "promotion_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_targets" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "role" "target_role" NOT NULL DEFAULT 'apply',
    "kind" "target_kind" NOT NULL,
    "ref_id" VARCHAR(120) NOT NULL,
    "exclude" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "promotion_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_eligibility" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "kind" "eligibility_kind" NOT NULL,
    "value" VARCHAR(120),
    "exclude" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "promotion_eligibility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_gifts" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "allocated_stock" INTEGER,
    "given_count" INTEGER NOT NULL DEFAULT 0,
    "reference_unit_price_cents" BIGINT NOT NULL,
    "is_selectable" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "promotion_gifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "kind" "coupon_kind" NOT NULL,
    "name" VARCHAR(120),
    "usage_limit_per_code" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_batches" (
    "id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "prefix" VARCHAR(12) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "code_length" SMALLINT NOT NULL,
    "generated_by_staff_id" UUID,
    "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "exported_at" TIMESTAMPTZ(6),

    CONSTRAINT "coupon_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_codes" (
    "id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "batch_id" UUID,
    "code" VARCHAR(40) NOT NULL,
    "customer_id" UUID,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "reserved_count" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "redemptions" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "coupon_code_id" UUID,
    "order_id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254),
    "discount_cents" BIGINT NOT NULL,
    "status" "redemption_status" NOT NULL DEFAULT 'reserved',
    "terms_version_id" UUID,
    "reserved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "confirmed_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),

    CONSTRAINT "redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "variant_id" UUID,
    "customer_id" UUID NOT NULL,
    "order_line_id" UUID,
    "rating" SMALLINT NOT NULL,
    "title" VARCHAR(160),
    "body" TEXT,
    "fit" VARCHAR(20),
    "would_recommend" BOOLEAN,
    "status" "moderation_status" NOT NULL DEFAULT 'pending',
    "rejection_reason" VARCHAR(250),
    "is_verified_purchase" BOOLEAN NOT NULL DEFAULT true,
    "is_incentivized" BOOLEAN NOT NULL DEFAULT false,
    "display_name" VARCHAR(80) NOT NULL,
    "helpful_yes" INTEGER NOT NULL DEFAULT 0,
    "helpful_no" INTEGER NOT NULL DEFAULT 0,
    "response_body" TEXT,
    "responded_at" TIMESTAMPTZ(6),
    "responded_by_staff_id" UUID,
    "published_at" TIMESTAMPTZ(6),
    "edited_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_aspect_ratings" (
    "review_id" UUID NOT NULL,
    "aspect" VARCHAR(40) NOT NULL,
    "rating" SMALLINT NOT NULL,

    CONSTRAINT "review_aspect_ratings_pkey" PRIMARY KEY ("review_id","aspect")
);

-- CreateTable
CREATE TABLE "review_media" (
    "review_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "review_media_pkey" PRIMARY KEY ("review_id","file_id")
);

-- CreateTable
CREATE TABLE "review_votes" (
    "review_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "helpful" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_votes_pkey" PRIMARY KEY ("review_id","customer_id")
);

-- CreateTable
CREATE TABLE "review_reports" (
    "id" UUID NOT NULL,
    "review_id" UUID NOT NULL,
    "reporter_customer_id" UUID,
    "reason" VARCHAR(60) NOT NULL,
    "details" TEXT,
    "status" VARCHAR(20) NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rating_settings" (
    "scope" VARCHAR(60) NOT NULL,
    "mean_rating" DECIMAL(3,2) NOT NULL,
    "confidence_weight" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rating_settings_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "product_questions" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "customer_id" UUID,
    "body" TEXT NOT NULL,
    "status" "moderation_status" NOT NULL DEFAULT 'pending',
    "answers_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_answers" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "author_type" "actor_type" NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "is_verified_buyer" BOOLEAN NOT NULL DEFAULT false,
    "status" "moderation_status" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surveys" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "type" "survey_type" NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "trigger" VARCHAR(80) NOT NULL,
    "frequency_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surveys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_questions" (
    "id" UUID NOT NULL,
    "survey_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "text" TEXT NOT NULL,
    "scale" VARCHAR(10) NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "survey_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_invitations" (
    "id" UUID NOT NULL,
    "survey_id" UUID NOT NULL,
    "customer_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "context_type" VARCHAR(40),
    "context_id" UUID,
    "token_hash" CHAR(64) NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "responded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "survey_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_responses" (
    "id" UUID NOT NULL,
    "invitation_id" UUID NOT NULL,
    "survey_id" UUID NOT NULL,
    "customer_id" UUID,
    "score" SMALLINT,
    "nps_category" VARCHAR(10),
    "comment" TEXT,
    "answers" JSONB,
    "themes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "responded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "survey_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "survey_follow_ups" (
    "id" UUID NOT NULL,
    "response_id" UUID NOT NULL,
    "assigned_to_staff_id" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'open',
    "note" TEXT,
    "due_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "survey_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_zones" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipping_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_zone_ubigeos" (
    "zone_id" UUID NOT NULL,
    "ubigeo_prefix" VARCHAR(6) NOT NULL,

    CONSTRAINT "shipping_zone_ubigeos_pkey" PRIMARY KEY ("zone_id","ubigeo_prefix")
);

-- CreateTable
CREATE TABLE "shipping_methods" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" "shipping_method_kind" NOT NULL,
    "description" TEXT,
    "cutoff_time" VARCHAR(5),
    "preparation_days" SMALLINT NOT NULL DEFAULT 1,
    "carrier_code" VARCHAR(40),
    "requires_address" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipping_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_rates" (
    "id" UUID NOT NULL,
    "zone_id" UUID NOT NULL,
    "method_id" UUID NOT NULL,
    "type" "shipping_rate_type" NOT NULL DEFAULT 'flat',
    "min_weight_grams" INTEGER,
    "max_weight_grams" INTEGER,
    "min_order_cents" BIGINT,
    "max_order_cents" BIGINT,
    "price_cents" BIGINT NOT NULL,
    "extra_per_kg_cents" BIGINT,
    "volumetric_divisor" INTEGER NOT NULL DEFAULT 5000,
    "transit_days_min" SMALLINT NOT NULL,
    "transit_days_max" SMALLINT NOT NULL,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "shipping_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pickup_points" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "kind" "pickup_point_kind" NOT NULL,
    "ubigeo_code" CHAR(6) NOT NULL,
    "address" VARCHAR(250) NOT NULL,
    "reference" VARCHAR(250),
    "opening_hours" JSONB,
    "carrier_code" VARCHAR(40),
    "erp_warehouse_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "pickup_points_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carts_token_hash_key" ON "carts"("token_hash");

-- CreateIndex
CREATE INDEX "carts_active_activity_idx" ON "carts"("last_activity_at") WHERE (status = 'active');

-- CreateIndex
CREATE UNIQUE INDEX "carts_one_active_per_customer_key" ON "carts"("customer_id") WHERE (status = 'active' AND customer_id IS NOT NULL);

-- CreateIndex
CREATE INDEX "cart_lines_cart_id_idx" ON "cart_lines"("cart_id");

-- CreateIndex
CREATE UNIQUE INDEX "cart_coupons_cart_id_code_key" ON "cart_coupons"("cart_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "wishlists_share_token_key" ON "wishlists"("share_token");

-- CreateIndex
CREATE INDEX "wishlists_customer_id_idx" ON "wishlists"("customer_id");

-- CreateIndex
CREATE INDEX "wishlist_items_variant_id_idx" ON "wishlist_items"("variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "brands_slug_key" ON "brands"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "categories_slug_key" ON "categories"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "categories_path_key" ON "categories"("path");

-- CreateIndex
CREATE INDEX "categories_parent_id_sort_order_idx" ON "categories"("parent_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "products_slug_key" ON "products"("slug");

-- CreateIndex
CREATE INDEX "products_publication_status_erp_status_idx" ON "products"("publication_status", "erp_status");

-- CreateIndex
CREATE INDEX "products_brand_id_idx" ON "products"("brand_id");

-- CreateIndex
CREATE INDEX "products_primary_category_id_idx" ON "products"("primary_category_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_options_product_id_name_key" ON "product_options"("product_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "product_option_values_option_id_value_key" ON "product_option_values"("option_id", "value");

-- CreateIndex
CREATE UNIQUE INDEX "variants_sku_key" ON "variants"("sku");

-- CreateIndex
CREATE INDEX "variants_product_id_idx" ON "variants"("product_id");

-- CreateIndex
CREATE INDEX "product_categories_category_id_sort_order_idx" ON "product_categories"("category_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "collections_slug_key" ON "collections"("slug");

-- CreateIndex
CREATE INDEX "collection_products_product_id_idx" ON "collection_products"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "attribute_definitions_code_key" ON "attribute_definitions"("code");

-- CreateIndex
CREATE INDEX "product_media_product_id_position_idx" ON "product_media"("product_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "slug_redirects_entity_type_from_slug_key" ON "slug_redirects"("entity_type", "from_slug");

-- CreateIndex
CREATE INDEX "variant_availability_status_idx" ON "variant_availability"("status");

-- CreateIndex
CREATE UNIQUE INDEX "pages_slug_key" ON "pages"("slug");

-- CreateIndex
CREATE INDEX "banners_placement_status_idx" ON "banners"("placement", "status");

-- CreateIndex
CREATE UNIQUE INDEX "menus_code_key" ON "menus"("code");

-- CreateIndex
CREATE INDEX "menu_items_menu_id_parent_id_sort_order_idx" ON "menu_items"("menu_id", "parent_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_code_key" ON "legal_documents"("code");

-- CreateIndex
CREATE UNIQUE INDEX "legal_document_versions_legal_document_id_version_number_key" ON "legal_document_versions"("legal_document_id", "version_number");

-- CreateIndex
CREATE UNIQUE INDEX "customers_email_key" ON "customers"("email");

-- CreateIndex
CREATE INDEX "customers_email_normalized_idx" ON "customers"("email_normalized");

-- CreateIndex
CREATE INDEX "customers_document_type_document_number_idx" ON "customers"("document_type", "document_number");

-- CreateIndex
CREATE INDEX "customers_phone_idx" ON "customers"("phone");

-- CreateIndex
CREATE INDEX "customer_addresses_customer_id_idx" ON "customer_addresses"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_companies_customer_id_ruc_key" ON "customer_companies"("customer_id", "ruc");

-- CreateIndex
CREATE INDEX "consents_customer_id_purpose_occurred_at_idx" ON "consents"("customer_id", "purpose", "occurred_at");

-- CreateIndex
CREATE INDEX "consents_email_purpose_occurred_at_idx" ON "consents"("email", "purpose", "occurred_at");

-- CreateIndex
CREATE INDEX "data_subject_requests_status_due_at_idx" ON "data_subject_requests"("status", "due_at");

-- CreateIndex
CREATE INDEX "customer_metrics_rfm_segment_idx" ON "customer_metrics"("rfm_segment");

-- CreateIndex
CREATE UNIQUE INDEX "segments_code_key" ON "segments"("code");

-- CreateIndex
CREATE INDEX "segment_memberships_customer_id_idx" ON "segment_memberships"("customer_id");

-- CreateIndex
CREATE INDEX "customer_notes_customer_id_idx" ON "customer_notes"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_refresh_tokens_token_hash_key" ON "customer_refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "customer_refresh_tokens_family_id_idx" ON "customer_refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "customer_refresh_tokens_customer_id_idx" ON "customer_refresh_tokens"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_verifications_token_hash_key" ON "email_verifications"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "password_resets"("token_hash");

-- CreateIndex
CREATE INDEX "customer_login_attempts_email_attempted_at_idx" ON "customer_login_attempts"("email", "attempted_at");

-- CreateIndex
CREATE INDEX "customer_login_attempts_ip_attempted_at_idx" ON "customer_login_attempts"("ip", "attempted_at");

-- CreateIndex
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events"("occurred_at") WHERE (published_at IS NULL);

-- CreateIndex
CREATE INDEX "outbox_events_aggregate_type_aggregate_id_idx" ON "outbox_events"("aggregate_type", "aggregate_id");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_type_actor_id_occurred_at_idx" ON "audit_logs"("actor_type", "actor_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "files_storage_key_key" ON "files"("storage_key");

-- CreateIndex
CREATE INDEX "files_owner_type_owner_id_idx" ON "files"("owner_type", "owner_id");

-- CreateIndex
CREATE INDEX "ubigeos_province_code_idx" ON "ubigeos"("province_code");

-- CreateIndex
CREATE UNIQUE INDEX "value_accounts_gift_card_id_key" ON "value_accounts"("gift_card_id");

-- CreateIndex
CREATE UNIQUE INDEX "value_accounts_customer_type_key" ON "value_accounts"("customer_id", "type") WHERE (type IN ('loyalty_points', 'store_credit') AND customer_id IS NOT NULL);

-- CreateIndex
CREATE INDEX "value_transactions_account_id_created_at_idx" ON "value_transactions"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "value_transactions_expiring_idx" ON "value_transactions"("expires_at") WHERE (amount > 0 AND expires_at IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_programs_code_key" ON "loyalty_programs"("code");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_tiers_program_id_code_key" ON "loyalty_tiers"("program_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "gift_cards_code_hash_key" ON "gift_cards"("code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "referral_codes_customer_id_key" ON "referral_codes"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_codes_code_key" ON "referral_codes"("code");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_referred_customer_id_key" ON "referrals"("referred_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_reward_transaction_id_key" ON "referrals"("reward_transaction_id");

-- CreateIndex
CREATE INDEX "referrals_referrer_customer_id_idx" ON "referrals"("referrer_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_code_key" ON "notification_templates"("code");

-- CreateIndex
CREATE UNIQUE INDEX "notification_template_versions_template_id_version_number_l_key" ON "notification_template_versions"("template_id", "version_number", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "notification_log_idempotency_key_key" ON "notification_log"("idempotency_key");

-- CreateIndex
CREATE INDEX "notification_log_customer_id_queued_at_idx" ON "notification_log"("customer_id", "queued_at");

-- CreateIndex
CREATE INDEX "notification_log_status_queued_at_idx" ON "notification_log"("status", "queued_at");

-- CreateIndex
CREATE INDEX "notification_log_provider_message_id_idx" ON "notification_log"("provider_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "suppression_list_channel_address_key" ON "suppression_list"("channel", "address");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_flows_code_key" ON "marketing_flows"("code");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_flow_steps_flow_id_position_key" ON "marketing_flow_steps"("flow_id", "position");

-- CreateIndex
CREATE INDEX "flow_enrollments_due_idx" ON "marketing_flow_enrollments"("next_run_at") WHERE (status = 'active');

-- CreateIndex
CREATE INDEX "marketing_flow_enrollments_flow_id_email_idx" ON "marketing_flow_enrollments"("flow_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_campaigns_code_key" ON "marketing_campaigns"("code");

-- CreateIndex
CREATE UNIQUE INDEX "back_in_stock_subscriptions_variant_id_email_key" ON "back_in_stock_subscriptions"("variant_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "price_drop_subscriptions_variant_id_email_key" ON "price_drop_subscriptions"("variant_id", "email");

-- CreateIndex
CREATE INDEX "inbox_notifications_customer_id_read_at_idx" ON "inbox_notifications"("customer_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_number_key" ON "orders"("number");

-- CreateIndex
CREATE INDEX "orders_customer_id_placed_at_idx" ON "orders"("customer_id", "placed_at");

-- CreateIndex
CREATE INDEX "orders_email_idx" ON "orders"("email");

-- CreateIndex
CREATE INDEX "orders_status_placed_at_idx" ON "orders"("status", "placed_at");

-- CreateIndex
CREATE INDEX "orders_pending_expiry_idx" ON "orders"("expires_at") WHERE (status = 'pending_payment');

-- CreateIndex
CREATE INDEX "order_lines_order_id_idx" ON "order_lines"("order_id");

-- CreateIndex
CREATE INDEX "order_lines_variant_id_idx" ON "order_lines"("variant_id");

-- CreateIndex
CREATE INDEX "order_line_adjustments_order_line_id_idx" ON "order_line_adjustments"("order_line_id");

-- CreateIndex
CREATE INDEX "order_line_adjustments_promotion_id_idx" ON "order_line_adjustments"("promotion_id");

-- CreateIndex
CREATE INDEX "order_adjustments_order_id_idx" ON "order_adjustments"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_addresses_order_id_kind_key" ON "order_addresses"("order_id", "kind");

-- CreateIndex
CREATE INDEX "order_events_order_id_occurred_at_idx" ON "order_events"("order_id", "occurred_at");

-- CreateIndex
CREATE INDEX "order_shipments_order_id_idx" ON "order_shipments"("order_id");

-- CreateIndex
CREATE INDEX "order_documents_order_id_idx" ON "order_documents"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_documents_doc_type_series_number_key" ON "order_documents"("doc_type", "series", "number");

-- CreateIndex
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");

-- CreateIndex
CREATE INDEX "payments_status_created_at_idx" ON "payments"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_provider_provider_charge_id_key" ON "payments"("provider", "provider_charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_payment_id_idempotency_key_key" ON "payment_attempts"("payment_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "refunds_order_id_idx" ON "refunds"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_payment_id_provider_refund_id_key" ON "refunds"("payment_id", "provider_refund_id");

-- CreateIndex
CREATE INDEX "payment_webhook_events_processed_at_idx" ON "payment_webhook_events"("processed_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_webhook_events_provider_external_event_id_key" ON "payment_webhook_events"("provider", "external_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "disputes_provider_dispute_id_key" ON "disputes"("provider_dispute_id");

-- CreateIndex
CREATE INDEX "disputes_status_idx" ON "disputes"("status");

-- CreateIndex
CREATE UNIQUE INDEX "return_requests_number_key" ON "return_requests"("number");

-- CreateIndex
CREATE INDEX "return_requests_order_id_idx" ON "return_requests"("order_id");

-- CreateIndex
CREATE INDEX "return_requests_status_created_at_idx" ON "return_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "return_request_items_order_line_id_idx" ON "return_request_items"("order_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "complaints_code_key" ON "complaints"("code");

-- CreateIndex
CREATE INDEX "complaints_status_due_at_idx" ON "complaints"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "complaints_year_sequence_key" ON "complaints"("year", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_code_key" ON "campaigns"("code");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_code_key" ON "promotions"("code");

-- CreateIndex
CREATE INDEX "promotions_status_starts_at_ends_at_idx" ON "promotions"("status", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "promotions_campaign_id_idx" ON "promotions"("campaign_id");

-- CreateIndex
CREATE INDEX "promotion_conditions_promotion_id_idx" ON "promotion_conditions"("promotion_id");

-- CreateIndex
CREATE INDEX "promotion_actions_promotion_id_idx" ON "promotion_actions"("promotion_id");

-- CreateIndex
CREATE INDEX "promotion_targets_promotion_id_idx" ON "promotion_targets"("promotion_id");

-- CreateIndex
CREATE INDEX "promotion_targets_kind_ref_id_idx" ON "promotion_targets"("kind", "ref_id");

-- CreateIndex
CREATE INDEX "promotion_eligibility_promotion_id_idx" ON "promotion_eligibility"("promotion_id");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_gifts_promotion_id_variant_id_key" ON "promotion_gifts"("promotion_id", "variant_id");

-- CreateIndex
CREATE INDEX "coupons_promotion_id_idx" ON "coupons"("promotion_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_codes_code_key" ON "coupon_codes"("code");

-- CreateIndex
CREATE INDEX "coupon_codes_coupon_id_idx" ON "coupon_codes"("coupon_id");

-- CreateIndex
CREATE INDEX "redemptions_customer_id_promotion_id_idx" ON "redemptions"("customer_id", "promotion_id");

-- CreateIndex
CREATE INDEX "redemptions_email_promotion_id_idx" ON "redemptions"("email", "promotion_id");

-- CreateIndex
CREATE INDEX "redemptions_status_expires_at_idx" ON "redemptions"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "redemptions_promotion_id_order_id_key" ON "redemptions"("promotion_id", "order_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_order_line_id_key" ON "reviews"("order_line_id");

-- CreateIndex
CREATE INDEX "reviews_product_id_status_published_at_idx" ON "reviews"("product_id", "status", "published_at");

-- CreateIndex
CREATE INDEX "reviews_status_created_at_idx" ON "reviews"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_customer_id_product_id_key" ON "reviews"("customer_id", "product_id");

-- CreateIndex
CREATE INDEX "review_reports_status_idx" ON "review_reports"("status");

-- CreateIndex
CREATE INDEX "product_questions_product_id_status_idx" ON "product_questions"("product_id", "status");

-- CreateIndex
CREATE INDEX "product_answers_question_id_idx" ON "product_answers"("question_id");

-- CreateIndex
CREATE UNIQUE INDEX "surveys_code_key" ON "surveys"("code");

-- CreateIndex
CREATE UNIQUE INDEX "survey_questions_survey_id_position_key" ON "survey_questions"("survey_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "survey_invitations_token_hash_key" ON "survey_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "survey_invitations_customer_id_survey_id_created_at_idx" ON "survey_invitations"("customer_id", "survey_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "survey_responses_invitation_id_key" ON "survey_responses"("invitation_id");

-- CreateIndex
CREATE INDEX "survey_responses_survey_id_responded_at_idx" ON "survey_responses"("survey_id", "responded_at");

-- CreateIndex
CREATE INDEX "survey_follow_ups_status_due_at_idx" ON "survey_follow_ups"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_zones_code_key" ON "shipping_zones"("code");

-- CreateIndex
CREATE INDEX "shipping_zone_ubigeos_ubigeo_prefix_idx" ON "shipping_zone_ubigeos"("ubigeo_prefix");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_methods_code_key" ON "shipping_methods"("code");

-- CreateIndex
CREATE INDEX "shipping_rates_zone_id_method_id_idx" ON "shipping_rates"("zone_id", "method_id");

-- CreateIndex
CREATE UNIQUE INDEX "pickup_points_code_key" ON "pickup_points"("code");

-- CreateIndex
CREATE INDEX "pickup_points_ubigeo_code_idx" ON "pickup_points"("ubigeo_code");

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_coupons" ADD CONSTRAINT "cart_coupons_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wishlists" ADD CONSTRAINT "wishlists_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_wishlist_id_fkey" FOREIGN KEY ("wishlist_id") REFERENCES "wishlists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_primary_category_id_fkey" FOREIGN KEY ("primary_category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_options" ADD CONSTRAINT "product_options_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_option_values" ADD CONSTRAINT "product_option_values_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "product_options"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variants" ADD CONSTRAINT "variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variant_option_values" ADD CONSTRAINT "variant_option_values_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variant_option_values" ADD CONSTRAINT "variant_option_values_option_value_id_fkey" FOREIGN KEY ("option_value_id") REFERENCES "product_option_values"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_option_value_id_fkey" FOREIGN KEY ("option_value_id") REFERENCES "product_option_values"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variant_prices" ADD CONSTRAINT "variant_prices_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variant_availability" ADD CONSTRAINT "variant_availability_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_menu_id_fkey" FOREIGN KEY ("menu_id") REFERENCES "menus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_document_versions" ADD CONSTRAINT "legal_document_versions_legal_document_id_fkey" FOREIGN KEY ("legal_document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_ubigeo_code_fkey" FOREIGN KEY ("ubigeo_code") REFERENCES "ubigeos"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_companies" ADD CONSTRAINT "customer_companies_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_companies" ADD CONSTRAINT "customer_companies_ubigeo_code_fkey" FOREIGN KEY ("ubigeo_code") REFERENCES "ubigeos"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_legal_document_version_id_fkey" FOREIGN KEY ("legal_document_version_id") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_subject_requests" ADD CONSTRAINT "data_subject_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_metrics" ADD CONSTRAINT "customer_metrics_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "segment_memberships" ADD CONSTRAINT "segment_memberships_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "segment_memberships" ADD CONSTRAINT "segment_memberships_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credentials" ADD CONSTRAINT "customer_credentials_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_refresh_tokens" ADD CONSTRAINT "customer_refresh_tokens_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_verifications" ADD CONSTRAINT "email_verifications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_accounts" ADD CONSTRAINT "value_accounts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_accounts" ADD CONSTRAINT "value_accounts_gift_card_id_fkey" FOREIGN KEY ("gift_card_id") REFERENCES "gift_cards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_transactions" ADD CONSTRAINT "value_transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "value_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_transactions" ADD CONSTRAINT "value_transactions_source_transaction_id_fkey" FOREIGN KEY ("source_transaction_id") REFERENCES "value_transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_transactions" ADD CONSTRAINT "value_transactions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "value_transactions" ADD CONSTRAINT "value_transactions_return_request_id_fkey" FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_tiers" ADD CONSTRAINT "loyalty_tiers_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "loyalty_programs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_loyalty" ADD CONSTRAINT "customer_loyalty_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_loyalty" ADD CONSTRAINT "customer_loyalty_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "loyalty_programs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_loyalty" ADD CONSTRAINT "customer_loyalty_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "loyalty_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_purchaser_customer_id_fkey" FOREIGN KEY ("purchaser_customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referral_code_id_fkey" FOREIGN KEY ("referral_code_id") REFERENCES "referral_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_customer_id_fkey" FOREIGN KEY ("referrer_customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referred_customer_id_fkey" FOREIGN KEY ("referred_customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_reward_transaction_id_fkey" FOREIGN KEY ("reward_transaction_id") REFERENCES "value_transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_template_versions" ADD CONSTRAINT "notification_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "notification_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "notification_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "notification_template_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "marketing_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_flow_enrollment_id_fkey" FOREIGN KEY ("flow_enrollment_id") REFERENCES "marketing_flow_enrollments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_flow_steps" ADD CONSTRAINT "marketing_flow_steps_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "marketing_flows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_flow_steps" ADD CONSTRAINT "marketing_flow_steps_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_flow_enrollments" ADD CONSTRAINT "marketing_flow_enrollments_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "marketing_flows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_campaigns" ADD CONSTRAINT "marketing_campaigns_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "notification_template_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_campaigns" ADD CONSTRAINT "marketing_campaigns_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "back_in_stock_subscriptions" ADD CONSTRAINT "back_in_stock_subscriptions_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_drop_subscriptions" ADD CONSTRAINT "price_drop_subscriptions_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_notifications" ADD CONSTRAINT "inbox_notifications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_terms_version_id_fkey" FOREIGN KEY ("terms_version_id") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_privacy_version_id_fkey" FOREIGN KEY ("privacy_version_id") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_line_adjustments" ADD CONSTRAINT "order_line_adjustments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_line_adjustments" ADD CONSTRAINT "order_line_adjustments_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_line_adjustments" ADD CONSTRAINT "order_line_adjustments_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_line_adjustments" ADD CONSTRAINT "order_line_adjustments_coupon_code_id_fkey" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_coupon_code_id_fkey" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_addresses" ADD CONSTRAINT "order_addresses_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_invoice_data" ADD CONSTRAINT "order_invoice_data_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_shipping_lines" ADD CONSTRAINT "order_shipping_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_shipping_lines" ADD CONSTRAINT "order_shipping_lines_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "shipping_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_shipping_lines" ADD CONSTRAINT "order_shipping_lines_pickup_point_id_fkey" FOREIGN KEY ("pickup_point_id") REFERENCES "pickup_points"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_shipments" ADD CONSTRAINT "order_shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_documents" ADD CONSTRAINT "order_documents_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_value_account_id_fkey" FOREIGN KEY ("value_account_id") REFERENCES "value_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_return_request_id_fkey" FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_reason_code_fkey" FOREIGN KEY ("reason_code") REFERENCES "return_reasons"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_request_items" ADD CONSTRAINT "return_request_items_return_request_id_fkey" FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_request_items" ADD CONSTRAINT "return_request_items_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_request_items" ADD CONSTRAINT "return_request_items_reason_code_fkey" FOREIGN KEY ("reason_code") REFERENCES "return_reasons"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_media" ADD CONSTRAINT "return_media_return_request_id_fkey" FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_media" ADD CONSTRAINT "return_media_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_terms_version_id_fkey" FOREIGN KEY ("terms_version_id") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_conditions" ADD CONSTRAINT "promotion_conditions_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_actions" ADD CONSTRAINT "promotion_actions_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_targets" ADD CONSTRAINT "promotion_targets_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_eligibility" ADD CONSTRAINT "promotion_eligibility_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_gifts" ADD CONSTRAINT "promotion_gifts_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_gifts" ADD CONSTRAINT "promotion_gifts_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_batches" ADD CONSTRAINT "coupon_batches_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "coupon_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_coupon_code_id_fkey" FOREIGN KEY ("coupon_code_id") REFERENCES "coupon_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_terms_version_id_fkey" FOREIGN KEY ("terms_version_id") REFERENCES "legal_document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_aspect_ratings" ADD CONSTRAINT "review_aspect_ratings_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_media" ADD CONSTRAINT "review_media_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_media" ADD CONSTRAINT "review_media_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_votes" ADD CONSTRAINT "review_votes_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_votes" ADD CONSTRAINT "review_votes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_reports" ADD CONSTRAINT "review_reports_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_questions" ADD CONSTRAINT "product_questions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_questions" ADD CONSTRAINT "product_questions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_answers" ADD CONSTRAINT "product_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "product_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_questions" ADD CONSTRAINT "survey_questions_survey_id_fkey" FOREIGN KEY ("survey_id") REFERENCES "surveys"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_invitations" ADD CONSTRAINT "survey_invitations_survey_id_fkey" FOREIGN KEY ("survey_id") REFERENCES "surveys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_invitations" ADD CONSTRAINT "survey_invitations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_responses" ADD CONSTRAINT "survey_responses_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "survey_invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_responses" ADD CONSTRAINT "survey_responses_survey_id_fkey" FOREIGN KEY ("survey_id") REFERENCES "surveys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "survey_follow_ups" ADD CONSTRAINT "survey_follow_ups_response_id_fkey" FOREIGN KEY ("response_id") REFERENCES "survey_responses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_zone_ubigeos" ADD CONSTRAINT "shipping_zone_ubigeos_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "shipping_zones"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "shipping_zones"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "shipping_methods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pickup_points" ADD CONSTRAINT "pickup_points_ubigeo_code_fkey" FOREIGN KEY ("ubigeo_code") REFERENCES "ubigeos"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

