# Geographic reference and identity decision infrastructure

Milestone 2.4, Stages 3a–3c + Migration 0008. Development status: migrations `0000`–`0007` (8 migrations) and the 4 official LGD reference sets (2,899 unit rows) are present in the development database with 0 decisions, 0 mapping sets and 0 review events. Migration `0008_mapping_set_activation_separation` is **implemented and tested on disposable PostgreSQL only** and has not been applied to the development database. No geographic mapping has been proposed, accepted or applied in development; no observation, market, state, district or alias row is changed by this work.

## 1. What this adds

| Migration                                    | Tables                                                      | Other objects                                                                                                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0005_geographic_reference_infrastructure`   | `geo_reference_set`, `admin_unit_version`                   | `append_only_guard()`, append-only triggers, view `admin_unit_current` (security invoker), write revocation                                                                      |
| `0006_identity_decision_infrastructure`      | `mapping_set`, `identity_decision`, `identity_review_event` | role/guard helpers, 8 state-machine functions, guard triggers, view `identity_decision_in_effect` (security invoker), privilege revocation                                       |
| `0007_identity_proposal_guards`              | `identity_decision` indexes/trigger                         | `idec_open_proposal_key_uq`, `idec_proposal_evidence_uq`, `identity_state_evidence_guard()` (`FI057`)                                                                            |
| `0008_mapping_set_activation_separation`     | `mapping_set` activation-request columns, `irev_type_ck`    | `mapping_set_snapshot_hash()`, `mapping_set_request_activation()`, `mapping_set_cancel_activation()`, hardened `identity_accept()`, `mapping_set_activate()`, `mapping_set_guard()` |

The 23 existing tables and the 5 earlier migrations (`0000`–`0004`) are untouched. All geographic migrations are purely additive and contain no top-level `INSERT` (asserted by `schema.test.js`).

## 2. Reference model

`geo_reference_set` records one acquired official reference: code, kind, authority, source URL, access method, original filename, format, SHA-256 (`file_sha256`, unique), fingerprint kind (`file` or `manifest` = SHA-256 of the list of page hashes), size, record count, retrieval time, as-of and publication dates, licence/terms notes. Raw files stay outside Git and outside the database.

`admin_unit_version` records one version of one official unit (LGD state or district) in one set. Key: `(reference_set_id, unit_type, lgd_code, history_seq)`; `history_seq` is the row's position in the source's own version history. Several snapshots of the same unit coexist because the set is part of the key. `is_latest_version` is unique per set and unit.

Date semantics (never conflated):

- `lgd_effective_date`: the date LGD displays. `lgd_effective_is_baseline` is true only for LGD's 2005-01-01 default (`aun_baseline_ck`). 31 of 36 states carry it.
- `legal_effective_date`: a legal date. It requires `legal_effective_evidence` (`aun_legal_evidence_ck`) and can never equal a baseline date (`aun_legal_not_baseline_ck`). The loader never fills it; legal dates are not inferred from the baseline. Example: Telangana's LGD date is 2014-06-17 while the legal appointed day is 2 June 2014; only the LGD date is stored.
- `valid_from_known` is true only for a dated, non-baseline version (`aun_valid_from_ck`).
- Also stored: LGD code, version and minor version, English and local name, parent LGD code (`aun_parent_ck`), state/UT kind, Census 2001/2011 codes, active/inactive status, order number/date, gazette date, government order reference, per-row source URL/SHA-256/retrieval time, `content_sha256` (idempotency) and the verbatim parsed `raw_record`.
- Optional `state_id` / `district_id` links record which registry row carries the LGD code. They are a record, not a change to the registry.

Both tables are append-only (UPDATE, DELETE and TRUNCATE raise `55000`).

## 3. Approval state machine

Decision states: `proposed` → `accepted` | `rejected` | `withdrawn`; `accepted` → `superseded`. No other edge exists (`FI023`); a same-status update is refused as an immutable-content change (`FI024`). Mapping sets (with Migration 0008): `draft` | `inactive` → pending activation request (`mapping_set_request_activation`) → `active` (by an independent approver); cancellation or rejection clears the pending request back to `draft` | `inactive`; `active` → `inactive` (deactivation clears request fields, so reactivation requires a fresh request and independent approver); arbitrary same-status updates raise `FI027`.

Writes happen only through SECURITY DEFINER functions: `identity_propose`, `identity_review`, `identity_accept`, `identity_reject`, `identity_withdraw`, `mapping_set_create`, `mapping_set_request_activation`, `mapping_set_cancel_activation`, `mapping_set_activate`, `mapping_set_deactivate` (plus read-only `mapping_set_snapshot_hash`). The caller is `session_user`, never a parameter, so no reviewer or approver identity can be supplied or invented. An owner-only guard trigger (`identity_owner_only_guard`) refuses direct table writes unless `current_user` is the table owner. **Security boundary:** BEFORE triggers and SECURITY DEFINER separation rules bind application, ingestion, reviewer and approver logins as well as normal owner SQL, whereas PostgreSQL superusers and schema owners capable of `ALTER TABLE ... DISABLE TRIGGER` or `CREATE OR REPLACE FUNCTION` remain outside the database enforcement boundary and are governed by host/administrator audit controls.

Rules enforced:

- Proposer cannot review (`FI041`), nobody reviews twice (`FI042`); approver cannot be the proposer (`FI053`) or a reviewer (`FI054`).
- One recommending reviewer is required; two distinct reviewers when `requires_two_reviewers` (generated column: `correct_state`, `merge_markets`, class A, entity kind state) (`FI056`). Any `reject` or `needs_evidence` verdict blocks acceptance (`FI055`).
- Acceptance is one transaction: row lock, checks, status change, audit event. It targets an existing draft set (`FI052`) with no pending activation request (`FI063`).
- Two-approver activation separation (Migration 0008): a non-empty set (`FI069`) freezes a canonical UTF-8 JSONB SHA-256 snapshot (`mapping_set_snapshot_hash`) covering all `accepted`/`superseded` decisions in the set and their referenced `admin_unit_version` / `geo_reference_set` fingerprints (`mapping_set_request_activation`). Activation (`mapping_set_activate`) requires a pending request (`FI064`), verifies snapshot equality (`FI068`), and refuses the set creator (`FI065`, also check constraint `mset_act_sep_creator_ck`), the activation requester (`FI066`), and anyone who proposed, reviewed or accepted any `accepted` or `superseded` decision in the set (`FI067`, checking both decision columns and `identity_review_event`).
- No conflicting active accepted mapping: unique indexes allow one accepted decision per label per mapping set, one per subject market/kind per set, and one superseding decision per decision. A conflict surfaces as `FI058` or `23505`; concurrent approvals cannot bypass the indexes.
- `identity_review_event` is append-only and records every action with actor, role and time, including `mapping_set_activation_requested`, `mapping_set_activation_cancelled` and `mapping_set_activation_rejected`. Accepted-decision history is protected from update and delete.
- A login in both reviewer and approver groups, or in neither, is refused (`FI010`/`FI011`); wrong role for an action `FI012`.
- Other codes: `FI020` direct write, `FI021`/`FI022` creation/request state or actor mismatch, `FI025`/`FI026`/`FI028` mapping-set rules, `FI030`/`FI031` proposal target/supersession, `FI040` unknown verdict, `FI043` reason required, `FI044` only the proposer withdraws, `FI050` not found, `FI051` wrong status, `FI061`/`FI062`/`FI063`/`FI064`/`FI065`/`FI066`/`FI067`/`FI068`/`FI069`/`FI070` activation and two-person separation rules.

Mapping-set semantics: a draft accepts decisions; activating one replaces the single active set (`mset_one_active_uq`); "in effect" is the view `identity_decision_in_effect` (accepted decisions of the active set). Superseding flips the old decision only inside the same draft set; across sets it is lineage only. **Nothing is applied to the registry**; applying mappings is a later, separately approved stage.

## 4. Role and privilege model

- Application role: read-only on all five tables and both views. Cannot create, review or approve.
- Ingestion role: `INSERT` on the two reference tables only (the loader); no write to the identity tables, no execute on the functions.
- Migration/owner role: owns the objects and runs the loader's retract.
- `fasalytics_reviewer` and `fasalytics_approver`: NOLOGIN group roles created by `database/init/01-roles-and-privileges.sh` (not by migrations; a guard test forbids role names in migrations). `database/scripts/grant-identity-privileges.js` grants them `USAGE`/`SELECT` and the matching function `EXECUTE`, and revokes the other group's functions. Individual human logins are made members by an administrator; **no reviewer account was invented or created** outside synthetic test logins that are dropped afterwards.
- `PUBLIC` has no execute on the functions; the migrations revoke default write privileges for non-owners, and `src/ingest/privileges.js` re-revokes identity-table writes after its blanket grant.

## 5. Indexes and constraints

Reference: `grs_code_uq`, `grs_sha256_uq`, `grs_*_ck`; `aun_unit_seq_uq`, partial `aun_latest_uq`, `aun_code_idx`, `aun_parent_idx`, `aun_state_idx`, `aun_district_idx`, FKs `aun_reference_set_fk`, `aun_state_fk`, `aun_district_fk`, and the `aun_*_ck` family (type, status, code, version, name, parent, state kind, hash, baseline, legal evidence, legal-not-baseline, valid-from, order).

Identity: `mset_one_active_uq` (one active set), `idec_one_accepted_label_uq`, one accepted per subject market/kind per set, one superseding decision per decision, one review verdict per actor per decision, `idec_target_ck`, `idec_lifecycle_ck`, `idec_separation_ck`, and FKs from decisions to units, sets and events.

## 6. Loader

`database/scripts/load-lgd-reference.js` (`--dir`, `--plan-only`, `--url-env`) builds four reference sets from the owner-downloaded and publicly fetched files: all states (xlsx), all districts (xls), state pages, district pages. It refuses to write unless `checkDisposable()` passes. Reload is idempotent by `file_sha256`; the same fingerprint with different content is an error. `retractReferenceSet` (owner only) removes a mistaken load and refuses while any decision references it. Plan on the full acquisition: 36 + 784 + 41 + 2,038 unit rows; districts 599, 601 and 671 have no known parent state and their pages are skipped with a warning.

## 7. Disposable test results

Verified on ephemeral disposable PostgreSQL 17 containers only via `npm run test:disposable` (the disposable guard verifies every connection string including `DATABASE_ADMIN_URL` and strips inherited development URLs): fresh Phase 1 baseline (`0000`) upgrade through Migration `0008` (9 migrations total), migration idempotence, `75/75` `db:verify` privilege checks, four views asserted `security_invoker`, full integration/concurrency/adversarial suites, read-only app role, and official reference load/reload/retract tests. Static checks (`eslint`, Prettier, `tsc`, `drizzle-kit check`) clean.

## 8. Known limitations

- The districts report is the All Districts export filtered by a date window, not a change log. Dated LGD modification logs (item M) are still missing, so district split/merge relationships are not inferred.
- Public pages give versions and only the current version's effective date.
- Districts 599, 601, 671: parent state unknown in the downloads.
- 88 districts' pages were fetched before the fetch log existed (their hashes are in the manifest).
- Real reviewer/approver logins do not exist yet.
- The identity workflow is tested with synthetic fixtures on disposable PostgreSQL; no real decision exists in development.

## 9. Development migration prerequisites (pending Migration 0008 rollout)

Migrations `0005`–`0007` (8 total) and the 4 LGD reference sets (`2,899` rows) are already present in development (`0` decisions, `0` mapping sets, `0` review events). Before applying Migration `0008` to development (not done; requires explicit authorization): take a fresh `pg_dump -Fc` backup with SHA-256 verification and a disposable restore rehearsal; verify database identity; run `db:migrate` (9 total migrations) as the migrator role; run `db:grant-identity`, `db:grant-ingest`, and `db:verify`; confirm the `2,698,327` observations and `2,899` reference rows remain byte-identical afterwards.

## 10. Rollback

Migrations are additive and nothing in the observation or registry tables references them. Rollback never involves manually deleting rows from `drizzle.__drizzle_migrations`; recovery from an unwanted or failed migration rollout uses a verified pre-migration `pg_dump -Fc` backup restore or an explicit forward corrective migration. In disposable reference-load testing, a mistaken reference load is retracted with `retractReferenceSet`.

## 11. Security review (Stage 3a through Migration 0008)

- Every function that is `SECURITY DEFINER` sets `search_path = pg_catalog, pg_temp`; all object references in function bodies are schema-qualified; there is no dynamic SQL in the workflow functions (the only `EXECUTE format` is in migration-time privilege `DO` blocks over catalog names, using `%I`).
- EXECUTE is withdrawn from `PUBLIC`; under Migration `0008`, `fasalytics_reviewer` holds 3 functions and `fasalytics_approver` holds 8 functions (5 in development under `0007` prior to `0008` rollout). Internal helpers (`identity_log_event`) are executable by nobody but the owner, so audit events cannot be forged.
- Tests (synthetic logins, disposable database): a reviewer or approver cannot `GRANT` themselves the other group, `SET ROLE` or `SET SESSION AUTHORIZATION`, create roles or objects, replace a function, disable or drop a trigger, call the audit helper, or update, delete or truncate the audit log and decisions; the application role cannot forge audit events or run any identity function; a temporary table with a reserved name cannot hijack a definer function; creator/requester/proposer/reviewer/acceptor logins cannot activate a mapping set under Migration `0008`.
- Residual risks: the ingestion role keeps INSERT on the two reference tables, so ingest credentials can add unreviewed reference rows; reviewer/approver login separation relies on provisioning one personal login per distinct human; PostgreSQL triggers and functions cannot block a database superuser or a schema owner who alters triggers or functions.

## 12. Controlled development loading of the reference

Controlled loading to a non-disposable database uses `scripts/load-lgd-reference-dev.js` (`src/reference/devLoad/`), which is separate from the disposable-only loader and has no bypass switch. It requires a one-use authorization document (at most 24 hours; pinned database identity from the PostgreSQL catalog, 4 sets and `2,899` rows, backup checksum, restore evidence and approved table fingerprint), a short-lived least-privilege loader login, and a typed terminal confirmation. This load has been completed in development (`4` sets, `2,899` rows, `0` active loader accounts remaining). Details: `LGD_REFERENCE_LOAD_REHEARSAL.md`; migration status: `DEV_MIGRATION_CHECKLIST.md`.

## 13. Stage 3b: geographic identity proposals

A deterministic, read-only discrepancy analysis (`src/geography/`, `scripts/geo-analyze.js`) compares the registry and aliases with the loaded LGD reference and prepares candidate proposals for the review workflow of this document, without submitting, accepting or applying anything. See `STAGE_3B_GEOGRAPHIC_IDENTITY_PROPOSALS.md`.

## 14. Stage 3c and Migration 0008: controlled identity review

Personal reviewer and approver logins (`src/identity/logins.js`, `scripts/review-logins.js`), a pilot selector, a command-line submitter for pilot proposals, a read-only interpretation of accepted decisions, and a rehearsal harness are described in `STAGE_3C_REVIEW_PREPARATION.md` and `STAGE_3C_OPERATOR_RUNBOOK.md`. **Two-approver activation fix:** Migration `0008_mapping_set_activation_separation` closes the single-approver activation weakness in disposable PostgreSQL (enforcing independent activation requests, creator/requester/participant exclusion, and SHA-256 snapshot verification). In the development database (`0007` applied), Migration `0008` is pending explicit authorization and rollout; no login, mapping set or decision exists in development.
