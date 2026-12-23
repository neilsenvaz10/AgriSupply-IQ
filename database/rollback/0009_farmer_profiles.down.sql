-- Rollback of migration 0009 (farmer profiles, Milestone 13.1). NOT run by the migration runner.
--
-- Run as the migrator role, against a database whose backup has been taken, ONLY after the API that reads these
-- tables has been stopped or rolled back. It DELETES every saved farmer profile. It touches nothing else: no
-- registry, observation, identity or reference table is read or changed.
--
--   psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f database/rollback/0009_farmer_profiles.down.sql
--
-- The last statement removes the record that 0009 was applied, so that `npm run db:migrate` can apply it again.
-- It refuses to run if a later migration has been applied (the journal's newest entry must be 0009).
BEGIN;

DO $$
BEGIN
	IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) <> 1798008999519 THEN
		RAISE EXCEPTION 'migration 0009 is not the newest applied migration; roll back the later ones first';
	END IF;
END
$$;

DROP TRIGGER farmer_profile_location_guard ON public.farmer_profile;
DROP FUNCTION public.farmer_profile_location_guard();
DROP TABLE public.farmer_profile_commodity;
DROP TABLE public.farmer_profile;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798008999519;

COMMIT;
