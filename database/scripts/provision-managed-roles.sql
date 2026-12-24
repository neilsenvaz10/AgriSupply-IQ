-- FASALYTICS Managed PostgreSQL 17 Role Provisioning Script
--
-- Managed PostgreSQL services (Render, RDS, Cloud SQL, DigitalOcean, Neon, Supabase) do NOT execute
-- Docker's `docker-entrypoint-initdb.d/` scripts. Run this ONCE as the provider's administrative
-- login against the target database before running `npm run db:migrate`.
--
-- Passwords MUST be supplied via psql variables at runtime — never hardcode secrets in this file:
--
--   psql "$PROVIDER_ADMIN_URL" -v ON_ERROR_STOP=1 \
--     -v dbname=fasalytics \
--     -v migrator_user=fasalytics_migrator -v migrator_pw="$DB_MIGRATOR_PASSWORD" \
--     -v app_user=fasalytics_app           -v app_pw="$DB_APP_PASSWORD" \
--     -v ingest_user=fasalytics_ingest     -v ingest_pw="$DB_INGEST_PASSWORD" \
--     -f database/scripts/provision-managed-roles.sql
--
-- After running this script:
--   1. Run `npm --prefix database run db:migrate` as `migrator_user`.
--   2. Run `npm --prefix database run db:grant-ingest` as `migrator_user`.
--   3. Run `npm --prefix database run db:verify` (with `VERIFY_REQUIRE_INGEST=1`).
--
-- IMPORTANT:
--   - Do NOT grant SUPERUSER, CREATEDB, CREATEROLE, REPLICATION, or BYPASSRLS to any FASALYTICS role.
--   - `fasalytics_app` receives read-only agricultural privileges (migration 0004) plus private
--     farmer_profile privileges (migration 0009).
--   - `fasalytics_ingest` never receives DELETE, TRUNCATE, DDL, or any access to farmer_profile*.
--   - Review provider-specific ownership requirements (e.g. AWS RDS `rds_superuser` or GCP
--     `cloudsqlsuperuser` may require `GRANT :"migrator_user" TO CURRENT_USER;` before ALTER OWNER).

\set ON_ERROR_STOP on

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'migrator_user', :'migrator_pw'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_user') \gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'app_user', :'app_pw'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'ingest_user', :'ingest_pw'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'ingest_user') \gexec

SELECT 'CREATE ROLE fasalytics_reviewer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasalytics_reviewer') \gexec

SELECT 'CREATE ROLE fasalytics_approver NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasalytics_approver') \gexec

-- Bound runaway queries per role.
ALTER ROLE :"app_user" SET statement_timeout = '30s';
ALTER ROLE :"ingest_user" SET statement_timeout = '10min';

-- Revoke implicit PUBLIC access.
REVOKE ALL ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"dbname" TO :"migrator_user", :"app_user", :"ingest_user";

-- Hand database and schema ownership to migrator so it can create `drizzle` and run DDL.
-- (If your managed provider forbids `ALTER DATABASE ... OWNER TO`, grant `CREATE` instead:
--  `GRANT CREATE ON DATABASE :"dbname" TO :"migrator_user";`.)
ALTER DATABASE :"dbname" OWNER TO :"migrator_user";
ALTER SCHEMA public OWNER TO :"migrator_user";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_user", :"ingest_user";

-- Default privileges for tables/sequences created later by migrator (migration 0004 & 0009 tighten
-- table-level grants explicitly, and `db:verify` checks exact final grants).
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_user" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
