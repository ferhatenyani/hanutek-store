CREATE TABLE "cart_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cart_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cart_packs_qty_range" CHECK ("cart_packs"."qty" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "pack_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "pack_items_qty_range" CHECK ("pack_items"."qty" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "pack_translations" (
	"pack_id" uuid NOT NULL,
	"locale" "locale" NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	CONSTRAINT "pack_translations_pack_id_locale_pk" PRIMARY KEY("pack_id","locale")
);
--> statement-breakpoint
CREATE TABLE "packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"status" "product_status" DEFAULT 'draft' NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"price" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packs_price_pos" CHECK ("packs"."price" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "pack_id" uuid;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "pack_slug" text;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "pack_name" jsonb;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "pack_qty" integer;--> statement-breakpoint
ALTER TABLE "cart_packs" ADD CONSTRAINT "cart_packs_cart_id_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_packs" ADD CONSTRAINT "cart_packs_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack_items" ADD CONSTRAINT "pack_items_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack_items" ADD CONSTRAINT "pack_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack_translations" ADD CONSTRAINT "pack_translations_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cart_packs_cart_pack_uq" ON "cart_packs" USING btree ("cart_id","pack_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pack_items_pack_variant_uq" ON "pack_items" USING btree ("pack_id","variant_id");--> statement-breakpoint
CREATE INDEX "pack_items_variant_idx" ON "pack_items" USING btree ("variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "packs_slug_uq" ON "packs" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "packs_status_idx" ON "packs" USING btree ("status","position");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE set null ON UPDATE no action;