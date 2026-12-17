# Development migration checklist (migrations 0005–0008)

Development status: migrations `0000`–`0007` (8 total) and the 4 official LGD reference sets (`2,899` unit rows) are already applied in development (`fasalytics`, port `5433`), with `0` identity decisions, `0` mapping sets, `0` review events, and `0` reviewer/approver logins. Migration `0008_mapping_set_activation_separation` is **tested on disposable PostgreSQL only and remains unapplied in development**. Apply `0008` only after explicit user authorization.

## Backup requirements (before any authorized development migration)

1. Stop writers: no ingestion run in progress; the API may keep serving reads (the migrations take brief locks only on new/target metadata objects).
2. Take a fresh logical backup with the admin role: `pg_dump -Fc` of the `fasalytics` database to a path outside Git and outside the Docker volume, recorded with SHA-256 and row counts (`mandi_observations` 735,461; `state_observations` 1,953,793; `national_monthly_prices` 2,800; `wpi_observations` 6,273; total 2,698,327; `markets` 1,610; `ingestion_rejections` 4,364).
3. Restore the dump into a disposable container and verify its fingerprint matches `DEV` before proceeding. Never drop, reset or recreate `fasalytics_pgdata`.

## Preconditions

- `DEV` already has the NOLOGIN group roles `fasalytics_reviewer` and `fasalytics_approver` with 0 member logins.
- Migration files checked out at the reviewed commit; `npm run db:check`, `lint`, `check`, `format:check`, and `npm run test:disposable` green.

## Historical rollout completed in development (`0005`–`0007` and LGD load)

Migrations `0005_geographic_reference_infrastructure`, `0006_identity_decision_infrastructure`, and `0007_identity_proposal_guards` (`8` migrations total), along with the controlled load of the 4 official LGD reference sets (`2,899` rows), have already been applied in `DEV` (verified by read-only live catalog inspection). Do **not** re-run `db:load-lgd` (the disposable loader) against development.

## Rollback policy

Migrations `0005`–`0008` are additive and nothing in the observation or registry tables references them. Rollback never deletes rows from Drizzle's internal journal (`drizzle.__drizzle_migrations`); any unwanted or failed migration rollout must be recovered either by restoring from the verified pre-migration `pg_dump -Fc` backup or by applying a reviewed forward corrective migration.

## Migration 0007 (Stage 3b duplicate protection) - applied in development

`0007_identity_proposal_guards` adds two partial unique indexes on the generated-proposal keys and a trigger that refuses to accept a `correct_state` decision without market-specific evidence (`FI057`). Note: migrations `0000`–`0007` (8 total) and the 4 official LGD reference sets (2,899 unit rows) are applied in the development database (`fasalytics`, port `5433`), with 0 identity decisions, 0 mapping sets, 0 review events and 0 reviewer/approver logins.

## Migration 0008 (two-approver activation separation) - prepared, NOT applied to development

`0008_mapping_set_activation_separation` closes the Stage 3c single-approver mapping-set activation weakness. It adds `activation_requested_by`, `activation_requested_at` and `activation_snapshot_sha256` on `mapping_set`, extends `irev_type_ck` with `mapping_set_activation_requested`, `mapping_set_activation_cancelled` and `mapping_set_activation_rejected`, adds `mapping_set_snapshot_hash(uuid)`, `mapping_set_request_activation(uuid, text)` and `mapping_set_cancel_activation(uuid, text)`, and updates `identity_accept`, `mapping_set_activate`, `mapping_set_deactivate` and `mapping_set_guard()`.

Status: **implemented and verified on disposable PostgreSQL only; NOT applied to development.** Before applying `0008` to development (requires explicit user authorization):

1. Verify `DEV` identity (`fasalytics`, system identifier `7697971194938445858`), take a fresh `pg_dump -Fc` backup with SHA-256 verification, and perform a disposable restore rehearsal.
2. Run `npm run db:migrate` as the migrator role (expected: 9 total migrations), `npm run db:grant-identity` (expected: reviewer 3 functions, approver 8 functions including `mapping_set_snapshot_hash`, `mapping_set_request_activation`, `mapping_set_cancel_activation`), `npm run db:grant-ingest`, and `npm run db:verify`.
3. Confirm the 2,698,327 observations, 2,899 LGD rows and `0/0/0` identity table counts remain unchanged.
