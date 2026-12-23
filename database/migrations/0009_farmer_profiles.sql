CREATE TABLE "farmer_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firebase_uid" text NOT NULL,
	"preferred_state_id" uuid,
	"preferred_district_id" uuid,
	"preferred_market_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "farmer_profile_firebase_uid_uq" UNIQUE("firebase_uid"),
	CONSTRAINT "farmer_profile_uid_ck" CHECK (btrim("farmer_profile"."firebase_uid") <> '' AND char_length("farmer_profile"."firebase_uid") <= 128),
	CONSTRAINT "farmer_profile_location_ck" CHECK (("farmer_profile"."preferred_district_id" IS NULL AND "farmer_profile"."preferred_market_id" IS NULL) OR "farmer_profile"."preferred_state_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "farmer_profile_commodity" (
	"profile_id" uuid NOT NULL,
	"commodity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "farmer_profile_commodity_pk" PRIMARY KEY("profile_id","commodity_id")
);
--> statement-breakpoint
ALTER TABLE "farmer_profile" ADD CONSTRAINT "farmer_profile_preferred_state_id_states_id_fk" FOREIGN KEY ("preferred_state_id") REFERENCES "public"."states"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farmer_profile" ADD CONSTRAINT "farmer_profile_preferred_district_id_districts_id_fk" FOREIGN KEY ("preferred_district_id") REFERENCES "public"."districts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farmer_profile" ADD CONSTRAINT "farmer_profile_preferred_market_id_markets_id_fk" FOREIGN KEY ("preferred_market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farmer_profile_commodity" ADD CONSTRAINT "farmer_profile_commodity_profile_id_farmer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."farmer_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farmer_profile_commodity" ADD CONSTRAINT "farmer_profile_commodity_commodity_id_commodities_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "public"."commodities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "farmer_profile_state_ix" ON "farmer_profile" USING btree ("preferred_state_id");--> statement-breakpoint
CREATE INDEX "farmer_profile_commodity_ix" ON "farmer_profile_commodity" USING btree ("commodity_id");--> statement-breakpoint
-- Migration 0009: farmer profiles (Milestone 13.1). Everything below is hand-written; the DDL above is generated.
--
-- Privileges. The default privileges give the application role SELECT, INSERT, UPDATE and DELETE on every new
-- table. Milestone 2.2 made that role read-only on agricultural data; these two tables are the ONLY exception and
-- they are narrower than the default: profiles are created and updated but never deleted by the API, and the crop
-- list is replaced by deleting and inserting rows (never updated). Like migration 0004, the role is not named: every
-- non-owner role that was handed the unwanted privilege loses it. TRUNCATE is never granted.
--
-- Nobody else may touch these tables at all. Development hands the ingestion role SELECT and INSERT on every new
-- table through default privileges (database/src/ingest/privileges.js), and the review groups or any future role could
-- be handed something the same way. So first every privilege is taken away from every non-owner role EXCEPT the
-- application role. The application role is recognised, without naming it, as the role that may write
-- system_metadata: the one table migration 0004 left writable. The ingestion, review and group roles cannot.
DO $$
DECLARE
	rel text;
	grantee_oid oid;
BEGIN
	FOREACH rel IN ARRAY ARRAY['farmer_profile', 'farmer_profile_commodity'] LOOP
		FOR grantee_oid IN
			SELECT DISTINCT a.grantee
			FROM pg_class c, LATERAL aclexplode(c.relacl) a
			WHERE c.oid = ('public.' || rel)::regclass
				AND a.grantee <> c.relowner AND a.grantee <> 0
				AND NOT has_table_privilege(a.grantee, 'public.system_metadata', 'UPDATE')
		LOOP
			EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', rel, pg_get_userbyid(grantee_oid));
		END LOOP;
	END LOOP;
END
$$;
--> statement-breakpoint
-- Then the application role is narrowed from the default to exactly what it needs.
DO $$
DECLARE
	grantee_oid oid;
BEGIN
	FOR grantee_oid IN
		SELECT DISTINCT a.grantee
		FROM pg_class c, LATERAL aclexplode(c.relacl) a
		WHERE c.oid = 'public.farmer_profile'::regclass
			AND a.grantee <> c.relowner AND a.grantee <> 0 AND a.privilege_type = 'DELETE'
	LOOP
		EXECUTE format('REVOKE DELETE ON TABLE public.farmer_profile FROM %I', pg_get_userbyid(grantee_oid));
	END LOOP;
	FOR grantee_oid IN
		SELECT DISTINCT a.grantee
		FROM pg_class c, LATERAL aclexplode(c.relacl) a
		WHERE c.oid = 'public.farmer_profile_commodity'::regclass
			AND a.grantee <> c.relowner AND a.grantee <> 0 AND a.privilege_type = 'UPDATE'
	LOOP
		EXECUTE format('REVOKE UPDATE ON TABLE public.farmer_profile_commodity FROM %I', pg_get_userbyid(grantee_oid));
	END LOOP;
END
$$;
--> statement-breakpoint
-- Location consistency, as a backstop to the API's own validation: the district belongs to the state, and the mandi
-- to that state and (when it has a resolved district) to that district. Also keeps `updated_at` honest. It runs with
-- the caller's privileges (the application role can read the registries) and a fixed search_path.
CREATE FUNCTION public.farmer_profile_location_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
	IF NEW.preferred_district_id IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM public.districts d
		WHERE d.id = NEW.preferred_district_id AND d.state_id = NEW.preferred_state_id
	) THEN
		RAISE EXCEPTION 'the preferred district does not belong to the preferred state'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'farmer_profile_district_state';
	END IF;
	IF NEW.preferred_market_id IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM public.markets m
		WHERE m.id = NEW.preferred_market_id
			AND m.state_id = NEW.preferred_state_id
			AND (NEW.preferred_district_id IS NULL OR m.district_id IS NULL OR m.district_id = NEW.preferred_district_id)
	) THEN
		RAISE EXCEPTION 'the preferred mandi does not belong to the preferred state and district'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'farmer_profile_market_location';
	END IF;
	IF TG_OP = 'UPDATE' THEN
		NEW.updated_at := pg_catalog.now();
	END IF;
	RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER farmer_profile_location_guard
	BEFORE INSERT OR UPDATE ON "farmer_profile"
	FOR EACH ROW EXECUTE FUNCTION public.farmer_profile_location_guard();
