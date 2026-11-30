CREATE TYPE "public"."issue_reason" AS ENUM('unreachable', 'cancelled_by_customer', 'wrong_address', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."settlement_status" AS ENUM('not_applicable', 'awaiting_transfer', 'partially_settled', 'settled', 'discrepancy');--> statement-breakpoint
CREATE TYPE "public"."courier_event_source" AS ENUM('api', 'webhook');--> statement-breakpoint
CREATE TYPE "public"."courier_provider" AS ENUM('zr_express');--> statement-breakpoint
CREATE TYPE "public"."courier_mapping_result" AS ENUM('applied', 'no_change', 'unmapped', 'blocked_transition', 'stale', 'unknown_value');--> statement-breakpoint
CREATE TYPE "public"."charge_settlement" AS ENUM('deducted_from_transfer', 'invoiced', 'paid_directly');--> statement-breakpoint
CREATE TYPE "public"."cost_type" AS ENUM('product', 'packaging', 'handling', 'other');--> statement-breakpoint
CREATE TYPE "public"."courier_charge_type" AS ENUM('delivery', 'return_rto', 'cod_commission', 'labeling', 'storage', 'other');--> statement-breakpoint
CREATE TYPE "public"."data_source" AS ENUM('manual', 'csv_import', 'api');--> statement-breakpoint
CREATE TYPE "public"."evidence_type" AS ENUM('zr_contract', 'zr_statement', 'zr_invoice', 'zr_api', 'zr_csv_export', 'other');--> statement-breakpoint
CREATE TYPE "public"."expense_allocation" AS ENUM('none', 'product', 'campaign');--> statement-breakpoint
CREATE TYPE "public"."transfer_kind" AS ENUM('regular', 'advance', 'scheduled', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."transfer_method" AS ENUM('cash', 'bank', 'other');--> statement-breakpoint
CREATE TYPE "public"."verification_status" AS ENUM('pending_verification', 'verified');--> statement-breakpoint
CREATE TYPE "public"."integration_provider" AS ENUM('meta', 'zr_express');--> statement-breakpoint
CREATE TABLE "courier_catalog_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"tenant_ref" text NOT NULL,
	"version" integer NOT NULL,
	"workflow_id" text NOT NULL,
	"workflow_name" text,
	"sha256" text NOT NULL,
	"raw" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_by" uuid
);
--> statement-breakpoint
CREATE TABLE "courier_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"source" "courier_event_source" NOT NULL,
	"order_id" uuid,
	"external_parcel_id" text,
	"tracking_number" text,
	"external_event_id" text,
	"state_id" text,
	"state_name" text,
	"state_label" text,
	"previous_state_name" text,
	"situation_slug" text,
	"situation_label" text,
	"is_return" boolean,
	"parcel_type" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"raw" jsonb NOT NULL,
	"catalog_version_id" uuid,
	"mapping_version_id" uuid,
	"mapped_status" "order_status",
	"mapped_reason" "issue_reason",
	"mapping_result" "courier_mapping_result" NOT NULL,
	"mapping_detail" text,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid
);
--> statement-breakpoint
CREATE TABLE "courier_mapping_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"catalog_version_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courier_situations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"catalog_version_id" uuid NOT NULL,
	"state_name" text NOT NULL,
	"slug" text NOT NULL,
	"label" text,
	"metadata_type" text
);
--> statement-breakpoint
CREATE TABLE "courier_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"catalog_version_id" uuid NOT NULL,
	"state_id" text NOT NULL,
	"name" text NOT NULL,
	"label" text,
	"ranking" integer,
	"requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"transitions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"display_label" text
);
--> statement-breakpoint
CREATE TABLE "courier_status_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mapping_version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state_name" text,
	"situation_slug" text,
	"is_return" boolean,
	"parcel_type" text,
	"internal_status" "order_status",
	"issue_reason" "issue_reason",
	"failed_attempt_from" text,
	"from_template" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courier_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"order_id" uuid,
	"charge_type" "courier_charge_type" NOT NULL,
	"amount" integer NOT NULL,
	"settlement" charge_settlement NOT NULL,
	"transfer_id" uuid,
	"charge_date" date,
	"note" text,
	"verification_status" "verification_status" DEFAULT 'pending_verification' NOT NULL,
	"evidence_type" "evidence_type",
	"evidence_ref" text,
	"source" "data_source" DEFAULT 'manual' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "courier_charges_nonneg" CHECK ("courier_charges"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "courier_fee_schedule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"fee_type" "courier_charge_type" NOT NULL,
	"wilaya" text,
	"delivery_type" text,
	"amount" integer,
	"rate_bp" integer,
	"valid_from" timestamp with time zone NOT NULL,
	"note" text,
	"verification_status" "verification_status" DEFAULT 'pending_verification' NOT NULL,
	"evidence_type" "evidence_type",
	"evidence_ref" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_fee_value" CHECK (("courier_fee_schedule"."amount" is not null and "courier_fee_schedule"."amount" >= 0) or ("courier_fee_schedule"."rate_bp" is not null and "courier_fee_schedule"."rate_bp" between 0 and 10000))
);
--> statement-breakpoint
CREATE TABLE "courier_field_interpretations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"field_path" text NOT NULL,
	"charge_type" "courier_charge_type",
	"meaning" text NOT NULL,
	"evidence_type" "evidence_type" NOT NULL,
	"evidence_ref" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "courier_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"tracking_number" text,
	"order_id" uuid,
	"match_status" text DEFAULT 'unmatched' NOT NULL,
	"raw" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courier_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"transfer_date" date NOT NULL,
	"received_at" timestamp with time zone,
	"amount" integer NOT NULL,
	"method" "transfer_method" DEFAULT 'cash' NOT NULL,
	"kind" "transfer_kind" DEFAULT 'unknown' NOT NULL,
	"external_ref" text,
	"external_id" text,
	"external_status_raw" text,
	"source" "data_source" NOT NULL,
	"import_id" uuid,
	"raw" jsonb,
	"note" text,
	"verification_status" "verification_status" DEFAULT 'pending_verification' NOT NULL,
	"evidence_type" "evidence_type",
	"evidence_ref" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_transfers_pos" CHECK ("courier_transfers"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expense_date" date NOT NULL,
	"category" text NOT NULL,
	"amount" integer NOT NULL,
	"note" text,
	"allocation" "expense_allocation" DEFAULT 'none' NOT NULL,
	"product_id" uuid,
	"meta_campaign_id" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "expenses_pos" CHECK ("expenses"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "order_cost_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"cost_type" "cost_type" NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_cost_overrides_nonneg" CHECK ("order_cost_overrides"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_cost_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"product_id" uuid,
	"variant_id" uuid,
	"qty" integer NOT NULL,
	"unit_cost" integer,
	"packaging_cost" integer,
	"handling_cost" integer,
	"product_cost_id" uuid,
	"trigger" text NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"unit_cost" integer,
	"packaging_cost" integer,
	"handling_cost" integer,
	"valid_from" timestamp with time zone NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_costs_nonneg" CHECK (coalesce("product_costs"."unit_cost", 0) >= 0 and coalesce("product_costs"."packaging_cost", 0) >= 0 and coalesce("product_costs"."handling_cost", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "profit_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"timezone" text NOT NULL,
	"engine_version" text NOT NULL,
	"inputs_hash" text NOT NULL,
	"snapshot_id" uuid,
	"result" jsonb NOT NULL,
	"complete" boolean DEFAULT false NOT NULL,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settlement_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "courier_provider" NOT NULL,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"parser_id" text,
	"parser_version" integer,
	"status" text NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"header" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transfer_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"allocated_by" text NOT NULL,
	"reverses_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_allocations_sign" CHECK (("transfer_allocations"."reverses_id" is null and "transfer_allocations"."amount" > 0) or ("transfer_allocations"."reverses_id" is not null and "transfer_allocations"."amount" < 0))
);
--> statement-breakpoint
CREATE TABLE "automation_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_id" text NOT NULL,
	"action" text NOT NULL,
	"origin" text NOT NULL,
	"outcome" text NOT NULL,
	"rule_id" uuid,
	"evaluation_id" uuid,
	"guards" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_entity_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_id" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "automation_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"ad_id" text NOT NULL,
	"window_from" date NOT NULL,
	"window_to" date NOT NULL,
	"passed" boolean NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"detail" jsonb NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "automation_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"global_enabled" boolean DEFAULT false NOT NULL,
	"kill_switch" boolean DEFAULT false NOT NULL,
	"dry_run" boolean DEFAULT true NOT NULL,
	"scope" text DEFAULT 'ad' NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_singleton" CHECK ("automation_settings"."id" = 1),
	CONSTRAINT "automation_scope_ad" CHECK ("automation_settings"."scope" = 'ad')
);
--> statement-breakpoint
CREATE TABLE "intelligence_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"comparison_from" date,
	"comparison_to" date,
	"timezone" text NOT NULL,
	"engine_version" text NOT NULL,
	"settings_version" integer,
	"config" jsonb NOT NULL,
	"inputs_hash" text NOT NULL,
	"snapshot_id" uuid,
	"freshness" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"duration_ms" integer,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intelligence_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"entity_level" text NOT NULL,
	"entity_id" text,
	"type" text NOT NULL,
	"priority" text NOT NULL,
	"confidence" text NOT NULL,
	"finding_kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"reasoning" text NOT NULL,
	"next_step" text NOT NULL,
	"limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"comparison" jsonb,
	"calculation" jsonb NOT NULL,
	"status_changed_by" uuid,
	"status_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"format" text NOT NULL,
	"file_name" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"timezone" text NOT NULL,
	"engine_version" text NOT NULL,
	"config" jsonb NOT NULL,
	"dataset_gz" "bytea" NOT NULL,
	"inputs_hash" text NOT NULL,
	"outputs_hash" text,
	"previous_snapshot_id" uuid,
	"generated_at" timestamp with time zone NOT NULL,
	"generated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "ad_account_currency_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"effective_from" date NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capi_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" text NOT NULL,
	"event_name" text NOT NULL,
	"order_id" uuid,
	"event_time" timestamp with time zone NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"meta_response" jsonb,
	"test_event_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"rate_dzd" numeric(18, 6) NOT NULL,
	"effective_from" date NOT NULL,
	"note" text,
	"supersedes_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rates_positive" CHECK ("fx_rates"."rate_dzd" > 0),
	CONSTRAINT "fx_rates_currency_fmt" CHECK ("fx_rates"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "meta_ad_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meta_account_id" text NOT NULL,
	"name" text NOT NULL,
	"configured_currency" text,
	"meta_reported_currency" text,
	"timezone_name" text,
	"account_status" integer,
	"is_selected" boolean DEFAULT true NOT NULL,
	"raw" jsonb,
	"last_synced_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_ads" (
	"id" text PRIMARY KEY NOT NULL,
	"adset_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"creative_id" text,
	"name" text,
	"status" text,
	"effective_status" text,
	"raw" jsonb,
	"meta_created_time" timestamp with time zone,
	"meta_updated_time" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_adsets" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"optimization_goal" text,
	"billing_event" text,
	"daily_budget_acct" numeric(16, 4),
	"lifetime_budget_acct" numeric(16, 4),
	"targeting" jsonb,
	"name" text,
	"status" text,
	"effective_status" text,
	"raw" jsonb,
	"meta_created_time" timestamp with time zone,
	"meta_updated_time" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"objective" text,
	"buying_type" text,
	"daily_budget_acct" numeric(16, 4),
	"lifetime_budget_acct" numeric(16, 4),
	"bid_strategy" text,
	"name" text,
	"status" text,
	"effective_status" text,
	"raw" jsonb,
	"meta_created_time" timestamp with time zone,
	"meta_updated_time" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_creatives" (
	"id" text PRIMARY KEY NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"title" text,
	"body" text,
	"image_hash" text,
	"video_id" text,
	"thumbnail_url" text,
	"call_to_action" text,
	"spec_digest" text,
	"name" text,
	"status" text,
	"effective_status" text,
	"raw" jsonb,
	"meta_created_time" timestamp with time zone,
	"meta_updated_time" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_insight_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sync_run_id" uuid NOT NULL,
	"ad_id" text NOT NULL,
	"date" date NOT NULL,
	"attribution_setting" text NOT NULL,
	"metrics" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_insights_breakdowns" (
	"ad_id" text NOT NULL,
	"date" date NOT NULL,
	"attribution_setting" text NOT NULL,
	"breakdown_key" text NOT NULL,
	"breakdown_value" text NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"spend_acct" numeric(16, 4) DEFAULT '0' NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"reach" bigint,
	"frequency" numeric(10, 4),
	"clicks" bigint DEFAULT 0 NOT NULL,
	"link_clicks" bigint DEFAULT 0 NOT NULL,
	"landing_page_views" bigint DEFAULT 0 NOT NULL,
	"view_content" integer DEFAULT 0 NOT NULL,
	"add_to_cart" integer DEFAULT 0 NOT NULL,
	"initiate_checkout" integer DEFAULT 0 NOT NULL,
	"purchases" integer DEFAULT 0 NOT NULL,
	"purchase_value_acct" numeric(16, 4) DEFAULT '0' NOT NULL,
	"actions" jsonb,
	"action_values" jsonb,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_insights_breakdowns_ad_id_date_attribution_setting_breakdown_key_breakdown_value_pk" PRIMARY KEY("ad_id","date","attribution_setting","breakdown_key","breakdown_value")
);
--> statement-breakpoint
CREATE TABLE "meta_insights_daily" (
	"ad_id" text NOT NULL,
	"date" date NOT NULL,
	"attribution_setting" text NOT NULL,
	"ad_account_id" uuid NOT NULL,
	"adset_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"spend_acct" numeric(16, 4) DEFAULT '0' NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"reach" bigint,
	"frequency" numeric(10, 4),
	"clicks" bigint DEFAULT 0 NOT NULL,
	"link_clicks" bigint DEFAULT 0 NOT NULL,
	"landing_page_views" bigint DEFAULT 0 NOT NULL,
	"view_content" integer DEFAULT 0 NOT NULL,
	"add_to_cart" integer DEFAULT 0 NOT NULL,
	"initiate_checkout" integer DEFAULT 0 NOT NULL,
	"purchases" integer DEFAULT 0 NOT NULL,
	"purchase_value_acct" numeric(16, 4) DEFAULT '0' NOT NULL,
	"actions" jsonb,
	"action_values" jsonb,
	"sync_run_id" uuid,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_insights_daily_ad_id_date_attribution_setting_pk" PRIMARY KEY("ad_id","date","attribution_setting")
);
--> statement-breakpoint
CREATE TABLE "order_attributions" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"utm_content" text,
	"utm_term" text,
	"fbclid" text,
	"fbc" text,
	"fbp" text,
	"landing_path" text,
	"referrer" text,
	"first_touch_at" timestamp with time zone,
	"last_touch_at" timestamp with time zone,
	"consent_marketing" boolean DEFAULT false NOT NULL,
	"meta_campaign_id" text,
	"meta_adset_id" text,
	"meta_ad_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "integration_provider" NOT NULL,
	"kind" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"key_id" text NOT NULL,
	"last4" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid
);
--> statement-breakpoint
CREATE TABLE "integration_settings" (
	"provider" "integration_provider" PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_leases" (
	"name" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sync_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sync_run_id" uuid NOT NULL,
	"category" text NOT NULL,
	"message" text NOT NULL,
	"upstream_ref" text,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "integration_provider" NOT NULL,
	"scope" text NOT NULL,
	"trigger" text DEFAULT 'cron' NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"range_from" timestamp with time zone,
	"range_to" timestamp with time zone,
	"api_calls" integer DEFAULT 0 NOT NULL,
	"items_read" integer DEFAULT 0 NOT NULL,
	"items_written" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "returned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "issue_reason" "issue_reason";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "failed_delivery_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_provider" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_parcel_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_state_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_state_label" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_situation_slug" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "settlement_status" "settlement_status" DEFAULT 'not_applicable' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "settlement_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "settlement_closed_by" uuid;--> statement-breakpoint
ALTER TABLE "courier_catalog_versions" ADD CONSTRAINT "courier_catalog_versions_fetched_by_users_id_fk" FOREIGN KEY ("fetched_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_catalog_version_id_courier_catalog_versions_id_fk" FOREIGN KEY ("catalog_version_id") REFERENCES "public"."courier_catalog_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_mapping_version_id_courier_mapping_versions_id_fk" FOREIGN KEY ("mapping_version_id") REFERENCES "public"."courier_mapping_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_mapping_versions" ADD CONSTRAINT "courier_mapping_versions_catalog_version_id_courier_catalog_versions_id_fk" FOREIGN KEY ("catalog_version_id") REFERENCES "public"."courier_catalog_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_mapping_versions" ADD CONSTRAINT "courier_mapping_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_situations" ADD CONSTRAINT "courier_situations_catalog_version_id_courier_catalog_versions_id_fk" FOREIGN KEY ("catalog_version_id") REFERENCES "public"."courier_catalog_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_states" ADD CONSTRAINT "courier_states_catalog_version_id_courier_catalog_versions_id_fk" FOREIGN KEY ("catalog_version_id") REFERENCES "public"."courier_catalog_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_status_mappings" ADD CONSTRAINT "courier_status_mappings_mapping_version_id_courier_mapping_versions_id_fk" FOREIGN KEY ("mapping_version_id") REFERENCES "public"."courier_mapping_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_transfer_id_courier_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."courier_transfers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_charges" ADD CONSTRAINT "courier_charges_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_fee_schedule" ADD CONSTRAINT "courier_fee_schedule_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_field_interpretations" ADD CONSTRAINT "courier_field_interpretations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_transfer_lines" ADD CONSTRAINT "courier_transfer_lines_transfer_id_courier_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."courier_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_transfer_lines" ADD CONSTRAINT "courier_transfer_lines_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_transfers" ADD CONSTRAINT "courier_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_overrides" ADD CONSTRAINT "order_cost_overrides_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_overrides" ADD CONSTRAINT "order_cost_overrides_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_snapshots" ADD CONSTRAINT "order_cost_snapshots_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_cost_snapshots" ADD CONSTRAINT "order_cost_snapshots_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_costs" ADD CONSTRAINT "product_costs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_costs" ADD CONSTRAINT "product_costs_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_costs" ADD CONSTRAINT "product_costs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_runs" ADD CONSTRAINT "profit_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_imports" ADD CONSTRAINT "settlement_imports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_allocations" ADD CONSTRAINT "transfer_allocations_transfer_id_courier_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."courier_transfers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_allocations" ADD CONSTRAINT "transfer_allocations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_allocations" ADD CONSTRAINT "transfer_allocations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_actions" ADD CONSTRAINT "automation_actions_rule_id_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."automation_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_actions" ADD CONSTRAINT "automation_actions_evaluation_id_automation_evaluations_id_fk" FOREIGN KEY ("evaluation_id") REFERENCES "public"."automation_evaluations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_actions" ADD CONSTRAINT "automation_actions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_entity_overrides" ADD CONSTRAINT "automation_entity_overrides_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_evaluations" ADD CONSTRAINT "automation_evaluations_rule_id_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."automation_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_evaluations" ADD CONSTRAINT "automation_evaluations_run_id_intelligence_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."intelligence_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_settings" ADD CONSTRAINT "automation_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_runs" ADD CONSTRAINT "intelligence_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_settings" ADD CONSTRAINT "intelligence_settings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_run_id_intelligence_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."intelligence_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_status_changed_by_users_id_fk" FOREIGN KEY ("status_changed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_artifacts" ADD CONSTRAINT "report_artifacts_snapshot_id_report_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."report_snapshots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_account_currency_history" ADD CONSTRAINT "ad_account_currency_history_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_account_currency_history" ADD CONSTRAINT "ad_account_currency_history_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capi_events" ADD CONSTRAINT "capi_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ad_accounts" ADD CONSTRAINT "meta_ad_accounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ads" ADD CONSTRAINT "meta_ads_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_adsets" ADD CONSTRAINT "meta_adsets_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_campaigns" ADD CONSTRAINT "meta_campaigns_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_creatives" ADD CONSTRAINT "meta_creatives_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_insight_snapshots" ADD CONSTRAINT "meta_insight_snapshots_sync_run_id_sync_runs_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_insights_breakdowns" ADD CONSTRAINT "meta_insights_breakdowns_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_insights_daily" ADD CONSTRAINT "meta_insights_daily_ad_account_id_meta_ad_accounts_id_fk" FOREIGN KEY ("ad_account_id") REFERENCES "public"."meta_ad_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_insights_daily" ADD CONSTRAINT "meta_insights_daily_sync_run_id_sync_runs_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_attributions" ADD CONSTRAINT "order_attributions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD CONSTRAINT "integration_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_errors" ADD CONSTRAINT "sync_errors_sync_run_id_sync_runs_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "courier_catalog_version_uq" ON "courier_catalog_versions" USING btree ("provider","tenant_ref","version");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_catalog_hash_uq" ON "courier_catalog_versions" USING btree ("provider","tenant_ref","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_events_external_uq" ON "courier_events" USING btree ("provider","external_event_id") WHERE "courier_events"."external_event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "courier_events_natural_uq" ON "courier_events" USING btree ("provider","external_parcel_id","state_name",coalesce("situation_slug", ''),"occurred_at") WHERE "courier_events"."external_event_id" is null;--> statement-breakpoint
CREATE INDEX "courier_events_order_idx" ON "courier_events" USING btree ("order_id","occurred_at");--> statement-breakpoint
CREATE INDEX "courier_events_review_idx" ON "courier_events" USING btree ("mapping_result","reviewed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_mapping_version_uq" ON "courier_mapping_versions" USING btree ("provider","version");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_situations_uq" ON "courier_situations" USING btree ("catalog_version_id","state_name","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_states_name_uq" ON "courier_states" USING btree ("catalog_version_id","name");--> statement-breakpoint
CREATE INDEX "courier_mappings_version_idx" ON "courier_status_mappings" USING btree ("mapping_version_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_charges_live_uq" ON "courier_charges" USING btree ("order_id","charge_type") WHERE "courier_charges"."voided_at" is null and "courier_charges"."order_id" is not null;--> statement-breakpoint
CREATE INDEX "courier_charges_transfer_idx" ON "courier_charges" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "courier_fee_lookup_idx" ON "courier_fee_schedule" USING btree ("provider","fee_type","valid_from");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_field_interp_live_uq" ON "courier_field_interpretations" USING btree ("provider","field_path") WHERE "courier_field_interpretations"."retired_at" is null;--> statement-breakpoint
CREATE INDEX "courier_transfer_lines_transfer_idx" ON "courier_transfer_lines" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "courier_transfer_lines_order_idx" ON "courier_transfer_lines" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_transfers_external_uq" ON "courier_transfers" USING btree ("provider","external_id") WHERE "courier_transfers"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "courier_transfers_date_idx" ON "courier_transfers" USING btree ("transfer_date");--> statement-breakpoint
CREATE INDEX "expenses_date_idx" ON "expenses" USING btree ("expense_date");--> statement-breakpoint
CREATE INDEX "order_cost_overrides_idx" ON "order_cost_overrides" USING btree ("order_id","cost_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "order_cost_snapshots_item_uq" ON "order_cost_snapshots" USING btree ("order_item_id");--> statement-breakpoint
CREATE INDEX "order_cost_snapshots_order_idx" ON "order_cost_snapshots" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "product_costs_lookup_idx" ON "product_costs" USING btree ("product_id","variant_id","valid_from");--> statement-breakpoint
CREATE INDEX "profit_runs_period_idx" ON "profit_runs" USING btree ("period_from","period_to");--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_imports_hash_uq" ON "settlement_imports" USING btree ("provider","sha256");--> statement-breakpoint
CREATE INDEX "transfer_allocations_transfer_idx" ON "transfer_allocations" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "transfer_allocations_order_idx" ON "transfer_allocations" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_allocations_reverses_uq" ON "transfer_allocations" USING btree ("reverses_id") WHERE "transfer_allocations"."reverses_id" is not null;--> statement-breakpoint
CREATE INDEX "automation_actions_ad_idx" ON "automation_actions" USING btree ("ad_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_override_live_uq" ON "automation_entity_overrides" USING btree ("ad_id","kind") WHERE "automation_entity_overrides"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "automation_eval_ad_idx" ON "automation_evaluations" USING btree ("rule_id","ad_id","created_at");--> statement-breakpoint
CREATE INDEX "intelligence_runs_period_idx" ON "intelligence_runs" USING btree ("period_from","period_to");--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_settings_version_uq" ON "intelligence_settings" USING btree ("version");--> statement-breakpoint
CREATE INDEX "recommendations_run_idx" ON "recommendations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "recommendations_entity_idx" ON "recommendations" USING btree ("entity_level","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_artifacts_format_uq" ON "report_artifacts" USING btree ("snapshot_id","format");--> statement-breakpoint
CREATE INDEX "report_snapshots_period_idx" ON "report_snapshots" USING btree ("kind","period_from","period_to");--> statement-breakpoint
CREATE INDEX "ad_currency_hist_idx" ON "ad_account_currency_history" USING btree ("ad_account_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "capi_events_event_id_uq" ON "capi_events" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "capi_events_order_event_uq" ON "capi_events" USING btree ("order_id","event_name") WHERE "capi_events"."order_id" is not null;--> statement-breakpoint
CREATE INDEX "capi_events_dispatch_idx" ON "capi_events" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "fx_rates_lookup_idx" ON "fx_rates" USING btree ("ad_account_id","currency","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rates_supersedes_uq" ON "fx_rates" USING btree ("supersedes_id") WHERE "fx_rates"."supersedes_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "meta_ad_accounts_meta_id_uq" ON "meta_ad_accounts" USING btree ("meta_account_id");--> statement-breakpoint
CREATE INDEX "meta_ads_adset_idx" ON "meta_ads" USING btree ("adset_id");--> statement-breakpoint
CREATE INDEX "meta_ads_campaign_idx" ON "meta_ads" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "meta_adsets_campaign_idx" ON "meta_adsets" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "meta_campaigns_account_idx" ON "meta_campaigns" USING btree ("ad_account_id");--> statement-breakpoint
CREATE INDEX "meta_snapshots_ad_date_idx" ON "meta_insight_snapshots" USING btree ("ad_id","date");--> statement-breakpoint
CREATE INDEX "meta_insights_account_date_idx" ON "meta_insights_daily" USING btree ("ad_account_id","date");--> statement-breakpoint
CREATE INDEX "meta_insights_campaign_date_idx" ON "meta_insights_daily" USING btree ("campaign_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_secrets_active_uq" ON "integration_secrets" USING btree ("provider","kind") WHERE "integration_secrets"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "job_runs_name_idx" ON "job_runs" USING btree ("name","created_at");--> statement-breakpoint
CREATE INDEX "sync_errors_run_idx" ON "sync_errors" USING btree ("sync_run_id");--> statement-breakpoint
CREATE INDEX "sync_runs_provider_scope_idx" ON "sync_runs" USING btree ("provider","scope","created_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_settlement_closed_by_users_id_fk" FOREIGN KEY ("settlement_closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_settlement_idx" ON "orders" USING btree ("settlement_status","delivered_at");--> statement-breakpoint
CREATE INDEX "orders_tracking_idx" ON "orders" USING btree ("tracking_number");--> statement-breakpoint
-- Backfill (hand-written): orders already delivered before this migration are awaiting their courier transfer.
-- Uses only pre-existing enum values; shipped_at/returned_at are taken from the status history when known.
UPDATE "orders" SET "settlement_status" = 'awaiting_transfer' WHERE "status" = 'delivered';--> statement-breakpoint
UPDATE "orders" o SET "shipped_at" = e.at FROM (SELECT order_id, min(created_at) AS at FROM "order_events" WHERE status = 'shipped' GROUP BY order_id) e WHERE e.order_id = o.id AND o."shipped_at" IS NULL;--> statement-breakpoint
UPDATE "orders" o SET "returned_at" = e.at FROM (SELECT order_id, min(created_at) AS at FROM "order_events" WHERE status = 'returned' GROUP BY order_id) e WHERE e.order_id = o.id AND o."returned_at" IS NULL;
