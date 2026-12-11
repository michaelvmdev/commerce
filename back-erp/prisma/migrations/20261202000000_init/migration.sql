-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "fiscal_year_status" AS ENUM ('open', 'closing', 'closed');

-- CreateEnum
CREATE TYPE "period_status" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "account_nature" AS ENUM ('debit', 'credit');

-- CreateEnum
CREATE TYPE "account_type" AS ENUM ('asset', 'liability', 'equity', 'expense', 'income', 'intermediate', 'analytic', 'memo');

-- CreateEnum
CREATE TYPE "journal_entry_status" AS ENUM ('draft', 'pending_approval', 'posted', 'reversed');

-- CreateEnum
CREATE TYPE "fixed_asset_status" AS ENUM ('active', 'fully_depreciated', 'disposed');

-- CreateEnum
CREATE TYPE "billing_doc_type" AS ENUM ('factura', 'boleta', 'nota_credito', 'nota_debito');

-- CreateEnum
CREATE TYPE "billing_doc_status" AS ENUM ('draft', 'queued', 'sent', 'accepted', 'observed', 'rejected', 'voided');

-- CreateEnum
CREATE TYPE "debtor_kind" AS ENUM ('customer', 'psp', 'marketplace');

-- CreateEnum
CREATE TYPE "receivable_status" AS ENUM ('open', 'partially_paid', 'paid', 'overdue', 'disputed', 'written_off', 'cancelled');

-- CreateEnum
CREATE TYPE "customer_receipt_status" AS ENUM ('unidentified', 'identified', 'partially_applied', 'applied', 'voided');

-- CreateEnum
CREATE TYPE "idempotency_status" AS ENUM ('in_progress', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "actor_type" AS ENUM ('user', 'system', 'integration');

-- CreateEnum
CREATE TYPE "file_classification" AS ENUM ('public', 'private', 'fiscal');

-- CreateEnum
CREATE TYPE "import_mode" AS ENUM ('dry_run', 'execute');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('uploaded', 'validating', 'validated', 'running', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "warehouse_kind" AS ENUM ('central', 'store', 'transit', 'returns', 'consignment', 'third_party');

-- CreateEnum
CREATE TYPE "location_kind" AS ENUM ('receiving', 'storage', 'picking', 'shipping', 'quarantine', 'transit', 'virtual');

-- CreateEnum
CREATE TYPE "serial_status" AS ENUM ('in_stock', 'reserved', 'shipped', 'returned', 'scrapped');

-- CreateEnum
CREATE TYPE "stock_status" AS ENUM ('available', 'quarantine', 'damaged', 'expired');

-- CreateEnum
CREATE TYPE "inventory_document_type" AS ENUM ('initial_balance', 'purchase_receipt', 'sale_shipment', 'customer_return', 'supplier_return', 'transfer_out', 'transfer_in', 'status_change', 'relocation', 'count_adjustment', 'shrinkage', 'damage', 'theft', 'internal_consumption', 'kit_assembly', 'cost_revaluation');

-- CreateEnum
CREATE TYPE "inventory_document_status" AS ENUM ('draft', 'pending_approval', 'posted', 'cancelled');

-- CreateEnum
CREATE TYPE "movement_direction" AS ENUM ('in', 'out', 'none');

-- CreateEnum
CREATE TYPE "reservation_status" AS ENUM ('soft', 'confirmed', 'allocated', 'consumed', 'released', 'expired');

-- CreateEnum
CREATE TYPE "transfer_status" AS ENUM ('draft', 'approved', 'picking', 'shipped', 'received', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "count_status" AS ENUM ('planned', 'counting', 'review', 'approved', 'cancelled');

-- CreateEnum
CREATE TYPE "supplier_doc_type" AS ENUM ('factura', 'boleta', 'nota_credito', 'nota_debito', 'recibo_honorarios', 'dam', 'non_domiciled', 'ticket', 'other');

-- CreateEnum
CREATE TYPE "payment_form" AS ENUM ('contado', 'credito');

-- CreateEnum
CREATE TYPE "match_status" AS ENUM ('pending', 'matched', 'exception', 'approved_exception', 'not_required');

-- CreateEnum
CREATE TYPE "supplier_invoice_status" AS ENUM ('draft', 'validated', 'on_hold', 'approved', 'posted', 'cancelled');

-- CreateEnum
CREATE TYPE "conformity_status" AS ENUM ('pending', 'express', 'presumed', 'disconformity');

-- CreateEnum
CREATE TYPE "payable_status" AS ENUM ('open', 'scheduled', 'partially_paid', 'paid', 'on_hold', 'cancelled');

-- CreateEnum
CREATE TYPE "detraction_status" AS ENUM ('pending', 'deposited', 'overdue');

-- CreateEnum
CREATE TYPE "withholding_kind" AS ENUM ('igv_retention', 'income_fourth_category', 'income_non_domiciled');

-- CreateEnum
CREATE TYPE "product_kind" AS ENUM ('simple', 'variant', 'bundle', 'digital', 'service', 'gift_card', 'gift_only');

-- CreateEnum
CREATE TYPE "item_status" AS ENUM ('active', 'inactive', 'archived');

-- CreateEnum
CREATE TYPE "tax_category" AS ENUM ('gravado', 'exonerado', 'inafecto');

-- CreateEnum
CREATE TYPE "tracking_type" AS ENUM ('none', 'lot', 'serial');

-- CreateEnum
CREATE TYPE "supplier_status" AS ENUM ('prospect', 'active', 'blocked', 'inactive');

-- CreateEnum
CREATE TYPE "supplier_kind" AS ENUM ('goods', 'services', 'import', 'individual', 'non_domiciled');

-- CreateEnum
CREATE TYPE "party_document_type" AS ENUM ('ruc', 'dni', 'ce', 'passport', 'foreign_tax_id');

-- CreateEnum
CREATE TYPE "bank_account_kind" AS ENUM ('regular', 'detraction');

-- CreateEnum
CREATE TYPE "verification_status" AS ENUM ('pending', 'verified', 'rejected');

-- CreateEnum
CREATE TYPE "purchase_order_status" AS ENUM ('draft', 'pending_approval', 'approved', 'sent', 'partially_received', 'received', 'closed', 'closed_short', 'cancelled');

-- CreateEnum
CREATE TYPE "purchase_kind" AS ENUM ('goods', 'services');

-- CreateEnum
CREATE TYPE "document_status" AS ENUM ('draft', 'posted', 'cancelled');

-- CreateEnum
CREATE TYPE "customer_kind" AS ENUM ('b2c', 'b2b');

-- CreateEnum
CREATE TYPE "customer_status" AS ENUM ('active', 'credit_hold', 'blocked', 'anonymized');

-- CreateEnum
CREATE TYPE "quote_status" AS ENUM ('draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'expired');

-- CreateEnum
CREATE TYPE "sales_channel" AS ENUM ('ecommerce', 'b2b', 'marketplace', 'pos');

-- CreateEnum
CREATE TYPE "sales_order_status" AS ENUM ('draft', 'pending_approval', 'credit_hold', 'approved', 'in_fulfillment', 'partially_shipped', 'shipped', 'invoiced', 'closed', 'cancelled', 'rejected');

-- CreateEnum
CREATE TYPE "invoice_kind" AS ENUM ('boleta', 'factura');

-- CreateEnum
CREATE TYPE "shipment_status" AS ENUM ('pending', 'picking', 'packed', 'dispatched', 'in_transit', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_sender', 'cancelled');

-- CreateEnum
CREATE TYPE "tax_regime" AS ENUM ('rmt', 'general', 'rer', 'nrus');

-- CreateEnum
CREATE TYPE "accounting_framework" AS ENUM ('niif_full', 'niif_pymes');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('invited', 'active', 'suspended', 'deactivated');

-- CreateEnum
CREATE TYPE "signing_key_status" AS ENUM ('active', 'retiring', 'retired');

-- CreateEnum
CREATE TYPE "approval_status" AS ENUM ('pending', 'approved', 'rejected', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "approval_decision_value" AS ENUM ('approved', 'rejected');

-- CreateEnum
CREATE TYPE "company_bank_account_kind" AS ENUM ('current', 'savings', 'detraction');

-- CreateEnum
CREATE TYPE "payment_batch_status" AS ENUM ('draft', 'pending_approval', 'approved', 'executing', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "outgoing_payment_status" AS ENUM ('draft', 'approved', 'sent', 'confirmed', 'failed', 'voided');

-- CreateEnum
CREATE TYPE "payment_medium" AS ENUM ('transfer', 'deposit', 'check', 'cash', 'detraction_deposit', 'card', 'other');

-- CreateEnum
CREATE TYPE "statement_line_status" AS ENUM ('unreconciled', 'reconciled', 'ignored');

-- CreateEnum
CREATE TYPE "settlement_status" AS ENUM ('imported', 'matched', 'deposited', 'exception');

-- CreateTable
CREATE TABLE "fiscal_years" (
    "year" INTEGER NOT NULL,
    "status" "fiscal_year_status" NOT NULL DEFAULT 'open',
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(6),

    CONSTRAINT "fiscal_years_pkey" PRIMARY KEY ("year")
);

-- CreateTable
CREATE TABLE "accounting_periods" (
    "id" UUID NOT NULL,
    "fiscal_year" INTEGER NOT NULL,
    "month" SMALLINT NOT NULL,
    "status" "period_status" NOT NULL DEFAULT 'open',
    "tax_status" VARCHAR(10) NOT NULL DEFAULT 'open',
    "closed_at" TIMESTAMPTZ(6),
    "closed_by_user_id" UUID,
    "reopened_at" TIMESTAMPTZ(6),

    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "parent_code" VARCHAR(20),
    "level" SMALLINT NOT NULL,
    "element" SMALLINT NOT NULL,
    "nature" "account_nature" NOT NULL,
    "type" "account_type" NOT NULL,
    "is_postable" BOOLEAN NOT NULL DEFAULT false,
    "requires_third_party" BOOLEAN NOT NULL DEFAULT false,
    "requires_document" BOOLEAN NOT NULL DEFAULT false,
    "requires_cost_center" BOOLEAN NOT NULL DEFAULT false,
    "is_monetary" BOOLEAN NOT NULL DEFAULT false,
    "currency" CHAR(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "cost_centers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "parent_id" UUID,
    "destination_account_code" VARCHAR(20),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "cost_centers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "account_code" VARCHAR(20),
    "default_cost_center_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journals" (
    "code" VARCHAR(5) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sunat_book_code" VARCHAR(10),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "journals_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "journal_code" VARCHAR(5) NOT NULL,
    "entry_number" INTEGER NOT NULL,
    "cuo" VARCHAR(40) NOT NULL,
    "entry_date" DATE NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "status" "journal_entry_status" NOT NULL DEFAULT 'draft',
    "is_automatic" BOOLEAN NOT NULL DEFAULT false,
    "source_type" VARCHAR(40),
    "source_id" UUID,
    "posting_rule_id" UUID,
    "reversal_of_id" UUID,
    "approval_request_id" UUID,
    "total_debit_cents" BIGINT NOT NULL DEFAULT 0,
    "total_credit_cents" BIGINT NOT NULL DEFAULT 0,
    "created_by_user_id" UUID,
    "posted_by_user_id" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entry_lines" (
    "id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "account_code" VARCHAR(20) NOT NULL,
    "debit_cents" BIGINT NOT NULL DEFAULT 0,
    "credit_cents" BIGINT NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "foreign_amount_cents" BIGINT,
    "exchange_rate" DECIMAL(12,6),
    "third_party_doc_type" VARCHAR(2),
    "third_party_doc_number" VARCHAR(20),
    "third_party_name" VARCHAR(200),
    "document_type_code" VARCHAR(2),
    "document_series" VARCHAR(20),
    "document_number" VARCHAR(20),
    "document_date" DATE,
    "due_date" DATE,
    "cost_center_id" UUID,
    "description" VARCHAR(250),

    CONSTRAINT "journal_entry_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posting_rules" (
    "id" UUID NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "journal_code" VARCHAR(5) NOT NULL,
    "description_template" VARCHAR(250),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "posting_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posting_rule_lines" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "side" "account_nature" NOT NULL,
    "account_code" VARCHAR(20),
    "determination_key" VARCHAR(60),
    "amount_source" VARCHAR(80) NOT NULL,
    "conditions" JSONB,
    "cost_center_source" VARCHAR(80),
    "third_party_source" VARCHAR(80),

    CONSTRAINT "posting_rule_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_determinations" (
    "id" UUID NOT NULL,
    "key" VARCHAR(60) NOT NULL,
    "dimensions" JSONB NOT NULL DEFAULT '{}',
    "account_code" VARCHAR(20) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,

    CONSTRAINT "account_determinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fixed_asset_categories" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "asset_account_code" VARCHAR(20) NOT NULL,
    "depreciation_expense_account" VARCHAR(20) NOT NULL,
    "accumulated_depreciation_account" VARCHAR(20) NOT NULL,
    "useful_life_months" SMALLINT NOT NULL,
    "tax_max_rate_percent" DECIMAL(7,4) NOT NULL,

    CONSTRAINT "fixed_asset_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fixed_assets" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "category_id" UUID NOT NULL,
    "location" VARCHAR(120),
    "custodian_user_id" UUID,
    "acquisition_date" DATE NOT NULL,
    "in_service_date" DATE NOT NULL,
    "cost_cents" BIGINT NOT NULL,
    "residual_value_cents" BIGINT NOT NULL DEFAULT 0,
    "useful_life_months" SMALLINT NOT NULL,
    "method" VARCHAR(20) NOT NULL DEFAULT 'straight_line',
    "accumulated_depreciation_cents" BIGINT NOT NULL DEFAULT 0,
    "supplier_invoice_id" UUID,
    "status" "fixed_asset_status" NOT NULL DEFAULT 'active',
    "disposed_at" DATE,
    "disposal_reason" VARCHAR(250),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "depreciation_entries" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "journal_entry_id" UUID,

    CONSTRAINT "depreciation_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fx_revaluations" (
    "id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "account_code" VARCHAR(20) NOT NULL,
    "third_party_doc_number" VARCHAR(20),
    "currency" CHAR(3) NOT NULL,
    "foreign_balance_cents" BIGINT NOT NULL,
    "rate" DECIMAL(12,6) NOT NULL,
    "previous_pen_cents" BIGINT NOT NULL,
    "new_pen_cents" BIGINT NOT NULL,
    "difference_cents" BIGINT NOT NULL,
    "journal_entry_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fx_revaluations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_calendar" (
    "id" UUID NOT NULL,
    "obligation" VARCHAR(60) NOT NULL,
    "period_ym" CHAR(7) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "filed_at" TIMESTAMPTZ(6),

    CONSTRAINT "tax_calendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_settlements" (
    "id" UUID NOT NULL,
    "period_ym" CHAR(7) NOT NULL,
    "igv_sales_debit_cents" BIGINT NOT NULL DEFAULT 0,
    "igv_purchase_credit_cents" BIGINT NOT NULL DEFAULT 0,
    "perceptions_cents" BIGINT NOT NULL DEFAULT 0,
    "withholdings_received_cents" BIGINT NOT NULL DEFAULT 0,
    "previous_balance_cents" BIGINT NOT NULL DEFAULT 0,
    "igv_payable_cents" BIGINT NOT NULL DEFAULT 0,
    "income_tax_prepayment_cents" BIGINT NOT NULL DEFAULT 0,
    "details" JSONB NOT NULL DEFAULT '{}',
    "status" VARCHAR(10) NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_statement_lines" (
    "id" UUID NOT NULL,
    "statement" VARCHAR(20) NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "parent_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "sign" SMALLINT NOT NULL DEFAULT 1,

    CONSTRAINT "financial_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_statement_mappings" (
    "id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "account_code" VARCHAR(20) NOT NULL,
    "sign" SMALLINT NOT NULL DEFAULT 1,

    CONSTRAINT "account_statement_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "closing_checklist_items" (
    "id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "item" VARCHAR(80) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "completed_by_user_id" UUID,
    "completed_at" TIMESTAMPTZ(6),
    "notes" TEXT,

    CONSTRAINT "closing_checklist_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sire_proposals" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "period_ym" CHAR(7) NOT NULL,
    "file_id" UUID,
    "status" VARCHAR(12) NOT NULL DEFAULT 'imported',
    "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sire_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sire_proposal_lines" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "doc_type_code" VARCHAR(2) NOT NULL,
    "series" VARCHAR(20) NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "party_doc_number" VARCHAR(20) NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "data" JSONB NOT NULL,
    "match_status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "matched_entity_id" UUID,

    CONSTRAINT "sire_proposal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_series" (
    "id" UUID NOT NULL,
    "doc_type" "billing_doc_type" NOT NULL,
    "series" VARCHAR(4) NOT NULL,
    "channel" VARCHAR(20),
    "establishment_id" UUID,
    "next_number" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "invoice_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "doc_type" "billing_doc_type" NOT NULL,
    "sunat_doc_code" VARCHAR(2) NOT NULL,
    "series" VARCHAR(4) NOT NULL,
    "number" INTEGER NOT NULL,
    "issue_date" DATE NOT NULL,
    "issued_at" TIMESTAMPTZ(6),
    "customer_id" UUID,
    "customer_doc_type" "party_document_type" NOT NULL,
    "customer_doc_number" VARCHAR(20) NOT NULL,
    "customer_name" VARCHAR(200) NOT NULL,
    "customer_address" VARCHAR(250),
    "customer_email" VARCHAR(254),
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "exchange_rate" DECIMAL(12,6),
    "taxable_base_cents" BIGINT NOT NULL DEFAULT 0,
    "exempt_cents" BIGINT NOT NULL DEFAULT 0,
    "unaffected_cents" BIGINT NOT NULL DEFAULT 0,
    "free_cents" BIGINT NOT NULL DEFAULT 0,
    "igv_cents" BIGINT NOT NULL DEFAULT 0,
    "total_discount_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "payment_form" "payment_form" NOT NULL DEFAULT 'contado',
    "net_pending_cents" BIGINT,
    "sales_order_id" UUID,
    "reference_invoice_id" UUID,
    "note_reason_code" VARCHAR(2),
    "note_reason" VARCHAR(250),
    "status" "billing_doc_status" NOT NULL DEFAULT 'draft',
    "pse_provider" VARCHAR(40),
    "pse_external_id" VARCHAR(80),
    "sunat_response_code" VARCHAR(10),
    "sunat_response_message" TEXT,
    "hash_code" VARCHAR(100),
    "qr_text" TEXT,
    "pdf_file_id" UUID,
    "xml_file_id" UUID,
    "cdr_file_id" UUID,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "accepted_at" TIMESTAMPTZ(6),
    "emailed_at" TIMESTAMPTZ(6),
    "is_negotiable" BOOLEAN NOT NULL DEFAULT false,
    "conformity_status" "conformity_status",
    "conformity_at" TIMESTAMPTZ(6),
    "assigned_to_factoring" BOOLEAN NOT NULL DEFAULT false,
    "factoring_entity" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "sales_order_line_id" UUID,
    "variant_id" UUID,
    "sku" VARCHAR(60),
    "description" VARCHAR(500) NOT NULL,
    "uom_code" VARCHAR(5) NOT NULL DEFAULT 'NIU',
    "quantity" DECIMAL(18,4) NOT NULL,
    "unit_value" DECIMAL(20,6) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "taxable_base_cents" BIGINT NOT NULL,
    "igv_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "igv_affectation_code" VARCHAR(2) NOT NULL,
    "is_free" BOOLEAN NOT NULL DEFAULT false,
    "reference_unit_value" DECIMAL(20,6),

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_installments" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "installment_number" SMALLINT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,

    CONSTRAINT "invoice_installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_status_events" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "status" "billing_doc_status" NOT NULL,
    "code" VARCHAR(10),
    "message" TEXT,
    "payload" JSONB,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_status_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receivables" (
    "id" UUID NOT NULL,
    "debtor_kind" "debtor_kind" NOT NULL,
    "customer_id" UUID,
    "psp_provider" VARCHAR(30),
    "external_charge_id" VARCHAR(80),
    "invoice_id" UUID,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "total_cents" BIGINT NOT NULL,
    "withheld_cents" BIGINT NOT NULL DEFAULT 0,
    "paid_cents" BIGINT NOT NULL DEFAULT 0,
    "balance_cents" BIGINT NOT NULL,
    "status" "receivable_status" NOT NULL DEFAULT 'open',
    "due_date" DATE,
    "disputed_at" TIMESTAMPTZ(6),
    "written_off_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "receivables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receivable_installments" (
    "id" UUID NOT NULL,
    "receivable_id" UUID NOT NULL,
    "installment_number" SMALLINT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "paid_cents" BIGINT NOT NULL DEFAULT 0,
    "status" "receivable_status" NOT NULL DEFAULT 'open',

    CONSTRAINT "receivable_installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_receipts" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "customer_id" UUID,
    "company_bank_account_id" UUID,
    "bank_statement_line_id" UUID,
    "medium" "payment_medium" NOT NULL DEFAULT 'transfer',
    "operation_number" VARCHAR(40),
    "receipt_date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "amount_cents" BIGINT NOT NULL,
    "applied_cents" BIGINT NOT NULL DEFAULT 0,
    "exchange_rate" DECIMAL(12,6),
    "is_advance" BOOLEAN NOT NULL DEFAULT false,
    "status" "customer_receipt_status" NOT NULL DEFAULT 'unidentified',
    "notes" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipt_applications" (
    "id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "receivable_installment_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "fx_difference_cents" BIGINT NOT NULL DEFAULT 0,
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receipt_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withholdings_received" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "receivable_id" UUID,
    "certificate_series" VARCHAR(4) NOT NULL,
    "certificate_number" VARCHAR(10) NOT NULL,
    "issue_date" DATE NOT NULL,
    "rate_percent" DECIMAL(7,4) NOT NULL,
    "base_cents" BIGINT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "tax_period" CHAR(7) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withholdings_received_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detraction_deposits_received" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "receivable_id" UUID,
    "certificate_number" VARCHAR(30) NOT NULL,
    "deposit_date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "detraction_deposits_received_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dunning_policies" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dunning_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dunning_steps" (
    "id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "offset_days" SMALLINT NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "template_code" VARCHAR(80),
    "blocks_credit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "dunning_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_actions" (
    "id" UUID NOT NULL,
    "receivable_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "contact_name" VARCHAR(160),
    "result" TEXT,
    "promise_date" DATE,
    "promise_amount_cents" BIGINT,
    "performed_by_user_id" UUID,
    "performed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_agreements" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "installments" JSONB NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'active',
    "approved_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "write_offs" (
    "id" UUID NOT NULL,
    "receivable_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "approval_request_id" UUID,
    "support_file_id" UUID,
    "written_off_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bad_debt_provisions" (
    "id" UUID NOT NULL,
    "receivable_id" UUID NOT NULL,
    "period_ym" CHAR(7) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "method" VARCHAR(12) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bad_debt_provisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaint_cases" (
    "id" UUID NOT NULL,
    "external_complaint_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "consumer_name" VARCHAR(200) NOT NULL,
    "consumer_email" VARCHAR(254) NOT NULL,
    "amount_claimed_cents" BIGINT,
    "detail" TEXT NOT NULL,
    "filed_at" TIMESTAMPTZ(6) NOT NULL,
    "due_at" DATE NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "assigned_to_user_id" UUID,
    "response" TEXT,
    "responded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaint_actions" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "note" TEXT NOT NULL,
    "performed_by_user_id" UUID NOT NULL,
    "performed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_actions_pkey" PRIMARY KEY ("id")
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
    "uploaded_by_id" UUID,
    "retention_until" DATE,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" UUID NOT NULL,
    "entity" VARCHAR(60) NOT NULL,
    "mode" "import_mode" NOT NULL DEFAULT 'dry_run',
    "status" "import_status" NOT NULL DEFAULT 'uploaded',
    "file_id" UUID,
    "options" JSONB,
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "ok_rows" INTEGER NOT NULL DEFAULT 0,
    "error_rows" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_job_rows" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "data" JSONB NOT NULL,
    "errors" JSONB,
    "created_entity_type" VARCHAR(60),
    "created_entity_id" UUID,

    CONSTRAINT "import_job_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_tasks" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "role_code" VARCHAR(40),
    "type" VARCHAR(60) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "entity_type" VARCHAR(60),
    "entity_id" VARCHAR(80),
    "priority" SMALLINT NOT NULL DEFAULT 0,
    "due_at" TIMESTAMPTZ(6),
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "staff_tasks_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "exchange_rates" (
    "date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "buy" DECIMAL(12,6) NOT NULL,
    "sell" DECIMAL(12,6) NOT NULL,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("date","currency","source")
);

-- CreateTable
CREATE TABLE "sequence_counters" (
    "key" VARCHAR(80) NOT NULL,
    "prefix" VARCHAR(12),
    "last_value" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sequence_counters_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" "warehouse_kind" NOT NULL DEFAULT 'central',
    "establishment_id" UUID,
    "ubigeo_code" CHAR(6),
    "address" VARCHAR(250),
    "sells_online" BOOLEAN NOT NULL DEFAULT true,
    "online_buffer_units" INTEGER NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "locations" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120),
    "kind" "location_kind" NOT NULL DEFAULT 'storage',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lots" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "lot_number" VARCHAR(60) NOT NULL,
    "manufactured_at" DATE,
    "expires_at" DATE,
    "supplier_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "serial_numbers" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "serial" VARCHAR(80) NOT NULL,
    "status" "serial_status" NOT NULL DEFAULT 'in_stock',
    "location_id" UUID,
    "lot_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "serial_numbers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "lot_id" UUID,
    "status" "stock_status" NOT NULL DEFAULT 'available',
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_stocks" (
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "on_hand" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "blocked" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "incoming" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "in_transit" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "warehouse_stocks_pkey" PRIMARY KEY ("variant_id","warehouse_id")
);

-- CreateTable
CREATE TABLE "stock_summaries" (
    "variant_id" UUID NOT NULL,
    "online_available" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "network_reserved" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "version" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_summaries_pkey" PRIMARY KEY ("variant_id")
);

-- CreateTable
CREATE TABLE "stock_valuations" (
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "average_unit_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "total_value_cents" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "stock_valuations_pkey" PRIMARY KEY ("variant_id")
);

-- CreateTable
CREATE TABLE "inventory_documents" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "type" "inventory_document_type" NOT NULL,
    "status" "inventory_document_status" NOT NULL DEFAULT 'draft',
    "warehouse_id" UUID,
    "reason_code" VARCHAR(40),
    "source_type" VARCHAR(40),
    "source_id" UUID,
    "reference" VARCHAR(120),
    "notes" TEXT,
    "attachment_file_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "approval_request_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_at" TIMESTAMPTZ(6),
    "posted_by_user_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "inventory_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_document_lines" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "location_id" UUID,
    "lot_id" UUID,
    "serial_number_id" UUID,
    "from_status" "stock_status",
    "to_status" "stock_status",
    "quantity" DECIMAL(18,4) NOT NULL,
    "unit_cost" DECIMAL(20,6),
    "notes" TEXT,

    CONSTRAINT "inventory_document_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "document_line_id" UUID,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "lot_id" UUID,
    "serial_number_id" UUID,
    "direction" "movement_direction" NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "from_status" "stock_status",
    "to_status" "stock_status",
    "unit_cost" DECIMAL(20,6) NOT NULL,
    "total_cost_cents" BIGINT NOT NULL,
    "balance_quantity_after" DECIMAL(18,4),
    "average_cost_after" DECIMAL(20,6),
    "sunat_operation_type" VARCHAR(2),
    "source_doc_type_code" VARCHAR(2),
    "source_doc_series" VARCHAR(20),
    "source_doc_number" VARCHAR(20),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_reservations" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID,
    "quantity" DECIMAL(18,4) NOT NULL,
    "status" "reservation_status" NOT NULL DEFAULT 'soft',
    "channel" VARCHAR(20) NOT NULL DEFAULT 'ecommerce',
    "external_order_id" VARCHAR(80) NOT NULL,
    "external_order_line_id" VARCHAR(80) NOT NULL,
    "sales_order_line_id" UUID,
    "expires_at" TIMESTAMPTZ(6),
    "confirmed_at" TIMESTAMPTZ(6),
    "allocated_at" TIMESTAMPTZ(6),
    "consumed_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),
    "release_reason" VARCHAR(60),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_orders" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "from_warehouse_id" UUID NOT NULL,
    "to_warehouse_id" UUID NOT NULL,
    "status" "transfer_status" NOT NULL DEFAULT 'draft',
    "remission_guide_series" VARCHAR(4),
    "remission_guide_number" VARCHAR(10),
    "notes" TEXT,
    "requested_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "shipped_at" TIMESTAMPTZ(6),
    "received_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "transfer_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_order_lines" (
    "id" UUID NOT NULL,
    "transfer_order_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "lot_id" UUID,
    "quantity_requested" DECIMAL(18,4) NOT NULL,
    "quantity_shipped" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "quantity_received" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "notes" TEXT,

    CONSTRAINT "transfer_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "is_blind" BOOLEAN NOT NULL DEFAULT true,
    "status" "count_status" NOT NULL DEFAULT 'planned',
    "snapshot_at" TIMESTAMPTZ(6),
    "started_at" TIMESTAMPTZ(6),
    "approved_at" TIMESTAMPTZ(6),
    "approved_by_user_id" UUID,
    "adjustment_document_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_count_lines" (
    "id" UUID NOT NULL,
    "stock_count_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "lot_id" UUID,
    "expected_quantity" DECIMAL(18,4) NOT NULL,
    "counted_quantity" DECIMAL(18,4),
    "recount_quantity" DECIMAL(18,4),
    "counted_by_user_id" UUID,
    "recounted_by_user_id" UUID,
    "status" VARCHAR(12) NOT NULL DEFAULT 'pending',

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_policies" (
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "min_quantity" DECIMAL(18,4),
    "max_quantity" DECIMAL(18,4),
    "reorder_point" DECIMAL(18,4),
    "safety_stock" DECIMAL(18,4),
    "lead_time_days" SMALLINT,
    "abc_class" CHAR(1),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_policies_pkey" PRIMARY KEY ("variant_id","warehouse_id")
);

-- CreateTable
CREATE TABLE "sourcing_rules" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "strategy" VARCHAR(40) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "sourcing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_invoices" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "doc_type" "supplier_doc_type" NOT NULL,
    "sunat_doc_code" VARCHAR(2) NOT NULL,
    "series" VARCHAR(20) NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "issue_date" DATE NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "exchange_rate" DECIMAL(12,6),
    "taxable_base_cents" BIGINT NOT NULL DEFAULT 0,
    "igv_cents" BIGINT NOT NULL DEFAULT 0,
    "non_taxable_cents" BIGINT NOT NULL DEFAULT 0,
    "isc_cents" BIGINT NOT NULL DEFAULT 0,
    "icbper_cents" BIGINT NOT NULL DEFAULT 0,
    "other_taxes_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "payment_form" "payment_form" NOT NULL DEFAULT 'contado',
    "net_pending_cents" BIGINT,
    "tax_period" CHAR(7),
    "gives_tax_credit" BOOLEAN NOT NULL DEFAULT true,
    "sunat_validation_status" VARCHAR(30),
    "sunat_validated_at" TIMESTAMPTZ(6),
    "match_status" "match_status" NOT NULL DEFAULT 'pending',
    "status" "supplier_invoice_status" NOT NULL DEFAULT 'draft',
    "is_negotiable" BOOLEAN NOT NULL DEFAULT false,
    "conformity_status" "conformity_status",
    "disconformity_at" TIMESTAMPTZ(6),
    "disconformity_reason" TEXT,
    "assigned_to_factoring" BOOLEAN NOT NULL DEFAULT false,
    "factoring_entity" VARCHAR(200),
    "reference_invoice_id" UUID,
    "purchase_order_id" UUID,
    "expense_category_id" UUID,
    "cost_center_id" UUID,
    "notes" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "supplier_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_invoice_lines" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "variant_id" UUID,
    "purchase_order_line_id" UUID,
    "goods_receipt_line_id" UUID,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "taxable_base_cents" BIGINT NOT NULL,
    "igv_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "igv_affectation_code" VARCHAR(2),
    "expense_category_id" UUID,
    "cost_center_id" UUID,

    CONSTRAINT "supplier_invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_invoice_files" (
    "invoice_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,

    CONSTRAINT "supplier_invoice_files_pkey" PRIMARY KEY ("invoice_id","file_id")
);

-- CreateTable
CREATE TABLE "invoice_matches" (
    "id" UUID NOT NULL,
    "invoice_line_id" UUID NOT NULL,
    "result" VARCHAR(20) NOT NULL,
    "price_difference_cents" BIGINT,
    "quantity_difference" DECIMAL(18,4),
    "resolution" TEXT,
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payables" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "supplier_invoice_id" UUID,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "total_cents" BIGINT NOT NULL,
    "net_to_pay_cents" BIGINT NOT NULL,
    "paid_cents" BIGINT NOT NULL DEFAULT 0,
    "status" "payable_status" NOT NULL DEFAULT 'open',
    "hold_reason" VARCHAR(250),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payable_installments" (
    "id" UUID NOT NULL,
    "payable_id" UUID NOT NULL,
    "installment_number" SMALLINT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "paid_cents" BIGINT NOT NULL DEFAULT 0,
    "status" "payable_status" NOT NULL DEFAULT 'open',

    CONSTRAINT "payable_installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_advances" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_order_id" UUID,
    "payment_id" UUID,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "amount_cents" BIGINT NOT NULL,
    "applied_cents" BIGINT NOT NULL DEFAULT 0,
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_advances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advance_applications" (
    "id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "payable_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advance_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detraction_types" (
    "id" UUID NOT NULL,
    "sunat_code" VARCHAR(3) NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "rate_percent" DECIMAL(7,4) NOT NULL,
    "minimum_amount_cents" BIGINT NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,

    CONSTRAINT "detraction_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detractions" (
    "id" UUID NOT NULL,
    "supplier_invoice_id" UUID NOT NULL,
    "detraction_type_id" UUID NOT NULL,
    "base_amount_cents" BIGINT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "due_date" DATE NOT NULL,
    "status" "detraction_status" NOT NULL DEFAULT 'pending',
    "deposited_at" DATE,
    "certificate_number" VARCHAR(30),
    "deposit_account" VARCHAR(30),
    "payment_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "detractions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perceptions" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "supplier_invoice_id" UUID,
    "certificate_series" VARCHAR(4),
    "certificate_number" VARCHAR(10),
    "rate_percent" DECIMAL(7,4) NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "tax_period" CHAR(7) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withholdings" (
    "id" UUID NOT NULL,
    "kind" "withholding_kind" NOT NULL,
    "supplier_id" UUID NOT NULL,
    "supplier_invoice_id" UUID,
    "rate_percent" DECIMAL(7,4) NOT NULL,
    "base_cents" BIGINT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "certificate_series" VARCHAR(4),
    "certificate_number" VARCHAR(10),
    "tax_period" CHAR(7) NOT NULL,
    "paid_to_sunat_at" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withholdings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units_of_measure" (
    "code" VARCHAR(5) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "symbol" VARCHAR(10),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "units_of_measure_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "product_categories" (
    "id" UUID NOT NULL,
    "parent_id" UUID,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "product_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40),
    "name" VARCHAR(200) NOT NULL,
    "kind" "product_kind" NOT NULL DEFAULT 'simple',
    "category_id" UUID,
    "brand_id" UUID,
    "description" TEXT,
    "warranty_months" SMALLINT,
    "warranty_provider" VARCHAR(20),
    "status" "item_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variants" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "sku" VARCHAR(60) NOT NULL,
    "barcode" VARCHAR(32),
    "name" VARCHAR(200) NOT NULL,
    "option_values" JSONB NOT NULL DEFAULT '{}',
    "base_uom_code" VARCHAR(5) NOT NULL DEFAULT 'NIU',
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',
    "igv_affectation_code" VARCHAR(2) NOT NULL DEFAULT '10',
    "is_sellable" BOOLEAN NOT NULL DEFAULT true,
    "is_purchasable" BOOLEAN NOT NULL DEFAULT true,
    "is_stockable" BOOLEAN NOT NULL DEFAULT true,
    "tracking_type" "tracking_type" NOT NULL DEFAULT 'none',
    "has_expiry" BOOLEAN NOT NULL DEFAULT false,
    "shelf_life_days" INTEGER,
    "min_shelf_life_days_on_ship" INTEGER,
    "weight_grams" INTEGER,
    "length_mm" INTEGER,
    "width_mm" INTEGER,
    "height_mm" INTEGER,
    "sunat_existence_type" VARCHAR(2) NOT NULL DEFAULT '01',
    "sunat_product_code" VARCHAR(20),
    "status" "item_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uom_conversions" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "from_uom" VARCHAR(5) NOT NULL,
    "factor" DECIMAL(18,6) NOT NULL,

    CONSTRAINT "uom_conversions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kit_components" (
    "kit_variant_id" UUID NOT NULL,
    "component_variant_id" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "kit_components_pkey" PRIMARY KEY ("kit_variant_id","component_variant_id")
);

-- CreateTable
CREATE TABLE "price_lists" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "channel" VARCHAR(20),
    "segment_code" VARCHAR(60),
    "prices_include_tax" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_list_entries" (
    "id" UUID NOT NULL,
    "price_list_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "min_quantity" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "price_cents" BIGINT NOT NULL,
    "compare_at_price_cents" BIGINT,
    "minimum_price_cents" BIGINT,
    "valid_from" TIMESTAMPTZ(6),
    "valid_to" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_list_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_history" (
    "id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "price_list_id" UUID NOT NULL,
    "price_cents" BIGINT NOT NULL,
    "compare_at_price_cents" BIGINT,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6),
    "reason" VARCHAR(250),
    "changed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20),
    "document_type" "party_document_type" NOT NULL DEFAULT 'ruc',
    "document_number" VARCHAR(20) NOT NULL,
    "legal_name" VARCHAR(200) NOT NULL,
    "trade_name" VARCHAR(200),
    "kind" "supplier_kind" NOT NULL DEFAULT 'goods',
    "country" CHAR(2) NOT NULL DEFAULT 'PE',
    "fiscal_address" VARCHAR(250),
    "ubigeo_code" CHAR(6),
    "sunat_status" VARCHAR(30),
    "sunat_condition" VARCHAR(30),
    "sunat_checked_at" TIMESTAMPTZ(6),
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "is_perception_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_withholding_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_good_taxpayer" BOOLEAN NOT NULL DEFAULT false,
    "email" VARCHAR(254),
    "phone" VARCHAR(20),
    "website" TEXT,
    "notes" TEXT,
    "status" "supplier_status" NOT NULL DEFAULT 'prospect',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_contacts" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "role" VARCHAR(60),
    "email" VARCHAR(254),
    "phone" VARCHAR(20),
    "is_primary" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "supplier_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_bank_accounts" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "kind" "bank_account_kind" NOT NULL DEFAULT 'regular',
    "bank_name" VARCHAR(80) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "account_number" VARCHAR(30) NOT NULL,
    "cci" VARCHAR(20),
    "holder_name" VARCHAR(200) NOT NULL,
    "verification_status" "verification_status" NOT NULL DEFAULT 'pending',
    "verification_method" VARCHAR(60),
    "verified_by_user_id" UUID,
    "verified_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_products" (
    "id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "supplier_sku" VARCHAR(60),
    "purchase_uom_code" VARCHAR(5),
    "uom_factor" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(20,6),
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "min_order_quantity" DECIMAL(18,4),
    "lead_time_days" SMALLINT,
    "is_preferred" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "warehouse_id" UUID,
    "kind" "purchase_kind" NOT NULL DEFAULT 'goods',
    "status" "purchase_order_status" NOT NULL DEFAULT 'draft',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "exchange_rate" DECIMAL(12,6),
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "expected_at" DATE,
    "incoterm" VARCHAR(10),
    "delivery_address" VARCHAR(250),
    "subtotal_cents" BIGINT NOT NULL DEFAULT 0,
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL DEFAULT 0,
    "notes" TEXT,
    "approval_request_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "variant_id" UUID,
    "description" VARCHAR(250) NOT NULL,
    "purchase_uom_code" VARCHAR(5),
    "uom_factor" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "quantity" DECIMAL(18,4) NOT NULL,
    "quantity_received" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "quantity_invoiced" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "discount_percent" DECIMAL(7,4),
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',
    "line_total_cents" BIGINT NOT NULL,
    "expected_at" DATE,

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_revisions" (
    "id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "purchase_order_id" UUID,
    "supplier_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" "document_status" NOT NULL DEFAULT 'draft',
    "supplier_guide_series" VARCHAR(4),
    "supplier_guide_number" VARCHAR(10),
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by_user_id" UUID,
    "inventory_document_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL,
    "goods_receipt_id" UUID NOT NULL,
    "purchase_order_line_id" UUID,
    "variant_id" UUID NOT NULL,
    "lot_number" VARCHAR(60),
    "expires_at" DATE,
    "quantity_received" DECIMAL(18,4) NOT NULL,
    "quantity_accepted" DECIMAL(18,4) NOT NULL,
    "quantity_rejected" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rejection_reason" VARCHAR(250),
    "unit_cost" DECIMAL(20,6) NOT NULL,

    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_acceptances" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "purchase_order_line_id" UUID,
    "description" TEXT NOT NULL,
    "accepted_quantity" DECIMAL(18,4),
    "accepted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_by_user_id" UUID NOT NULL,
    "file_id" UUID,
    "notes" TEXT,

    CONSTRAINT "service_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_returns" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "goods_receipt_id" UUID,
    "warehouse_id" UUID NOT NULL,
    "status" "document_status" NOT NULL DEFAULT 'draft',
    "reason" VARCHAR(250) NOT NULL,
    "expects_credit_note" BOOLEAN NOT NULL DEFAULT true,
    "credit_note_invoice_id" UUID,
    "inventory_document_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_return_lines" (
    "id" UUID NOT NULL,
    "supplier_return_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "lot_id" UUID,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unit_cost" DECIMAL(20,6) NOT NULL,

    CONSTRAINT "supplier_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "kind" "customer_kind" NOT NULL DEFAULT 'b2c',
    "document_type" "party_document_type" NOT NULL,
    "document_number" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "trade_name" VARCHAR(200),
    "fiscal_address" VARCHAR(250),
    "ubigeo_code" CHAR(6),
    "email" VARCHAR(254),
    "phone" VARCHAR(20),
    "is_withholding_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_good_taxpayer" BOOLEAN NOT NULL DEFAULT false,
    "sunat_status" VARCHAR(30),
    "price_list_id" UUID,
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "sales_rep_user_id" UUID,
    "ecommerce_customer_id" UUID,
    "status" "customer_status" NOT NULL DEFAULT 'active',
    "anonymized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_contacts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "role" VARCHAR(60),
    "email" VARCHAR(254),
    "phone" VARCHAR(20),
    "is_primary" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "customer_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_profiles" (
    "customer_id" UUID NOT NULL,
    "credit_limit_cents" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "terms_days" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'active',
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "review_at" DATE,
    "notes" TEXT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credit_profiles_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "quotes" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "customer_id" UUID NOT NULL,
    "price_list_id" UUID,
    "status" "quote_status" NOT NULL DEFAULT 'draft',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "valid_until" DATE NOT NULL,
    "subtotal_cents" BIGINT NOT NULL DEFAULT 0,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL DEFAULT 0,
    "terms" TEXT,
    "sales_rep_user_id" UUID,
    "approval_request_id" UUID,
    "converted_sales_order_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote_lines" (
    "id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "variant_id" UUID NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "list_unit_price_cents" BIGINT NOT NULL,
    "discount_percent" DECIMAL(7,4),
    "unit_price_cents" BIGINT NOT NULL,
    "total_cents" BIGINT NOT NULL,
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',

    CONSTRAINT "quote_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_orders" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "channel" "sales_channel" NOT NULL,
    "external_reference" VARCHAR(80),
    "customer_id" UUID,
    "status" "sales_order_status" NOT NULL DEFAULT 'draft',
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "warehouse_id" UUID,
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "invoice_kind" "invoice_kind" NOT NULL DEFAULT 'boleta',
    "ship_to_address" JSONB,
    "invoice_data" JSONB,
    "items_subtotal_cents" BIGINT NOT NULL DEFAULT 0,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "shipping_cents" BIGINT NOT NULL DEFAULT 0,
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL DEFAULT 0,
    "sales_rep_user_id" UUID,
    "approval_request_id" UUID,
    "placed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" VARCHAR(250),
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_lines" (
    "id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "external_line_id" VARCHAR(80),
    "variant_id" UUID NOT NULL,
    "sku" VARCHAR(60) NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "quantity_shipped" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "quantity_invoiced" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "quantity_returned" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "unit_price_cents" BIGINT NOT NULL,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "total_cents" BIGINT NOT NULL,
    "tax_category" "tax_category" NOT NULL DEFAULT 'gravado',
    "tax_cents" BIGINT NOT NULL DEFAULT 0,
    "is_gift" BOOLEAN NOT NULL DEFAULT false,
    "reference_unit_price_cents" BIGINT,
    "unit_cost_at_sale" DECIMAL(20,6),
    "adjustments" JSONB,

    CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carriers" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "integration_type" VARCHAR(10) NOT NULL DEFAULT 'manual',
    "settings" JSONB,
    "tracking_url_template" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "carriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "carrier_id" UUID,
    "status" "shipment_status" NOT NULL DEFAULT 'pending',
    "tracking_number" VARCHAR(80),
    "tracking_url" TEXT,
    "label_file_id" UUID,
    "remission_guide_series" VARCHAR(4),
    "remission_guide_number" VARCHAR(10),
    "packages" SMALLINT NOT NULL DEFAULT 1,
    "weight_grams" INTEGER,
    "carrier_cost_cents" BIGINT,
    "estimated_from" DATE,
    "estimated_to" DATE,
    "dispatched_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "delivery_proof" JSONB,
    "inventory_document_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_items" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "sales_order_line_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "lot_id" UUID,
    "serial_number_id" UUID,
    "quantity" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "shipment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_events" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "status" "shipment_status" NOT NULL,
    "description" VARCHAR(250),
    "location" VARCHAR(120),
    "source" VARCHAR(10) NOT NULL DEFAULT 'manual',
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_receipts" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "external_return_id" VARCHAR(80) NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'awaiting',
    "received_at" TIMESTAMPTZ(6),
    "inspected_at" TIMESTAMPTZ(6),
    "inspected_by_user_id" UUID,
    "approved_refund_cents" BIGINT,
    "inventory_document_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_receipt_items" (
    "id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "sales_order_line_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "condition" VARCHAR(12),
    "destination" VARCHAR(12),
    "unit_cost" DECIMAL(20,6),
    "notes" TEXT,

    CONSTRAINT "return_receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "ruc" CHAR(11) NOT NULL,
    "legal_name" VARCHAR(200) NOT NULL,
    "trade_name" VARCHAR(200),
    "fiscal_address" VARCHAR(250) NOT NULL,
    "ubigeo_code" CHAR(6),
    "tax_regime" "tax_regime",
    "accounting_framework" "accounting_framework",
    "functional_currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "is_withholding_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_perception_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_good_taxpayer" BOOLEAN NOT NULL DEFAULT false,
    "email" VARCHAR(254),
    "phone" VARCHAR(20),
    "website" TEXT,
    "logo_file_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "establishments" (
    "id" UUID NOT NULL,
    "sunat_code" VARCHAR(4) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "address" VARCHAR(250) NOT NULL,
    "ubigeo_code" CHAR(6) NOT NULL,
    "is_fiscal_address" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "establishments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_parameters" (
    "id" UUID NOT NULL,
    "key" VARCHAR(60) NOT NULL,
    "value" DECIMAL(20,6),
    "value_json" JSONB,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "notes" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_parameters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_policies" (
    "id" UUID NOT NULL,
    "key" VARCHAR(60) NOT NULL,
    "value" JSONB NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "notes" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "full_name" VARCHAR(160) NOT NULL,
    "password_hash" TEXT,
    "status" "user_status" NOT NULL DEFAULT 'invited',
    "totp_secret_encrypted" TEXT,
    "totp_enabled_at" TIMESTAMPTZ(6),
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "code" VARCHAR(80) NOT NULL,
    "system" VARCHAR(20) NOT NULL,
    "description" TEXT,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_code" VARCHAR(80) NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_code")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "assigned_by_user_id" UUID,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "user_refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "family_id" UUID NOT NULL,
    "parent_id" UUID,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" VARCHAR(60),
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_login_attempts" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "user_id" UUID,
    "succeeded" BOOLEAN NOT NULL,
    "reason" VARCHAR(60),
    "ip" VARCHAR(64),
    "user_agent" TEXT,
    "attempted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_login_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signing_keys" (
    "kid" VARCHAR(60) NOT NULL,
    "algorithm" VARCHAR(10) NOT NULL,
    "public_key_jwk" JSONB NOT NULL,
    "private_key_encrypted" TEXT NOT NULL,
    "status" "signing_key_status" NOT NULL DEFAULT 'active',
    "activated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signing_keys_pkey" PRIMARY KEY ("kid")
);

-- CreateTable
CREATE TABLE "approval_policies" (
    "id" UUID NOT NULL,
    "document_type" VARCHAR(60) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "levels" JSONB NOT NULL,
    "requires2fa" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" DATE,
    "valid_to" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "policy_id" UUID,
    "system" VARCHAR(20) NOT NULL,
    "document_type" VARCHAR(60) NOT NULL,
    "document_id" VARCHAR(80) NOT NULL,
    "document_version" INTEGER,
    "summary" JSONB NOT NULL,
    "amount_cents" BIGINT,
    "currency" CHAR(3),
    "requested_by_user_id" UUID NOT NULL,
    "status" "approval_status" NOT NULL DEFAULT 'pending',
    "current_level" SMALLINT NOT NULL DEFAULT 1,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "level" SMALLINT NOT NULL,
    "decided_by_user_id" UUID NOT NULL,
    "decision" "approval_decision_value" NOT NULL,
    "comment" TEXT,
    "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_bank_accounts" (
    "id" UUID NOT NULL,
    "bank_name" VARCHAR(80) NOT NULL,
    "kind" "company_bank_account_kind" NOT NULL DEFAULT 'current',
    "currency" CHAR(3) NOT NULL,
    "account_number" VARCHAR(30) NOT NULL,
    "cci" VARCHAR(20),
    "accounting_account" VARCHAR(20),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_batches" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "status" "payment_batch_status" NOT NULL DEFAULT 'draft',
    "scheduled_date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "total_cents" BIGINT NOT NULL DEFAULT 0,
    "approval_request_id" UUID,
    "prepared_by_user_id" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(6),
    "executed_at" TIMESTAMPTZ(6),
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "batch_id" UUID,
    "supplier_id" UUID NOT NULL,
    "company_bank_account_id" UUID NOT NULL,
    "supplier_bank_account_id" UUID,
    "medium" "payment_medium" NOT NULL DEFAULT 'transfer',
    "operation_number" VARCHAR(40),
    "payment_date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "amount_cents" BIGINT NOT NULL,
    "exchange_rate" DECIMAL(12,6),
    "bank_fee_cents" BIGINT NOT NULL DEFAULT 0,
    "status" "outgoing_payment_status" NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "payable_installment_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "fx_difference_cents" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statements" (
    "id" UUID NOT NULL,
    "company_bank_account_id" UUID NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "opening_balance_cents" BIGINT NOT NULL,
    "closing_balance_cents" BIGINT NOT NULL,
    "file_id" UUID,
    "imported_by_user_id" UUID NOT NULL,
    "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_lines" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "line_date" DATE NOT NULL,
    "description" VARCHAR(250) NOT NULL,
    "reference" VARCHAR(80),
    "amount_cents" BIGINT NOT NULL,
    "balance_cents" BIGINT,
    "external_id" VARCHAR(80),
    "status" "statement_line_status" NOT NULL DEFAULT 'unreconciled',

    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_reconciliations" (
    "id" UUID NOT NULL,
    "statement_line_id" UUID NOT NULL,
    "match_type" VARCHAR(30) NOT NULL,
    "matched_entity_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "reconciled_by_user_id" UUID,
    "reconciled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "psp_settlements" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "external_id" VARCHAR(80) NOT NULL,
    "settlement_date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'PEN',
    "gross_cents" BIGINT NOT NULL,
    "fees_cents" BIGINT NOT NULL DEFAULT 0,
    "fees_tax_cents" BIGINT NOT NULL DEFAULT 0,
    "refunds_cents" BIGINT NOT NULL DEFAULT 0,
    "chargebacks_cents" BIGINT NOT NULL DEFAULT 0,
    "net_cents" BIGINT NOT NULL,
    "status" "settlement_status" NOT NULL DEFAULT 'imported',
    "bank_statement_line_id" UUID,
    "file_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "psp_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "psp_settlement_items" (
    "id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "external_charge_id" VARCHAR(80),
    "receivable_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "fee_cents" BIGINT NOT NULL DEFAULT 0,
    "matched" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "psp_settlement_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_sales_closings" (
    "date" DATE NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "summary" JSONB NOT NULL DEFAULT '{}',
    "exceptions" JSONB NOT NULL DEFAULT '[]',
    "closed_by_user_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_sales_closings_pkey" PRIMARY KEY ("date")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounting_periods_fiscal_year_month_key" ON "accounting_periods"("fiscal_year", "month");

-- CreateIndex
CREATE INDEX "accounts_parent_code_idx" ON "accounts"("parent_code");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centers_code_key" ON "cost_centers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_code_key" ON "expense_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_reversal_of_id_key" ON "journal_entries"("reversal_of_id");

-- CreateIndex
CREATE INDEX "journal_entries_source_type_source_id_idx" ON "journal_entries"("source_type", "source_id");

-- CreateIndex
CREATE INDEX "journal_entries_entry_date_idx" ON "journal_entries"("entry_date");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_period_id_journal_code_entry_number_key" ON "journal_entries"("period_id", "journal_code", "entry_number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_period_id_cuo_key" ON "journal_entries"("period_id", "cuo");

-- CreateIndex
CREATE INDEX "journal_entry_lines_account_code_idx" ON "journal_entry_lines"("account_code");

-- CreateIndex
CREATE INDEX "journal_entry_lines_third_party_doc_number_idx" ON "journal_entry_lines"("third_party_doc_number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entry_lines_entry_id_line_number_key" ON "journal_entry_lines"("entry_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "posting_rules_code_key" ON "posting_rules"("code");

-- CreateIndex
CREATE INDEX "posting_rules_event_type_is_active_idx" ON "posting_rules"("event_type", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "posting_rule_lines_rule_id_line_number_key" ON "posting_rule_lines"("rule_id", "line_number");

-- CreateIndex
CREATE INDEX "account_determinations_key_idx" ON "account_determinations"("key");

-- CreateIndex
CREATE UNIQUE INDEX "fixed_asset_categories_code_key" ON "fixed_asset_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "fixed_assets_code_key" ON "fixed_assets"("code");

-- CreateIndex
CREATE UNIQUE INDEX "depreciation_entries_asset_id_period_id_key" ON "depreciation_entries"("asset_id", "period_id");

-- CreateIndex
CREATE INDEX "fx_revaluations_period_id_idx" ON "fx_revaluations"("period_id");

-- CreateIndex
CREATE INDEX "tax_calendar_due_date_idx" ON "tax_calendar"("due_date");

-- CreateIndex
CREATE UNIQUE INDEX "tax_calendar_obligation_period_ym_key" ON "tax_calendar"("obligation", "period_ym");

-- CreateIndex
CREATE UNIQUE INDEX "tax_settlements_period_ym_key" ON "tax_settlements"("period_ym");

-- CreateIndex
CREATE UNIQUE INDEX "financial_statement_lines_statement_code_key" ON "financial_statement_lines"("statement", "code");

-- CreateIndex
CREATE UNIQUE INDEX "account_statement_mappings_line_id_account_code_key" ON "account_statement_mappings"("line_id", "account_code");

-- CreateIndex
CREATE UNIQUE INDEX "closing_checklist_items_period_id_item_key" ON "closing_checklist_items"("period_id", "item");

-- CreateIndex
CREATE UNIQUE INDEX "sire_proposals_kind_period_ym_key" ON "sire_proposals"("kind", "period_ym");

-- CreateIndex
CREATE INDEX "sire_proposal_lines_proposal_id_match_status_idx" ON "sire_proposal_lines"("proposal_id", "match_status");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_series_doc_type_series_key" ON "invoice_series"("doc_type", "series");

-- CreateIndex
CREATE INDEX "invoices_status_idx" ON "invoices"("status");

-- CreateIndex
CREATE INDEX "invoices_sales_order_id_idx" ON "invoices"("sales_order_id");

-- CreateIndex
CREATE INDEX "invoices_issue_date_idx" ON "invoices"("issue_date");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_sunat_doc_code_series_number_key" ON "invoices"("sunat_doc_code", "series", "number");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_lines_invoice_id_line_number_key" ON "invoice_lines"("invoice_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_installments_invoice_id_installment_number_key" ON "invoice_installments"("invoice_id", "installment_number");

-- CreateIndex
CREATE INDEX "invoice_status_events_invoice_id_occurred_at_idx" ON "invoice_status_events"("invoice_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "receivables_invoice_id_key" ON "receivables"("invoice_id");

-- CreateIndex
CREATE INDEX "receivables_status_due_date_idx" ON "receivables"("status", "due_date");

-- CreateIndex
CREATE INDEX "receivables_customer_id_status_idx" ON "receivables"("customer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "receivables_psp_provider_external_charge_id_key" ON "receivables"("psp_provider", "external_charge_id");

-- CreateIndex
CREATE INDEX "receivable_installments_status_due_date_idx" ON "receivable_installments"("status", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "receivable_installments_receivable_id_installment_number_key" ON "receivable_installments"("receivable_id", "installment_number");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_number_key" ON "customer_receipts"("number");

-- CreateIndex
CREATE INDEX "customer_receipts_status_idx" ON "customer_receipts"("status");

-- CreateIndex
CREATE INDEX "customer_receipts_customer_id_receipt_date_idx" ON "customer_receipts"("customer_id", "receipt_date");

-- CreateIndex
CREATE INDEX "receipt_applications_receivable_installment_id_idx" ON "receipt_applications"("receivable_installment_id");

-- CreateIndex
CREATE UNIQUE INDEX "withholdings_received_customer_id_certificate_series_certif_key" ON "withholdings_received"("customer_id", "certificate_series", "certificate_number");

-- CreateIndex
CREATE UNIQUE INDEX "dunning_policies_code_key" ON "dunning_policies"("code");

-- CreateIndex
CREATE UNIQUE INDEX "dunning_steps_policy_id_offset_days_action_key" ON "dunning_steps"("policy_id", "offset_days", "action");

-- CreateIndex
CREATE INDEX "collection_actions_receivable_id_performed_at_idx" ON "collection_actions"("receivable_id", "performed_at");

-- CreateIndex
CREATE UNIQUE INDEX "bad_debt_provisions_receivable_id_period_ym_key" ON "bad_debt_provisions"("receivable_id", "period_ym");

-- CreateIndex
CREATE UNIQUE INDEX "complaint_cases_external_complaint_id_key" ON "complaint_cases"("external_complaint_id");

-- CreateIndex
CREATE UNIQUE INDEX "complaint_cases_code_key" ON "complaint_cases"("code");

-- CreateIndex
CREATE INDEX "complaint_cases_status_due_at_idx" ON "complaint_cases"("status", "due_at");

-- CreateIndex
CREATE INDEX "complaint_actions_case_id_idx" ON "complaint_actions"("case_id");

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
CREATE INDEX "import_jobs_entity_created_at_idx" ON "import_jobs"("entity", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "import_job_rows_job_id_row_number_key" ON "import_job_rows"("job_id", "row_number");

-- CreateIndex
CREATE INDEX "staff_tasks_status_user_id_due_at_idx" ON "staff_tasks"("status", "user_id", "due_at");

-- CreateIndex
CREATE INDEX "staff_tasks_status_role_code_due_at_idx" ON "staff_tasks"("status", "role_code", "due_at");

-- CreateIndex
CREATE INDEX "ubigeos_province_code_idx" ON "ubigeos"("province_code");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_code_key" ON "warehouses"("code");

-- CreateIndex
CREATE UNIQUE INDEX "locations_warehouse_id_code_key" ON "locations"("warehouse_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "locations_one_default_per_warehouse_key" ON "locations"("warehouse_id") WHERE (is_default = true);

-- CreateIndex
CREATE INDEX "lots_expires_at_idx" ON "lots"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "lots_variant_id_lot_number_key" ON "lots"("variant_id", "lot_number");

-- CreateIndex
CREATE UNIQUE INDEX "serial_numbers_variant_id_serial_key" ON "serial_numbers"("variant_id", "serial");

-- CreateIndex
CREATE INDEX "stock_balances_variant_id_warehouse_id_idx" ON "stock_balances"("variant_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_balances_no_lot_key" ON "stock_balances"("variant_id", "location_id", "status") WHERE (lot_id IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "stock_balances_lot_key" ON "stock_balances"("variant_id", "location_id", "lot_id", "status") WHERE (lot_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_documents_number_key" ON "inventory_documents"("number");

-- CreateIndex
CREATE INDEX "inventory_documents_type_occurred_at_idx" ON "inventory_documents"("type", "occurred_at");

-- CreateIndex
CREATE INDEX "inventory_documents_source_type_source_id_idx" ON "inventory_documents"("source_type", "source_id");

-- CreateIndex
CREATE INDEX "inventory_document_lines_document_id_idx" ON "inventory_document_lines"("document_id");

-- CreateIndex
CREATE INDEX "stock_movements_variant_id_occurred_at_idx" ON "stock_movements"("variant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "stock_movements_warehouse_id_occurred_at_idx" ON "stock_movements"("warehouse_id", "occurred_at");

-- CreateIndex
CREATE INDEX "stock_movements_document_id_idx" ON "stock_movements"("document_id");

-- CreateIndex
CREATE INDEX "stock_reservations_external_order_id_idx" ON "stock_reservations"("external_order_id");

-- CreateIndex
CREATE INDEX "stock_reservations_soft_expiry_idx" ON "stock_reservations"("expires_at") WHERE (status = 'soft');

-- CreateIndex
CREATE UNIQUE INDEX "stock_reservations_channel_external_order_line_id_key" ON "stock_reservations"("channel", "external_order_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_orders_number_key" ON "transfer_orders"("number");

-- CreateIndex
CREATE INDEX "transfer_orders_status_idx" ON "transfer_orders"("status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_number_key" ON "stock_counts"("number");

-- CreateIndex
CREATE INDEX "stock_count_lines_stock_count_id_idx" ON "stock_count_lines"("stock_count_id");

-- CreateIndex
CREATE INDEX "supplier_invoices_status_match_status_idx" ON "supplier_invoices"("status", "match_status");

-- CreateIndex
CREATE INDEX "supplier_invoices_tax_period_idx" ON "supplier_invoices"("tax_period");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_invoices_supplier_id_sunat_doc_code_series_number_key" ON "supplier_invoices"("supplier_id", "sunat_doc_code", "series", "number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_invoice_lines_invoice_id_line_number_key" ON "supplier_invoice_lines"("invoice_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_matches_invoice_line_id_key" ON "invoice_matches"("invoice_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "payables_supplier_invoice_id_key" ON "payables"("supplier_invoice_id");

-- CreateIndex
CREATE INDEX "payables_supplier_id_status_idx" ON "payables"("supplier_id", "status");

-- CreateIndex
CREATE INDEX "payable_installments_status_due_date_idx" ON "payable_installments"("status", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "payable_installments_payable_id_installment_number_key" ON "payable_installments"("payable_id", "installment_number");

-- CreateIndex
CREATE UNIQUE INDEX "detraction_types_sunat_code_valid_from_key" ON "detraction_types"("sunat_code", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "detractions_supplier_invoice_id_key" ON "detractions"("supplier_invoice_id");

-- CreateIndex
CREATE INDEX "detractions_status_due_date_idx" ON "detractions"("status", "due_date");

-- CreateIndex
CREATE INDEX "perceptions_tax_period_idx" ON "perceptions"("tax_period");

-- CreateIndex
CREATE INDEX "withholdings_tax_period_idx" ON "withholdings"("tax_period");

-- CreateIndex
CREATE UNIQUE INDEX "product_categories_code_key" ON "product_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "brands_name_key" ON "brands"("name");

-- CreateIndex
CREATE UNIQUE INDEX "products_code_key" ON "products"("code");

-- CreateIndex
CREATE INDEX "products_category_id_idx" ON "products"("category_id");

-- CreateIndex
CREATE UNIQUE INDEX "variants_sku_key" ON "variants"("sku");

-- CreateIndex
CREATE INDEX "variants_product_id_idx" ON "variants"("product_id");

-- CreateIndex
CREATE INDEX "variants_barcode_idx" ON "variants"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "uom_conversions_variant_id_from_uom_key" ON "uom_conversions"("variant_id", "from_uom");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_code_key" ON "price_lists"("code");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_single_default_key" ON "price_lists"("is_default") WHERE (is_default = true);

-- CreateIndex
CREATE INDEX "price_list_entries_price_list_id_variant_id_idx" ON "price_list_entries"("price_list_id", "variant_id");

-- CreateIndex
CREATE INDEX "price_list_entries_variant_id_idx" ON "price_list_entries"("variant_id");

-- CreateIndex
CREATE INDEX "price_history_variant_id_valid_from_idx" ON "price_history"("variant_id", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_code_key" ON "suppliers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_document_type_document_number_key" ON "suppliers"("document_type", "document_number");

-- CreateIndex
CREATE INDEX "supplier_bank_accounts_supplier_id_idx" ON "supplier_bank_accounts"("supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_products_supplier_id_variant_id_key" ON "supplier_products"("supplier_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_number_key" ON "purchase_orders"("number");

-- CreateIndex
CREATE INDEX "purchase_orders_supplier_id_status_idx" ON "purchase_orders"("supplier_id", "status");

-- CreateIndex
CREATE INDEX "purchase_orders_status_expected_at_idx" ON "purchase_orders"("status", "expected_at");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_lines_purchase_order_id_line_number_key" ON "purchase_order_lines"("purchase_order_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_revisions_purchase_order_id_revision_key" ON "purchase_order_revisions"("purchase_order_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_number_key" ON "goods_receipts"("number");

-- CreateIndex
CREATE INDEX "goods_receipts_purchase_order_id_idx" ON "goods_receipts"("purchase_order_id");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_goods_receipt_id_idx" ON "goods_receipt_lines"("goods_receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_acceptances_number_key" ON "service_acceptances"("number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_number_key" ON "supplier_returns"("number");

-- CreateIndex
CREATE INDEX "customers_ecommerce_customer_id_idx" ON "customers"("ecommerce_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_document_type_document_number_key" ON "customers"("document_type", "document_number");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_number_key" ON "quotes"("number");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_converted_sales_order_id_key" ON "quotes"("converted_sales_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "quote_lines_quote_id_line_number_key" ON "quote_lines"("quote_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_number_key" ON "sales_orders"("number");

-- CreateIndex
CREATE INDEX "sales_orders_status_placed_at_idx" ON "sales_orders"("status", "placed_at");

-- CreateIndex
CREATE INDEX "sales_orders_customer_id_idx" ON "sales_orders"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_channel_external_reference_key" ON "sales_orders"("channel", "external_reference");

-- CreateIndex
CREATE UNIQUE INDEX "sales_order_lines_sales_order_id_line_number_key" ON "sales_order_lines"("sales_order_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "carriers_code_key" ON "carriers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_number_key" ON "shipments"("number");

-- CreateIndex
CREATE INDEX "shipments_sales_order_id_idx" ON "shipments"("sales_order_id");

-- CreateIndex
CREATE INDEX "shipments_status_idx" ON "shipments"("status");

-- CreateIndex
CREATE INDEX "shipments_tracking_number_idx" ON "shipments"("tracking_number");

-- CreateIndex
CREATE INDEX "shipment_events_shipment_id_occurred_at_idx" ON "shipment_events"("shipment_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "return_receipts_number_key" ON "return_receipts"("number");

-- CreateIndex
CREATE UNIQUE INDEX "return_receipts_external_return_id_key" ON "return_receipts"("external_return_id");

-- CreateIndex
CREATE UNIQUE INDEX "company_ruc_key" ON "company"("ruc");

-- CreateIndex
CREATE UNIQUE INDEX "establishments_sunat_code_key" ON "establishments"("sunat_code");

-- CreateIndex
CREATE UNIQUE INDEX "tax_parameters_key_valid_from_key" ON "tax_parameters"("key", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "business_policies_key_valid_from_key" ON "business_policies"("key", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "user_refresh_tokens_token_hash_key" ON "user_refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "user_refresh_tokens_family_id_idx" ON "user_refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "user_refresh_tokens_user_id_idx" ON "user_refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "user_login_attempts_email_attempted_at_idx" ON "user_login_attempts"("email", "attempted_at");

-- CreateIndex
CREATE INDEX "approval_policies_document_type_is_active_idx" ON "approval_policies"("document_type", "is_active");

-- CreateIndex
CREATE INDEX "approval_requests_status_document_type_idx" ON "approval_requests"("status", "document_type");

-- CreateIndex
CREATE INDEX "approval_requests_system_document_type_document_id_idx" ON "approval_requests"("system", "document_type", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_request_id_level_decided_by_user_id_key" ON "approval_decisions"("request_id", "level", "decided_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "company_bank_accounts_account_number_key" ON "company_bank_accounts"("account_number");

-- CreateIndex
CREATE UNIQUE INDEX "payment_batches_number_key" ON "payment_batches"("number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_number_key" ON "supplier_payments"("number");

-- CreateIndex
CREATE INDEX "supplier_payments_supplier_id_payment_date_idx" ON "supplier_payments"("supplier_id", "payment_date");

-- CreateIndex
CREATE INDEX "payment_allocations_payable_installment_id_idx" ON "payment_allocations"("payable_installment_id");

-- CreateIndex
CREATE INDEX "bank_statement_lines_statement_id_line_date_idx" ON "bank_statement_lines"("statement_id", "line_date");

-- CreateIndex
CREATE INDEX "bank_statement_lines_status_idx" ON "bank_statement_lines"("status");

-- CreateIndex
CREATE INDEX "bank_reconciliations_match_type_matched_entity_id_idx" ON "bank_reconciliations"("match_type", "matched_entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "psp_settlements_provider_external_id_key" ON "psp_settlements"("provider", "external_id");

-- CreateIndex
CREATE INDEX "psp_settlement_items_external_charge_id_idx" ON "psp_settlement_items"("external_charge_id");

-- AddForeignKey
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_fiscal_year_fkey" FOREIGN KEY ("fiscal_year") REFERENCES "fiscal_years"("year") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_code_fkey" FOREIGN KEY ("parent_code") REFERENCES "accounts"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_centers" ADD CONSTRAINT "cost_centers_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_centers" ADD CONSTRAINT "cost_centers_destination_account_code_fkey" FOREIGN KEY ("destination_account_code") REFERENCES "accounts"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "accounts"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_default_cost_center_id_fkey" FOREIGN KEY ("default_cost_center_id") REFERENCES "cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_journal_code_fkey" FOREIGN KEY ("journal_code") REFERENCES "journals"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posting_rule_id_fkey" FOREIGN KEY ("posting_rule_id") REFERENCES "posting_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "journal_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "accounts"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_cost_center_id_fkey" FOREIGN KEY ("cost_center_id") REFERENCES "cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posting_rules" ADD CONSTRAINT "posting_rules_journal_code_fkey" FOREIGN KEY ("journal_code") REFERENCES "journals"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posting_rule_lines" ADD CONSTRAINT "posting_rule_lines_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "posting_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posting_rule_lines" ADD CONSTRAINT "posting_rule_lines_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "accounts"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_determinations" ADD CONSTRAINT "account_determinations_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "accounts"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "fixed_asset_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_statement_lines" ADD CONSTRAINT "financial_statement_lines_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "financial_statement_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_statement_mappings" ADD CONSTRAINT "account_statement_mappings_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "financial_statement_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_statement_mappings" ADD CONSTRAINT "account_statement_mappings_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "accounts"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "closing_checklist_items" ADD CONSTRAINT "closing_checklist_items_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sire_proposal_lines" ADD CONSTRAINT "sire_proposal_lines_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "sire_proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_series" ADD CONSTRAINT "invoice_series_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_reference_invoice_id_fkey" FOREIGN KEY ("reference_invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_sales_order_line_id_fkey" FOREIGN KEY ("sales_order_line_id") REFERENCES "sales_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_uom_code_fkey" FOREIGN KEY ("uom_code") REFERENCES "units_of_measure"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_installments" ADD CONSTRAINT "invoice_installments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_status_events" ADD CONSTRAINT "invoice_status_events_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivable_installments" ADD CONSTRAINT "receivable_installments_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_company_bank_account_id_fkey" FOREIGN KEY ("company_bank_account_id") REFERENCES "company_bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_bank_statement_line_id_fkey" FOREIGN KEY ("bank_statement_line_id") REFERENCES "bank_statement_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_applications" ADD CONSTRAINT "receipt_applications_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "customer_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_applications" ADD CONSTRAINT "receipt_applications_receivable_installment_id_fkey" FOREIGN KEY ("receivable_installment_id") REFERENCES "receivable_installments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withholdings_received" ADD CONSTRAINT "withholdings_received_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withholdings_received" ADD CONSTRAINT "withholdings_received_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detraction_deposits_received" ADD CONSTRAINT "detraction_deposits_received_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detraction_deposits_received" ADD CONSTRAINT "detraction_deposits_received_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dunning_steps" ADD CONSTRAINT "dunning_steps_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "dunning_policies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_actions" ADD CONSTRAINT "collection_actions_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_actions" ADD CONSTRAINT "collection_actions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_agreements" ADD CONSTRAINT "payment_agreements_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bad_debt_provisions" ADD CONSTRAINT "bad_debt_provisions_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaint_actions" ADD CONSTRAINT "complaint_actions_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "complaint_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_job_rows" ADD CONSTRAINT "import_job_rows_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "import_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "locations" ADD CONSTRAINT "locations_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lots" ADD CONSTRAINT "lots_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lots" ADD CONSTRAINT "lots_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_stocks" ADD CONSTRAINT "warehouse_stocks_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_stocks" ADD CONSTRAINT "warehouse_stocks_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_summaries" ADD CONSTRAINT "stock_summaries_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_valuations" ADD CONSTRAINT "stock_valuations_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_documents" ADD CONSTRAINT "inventory_documents_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_document_lines" ADD CONSTRAINT "inventory_document_lines_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "inventory_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_document_lines" ADD CONSTRAINT "inventory_document_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_document_lines" ADD CONSTRAINT "inventory_document_lines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_document_lines" ADD CONSTRAINT "inventory_document_lines_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_document_lines" ADD CONSTRAINT "inventory_document_lines_serial_number_id_fkey" FOREIGN KEY ("serial_number_id") REFERENCES "serial_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_document_line_id_fkey" FOREIGN KEY ("document_line_id") REFERENCES "inventory_document_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_serial_number_id_fkey" FOREIGN KEY ("serial_number_id") REFERENCES "serial_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_sales_order_line_id_fkey" FOREIGN KEY ("sales_order_line_id") REFERENCES "sales_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_from_warehouse_id_fkey" FOREIGN KEY ("from_warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_to_warehouse_id_fkey" FOREIGN KEY ("to_warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_transfer_order_id_fkey" FOREIGN KEY ("transfer_order_id") REFERENCES "transfer_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_stock_count_id_fkey" FOREIGN KEY ("stock_count_id") REFERENCES "stock_counts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_policies" ADD CONSTRAINT "stock_policies_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_policies" ADD CONSTRAINT "stock_policies_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_reference_invoice_id_fkey" FOREIGN KEY ("reference_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_expense_category_id_fkey" FOREIGN KEY ("expense_category_id") REFERENCES "expense_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_cost_center_id_fkey" FOREIGN KEY ("cost_center_id") REFERENCES "cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_purchase_order_line_id_fkey" FOREIGN KEY ("purchase_order_line_id") REFERENCES "purchase_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_goods_receipt_line_id_fkey" FOREIGN KEY ("goods_receipt_line_id") REFERENCES "goods_receipt_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_expense_category_id_fkey" FOREIGN KEY ("expense_category_id") REFERENCES "expense_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_lines" ADD CONSTRAINT "supplier_invoice_lines_cost_center_id_fkey" FOREIGN KEY ("cost_center_id") REFERENCES "cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_invoice_files" ADD CONSTRAINT "supplier_invoice_files_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_matches" ADD CONSTRAINT "invoice_matches_invoice_line_id_fkey" FOREIGN KEY ("invoice_line_id") REFERENCES "supplier_invoice_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payables" ADD CONSTRAINT "payables_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payables" ADD CONSTRAINT "payables_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payable_installments" ADD CONSTRAINT "payable_installments_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "payables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advance_applications" ADD CONSTRAINT "advance_applications_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "supplier_advances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advance_applications" ADD CONSTRAINT "advance_applications_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detractions" ADD CONSTRAINT "detractions_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detractions" ADD CONSTRAINT "detractions_detraction_type_id_fkey" FOREIGN KEY ("detraction_type_id") REFERENCES "detraction_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detractions" ADD CONSTRAINT "detractions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perceptions" ADD CONSTRAINT "perceptions_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perceptions" ADD CONSTRAINT "perceptions_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withholdings" ADD CONSTRAINT "withholdings_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withholdings" ADD CONSTRAINT "withholdings_supplier_invoice_id_fkey" FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "product_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "product_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variants" ADD CONSTRAINT "variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variants" ADD CONSTRAINT "variants_base_uom_code_fkey" FOREIGN KEY ("base_uom_code") REFERENCES "units_of_measure"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uom_conversions" ADD CONSTRAINT "uom_conversions_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uom_conversions" ADD CONSTRAINT "uom_conversions_from_uom_fkey" FOREIGN KEY ("from_uom") REFERENCES "units_of_measure"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_components" ADD CONSTRAINT "kit_components_kit_variant_id_fkey" FOREIGN KEY ("kit_variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_components" ADD CONSTRAINT "kit_components_component_variant_id_fkey" FOREIGN KEY ("component_variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_entries" ADD CONSTRAINT "price_list_entries_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_entries" ADD CONSTRAINT "price_list_entries_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_contacts" ADD CONSTRAINT "supplier_contacts_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_bank_accounts" ADD CONSTRAINT "supplier_bank_accounts_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_products" ADD CONSTRAINT "supplier_products_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_products" ADD CONSTRAINT "supplier_products_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_purchase_order_line_id_fkey" FOREIGN KEY ("purchase_order_line_id") REFERENCES "purchase_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_acceptances" ADD CONSTRAINT "service_acceptances_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_acceptances" ADD CONSTRAINT "service_acceptances_purchase_order_line_id_fkey" FOREIGN KEY ("purchase_order_line_id") REFERENCES "purchase_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_credit_note_invoice_id_fkey" FOREIGN KEY ("credit_note_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_supplier_return_id_fkey" FOREIGN KEY ("supplier_return_id") REFERENCES "supplier_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_contacts" ADD CONSTRAINT "customer_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_profiles" ADD CONSTRAINT "customer_credit_profiles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_converted_sales_order_id_fkey" FOREIGN KEY ("converted_sales_order_id") REFERENCES "sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_sales_order_line_id_fkey" FOREIGN KEY ("sales_order_line_id") REFERENCES "sales_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_serial_number_id_fkey" FOREIGN KEY ("serial_number_id") REFERENCES "serial_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_receipts" ADD CONSTRAINT "return_receipts_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_receipts" ADD CONSTRAINT "return_receipts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_receipt_items" ADD CONSTRAINT "return_receipt_items_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "return_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_receipt_items" ADD CONSTRAINT "return_receipt_items_sales_order_line_id_fkey" FOREIGN KEY ("sales_order_line_id") REFERENCES "sales_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_receipt_items" ADD CONSTRAINT "return_receipt_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_code_fkey" FOREIGN KEY ("permission_code") REFERENCES "permissions"("code") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_refresh_tokens" ADD CONSTRAINT "user_refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "approval_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "approval_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "payment_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_company_bank_account_id_fkey" FOREIGN KEY ("company_bank_account_id") REFERENCES "company_bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_bank_account_id_fkey" FOREIGN KEY ("supplier_bank_account_id") REFERENCES "supplier_bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payable_installment_id_fkey" FOREIGN KEY ("payable_installment_id") REFERENCES "payable_installments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_company_bank_account_id_fkey" FOREIGN KEY ("company_bank_account_id") REFERENCES "company_bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "bank_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_statement_line_id_fkey" FOREIGN KEY ("statement_line_id") REFERENCES "bank_statement_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "psp_settlements" ADD CONSTRAINT "psp_settlements_bank_statement_line_id_fkey" FOREIGN KEY ("bank_statement_line_id") REFERENCES "bank_statement_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "psp_settlement_items" ADD CONSTRAINT "psp_settlement_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "psp_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "psp_settlement_items" ADD CONSTRAINT "psp_settlement_items_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "receivables"("id") ON DELETE SET NULL ON UPDATE CASCADE;

