# Operator runbook: geographic identity review (Stage 3c)

For the operator who runs the pilot. **No logins have been provisioned and no mapping workflow has been run on the development database** (`0000`–`0008` are present with 4 LGD reference sets and 2,899 rows; 0 decisions, 0 mapping sets, 0 review events). Each gate below is a separate written authorization from the owner; passing one never implies the next. Every step names its tool; every tool refuses to act outside its rules. No credential, connection string or authorization goes into Git.

> **Migration 0008 security boundary:** `0008_mapping_set_activation_separation` is applied in `DEV` (with `db:grant-identity` and `db:verify`). PostgreSQL enforces independent activation (`mapping_set_request_activation` + independent `mapping_set_activate`, creator/requester/participant exclusion, SHA-256 snapshot verification) for all non-privileged callers and normal owner SQL, while database superusers and owners disabling triggers remain outside PostgreSQL trigger enforcement.

Notation: `DEV` is the development database (`fasalytics`, 127.0.0.1:5433, PostgreSQL system identifier `7697971194938445858`). Commands run from the `database` folder. Variables such as `DATABASE_ADMIN_URL` are set in the shell for that command only (the tools read no `.env`).

## 0. Preflight (before every gate)

1. Docker Desktop is up (it has stopped on its own before); `fasalytics-db` and the other three containers are healthy.
2. `DEV` identity: database `fasalytics`, system identifier above, PostgreSQL 17.11, not in recovery.
3. 9 migrations applied on `DEV` through `0008` (`SELECT count(*) FROM drizzle.__drizzle_migrations`), 28 tables, `main` at the reviewed commit, working tree clean.
4. No ingestion run active, no other writer (`pg_stat_activity` shows only idle sessions).
5. Fingerprint of the 28 tables equals the last approved one (`database/scripts` tooling / the read-only fingerprint of the previous gate); 2,698,327 observations; 4 reference sets, 2,899 reference rows.
6. Identity state is what the previous gate left: before gate A or B it is **0 decisions, 0 mapping sets, 0 events**.
7. Disk space for a backup (about 400 MB) and for a restore copy.

**Stop** if any item fails; report and wait.

## 1. Backup and restore rehearsal (before gates A, B and C, and whenever more than 24 hours old)

1. `pg_dump -Fc` of `DEV` to a timestamped file outside Git and outside the Docker volume; record size and SHA-256 in the access register; keep all older backups.
2. Restore it into a **new disposable** PostgreSQL container (stamped disposable token, own random credentials); compare the 28-table fingerprint with `DEV`. A mismatch stops the gate.
3. Optional but recommended before gate B: run the whole workflow on that copy with `scripts/geo-rehearse.js` (environment of the copy only; the script refuses anything not verified disposable). All checks must pass.
4. Remove the disposable container afterwards; keep the dump.

## 2. Gate A: create the real reviewer and approver logins

**Authorization needs:** the owner's written list of people (an identifier of 2-25 lower-case letters and digits, group, expiry of at most 90 days).

1. Preflight and a fresh backup (sections 0 and 1).
2. Administrator connection from `POSTGRES_*` in the shell only: `DATABASE_ADMIN_URL` (never printed or saved).
3. For each person: `node scripts/review-logins.js provision --person <id> --kind reviewer|approver --valid-days <1-90> --credential-file <path outside Git>` (add `--enable-statement-timeout` or `--statement-timeout 30s` if owner-approved; omitted by default without altering existing logins). Before writing, `review-logins.js` fails closed unless the target is `fasalytics`, system identifier `7697971194938445858`, not in recovery, and at Migration `0008`+, validates `--valid-days` as an integer `1..90`, and writes `DATABASE_REVIEW_URL=` (reviewer) or `DATABASE_APPROVER_URL=` (approver). Under Migration `0008` separation rules (`FI065`, `FI066`, `FI067`), full separation across creation, decision acceptance, activation request, and activation (as exercised in `geo-rehearse.js`) uses **three independent approvers** (and at least **two reviewers**). A minimal **two-approver** team is technically permitted by SQL only if one approver performs all permitted draft-preparation duties (creating the set, accepting decisions reviewed by independent reviewers, and requesting activation) while the second approver performs none of those duties and acts solely to authorize `mapping_set_activate`.
4. `node scripts/review-logins.js list` shows each login in its group, its expiry, connection limit (`2`), and configured `statement_timeout`.
5. Deliver each credential file to its owner by a channel outside this repository; delete the original.
6. Each person runs the dedicated login self-check from `database/`: `node scripts/review-logins.js verify-login --kind reviewer` (using `DATABASE_REVIEW_URL`) or `node scripts/review-logins.js verify-login --kind approver` (using `DATABASE_APPROVER_URL`). It runs `reviewLoginProblems`, verifies single-group role/prefix conformance, confirms cross-role function calls fail with SQLSTATE `42501`, and prints no secrets.
7. Post-checks: identity tables still empty; fingerprint of the 28 tables unchanged; `db:inspect` shows the expected digests (read-only; `db:verify` refuses non-disposable databases since Milestone 13.3).

**Stop conditions:** any login with an attribute outside the design; a person with two logins; an expiry beyond 90 days.
**Rollback:** `review-logins.js revoke --person <id> --kind <kind>`, or `revoke-all`.

## 3. Gate B: draft mapping set and pilot proposals

**Authorization needs:** the exact proposal keys (from the analysis, section 3 of `STAGE_3C_REVIEW_PREPARATION.md`; two for the strict pilot, at most five), the reviewer who proposes, and the approver who creates the set.

1. Preflight, fresh backup, restore rehearsal (section 1) and, recommended, the rehearsal script on the copy.
2. Regenerate the analysis read-only and confirm the keys and evidence are what was authorized: `node scripts/geo-analyze.js --out-dir <outside Git>` (application role). Confirm no existing decision for them.
3. An **approver** creates the draft set in a SQL session as their own login: `SELECT public.mapping_set_create('geo-ids-YYYYMMDD-v1', 'pilot')`. (Code format `geo-ids-<date>-v<n>`.)
4. The **reviewer** (own credential file) runs, with `DATABASE_URL` = the read-only application login and `DATABASE_REVIEW_URL` = their login: `node scripts/geo-submit.js --keys <k1,k2>` (dry run, read the plan), then the same with `--execute`. It refuses non-pilot items, approvers, over-privileged logins; a repeat reports `already_proposed`.
5. Post-checks: exactly the authorized number of decisions, all `proposed`; one `proposed` event each, by the reviewer's login; all other tables unchanged (fingerprint); observation count unchanged.

**Stop conditions:** a proposal not in the authorized list, a duplicate that is not reported, any status other than `proposed`.
**Rollback:** the proposer calls `identity_withdraw(id, reason)` for each decision (they stay as audit records); a mistaken draft set is simply left unused.

## 4. Gate C: review and accept individual proposals

**Authorization needs:** one decision at a time (the proposal key), the reviewer and the approver who will act. Never a batch acceptance.

1. A reviewer **other than the proposer** reads the evidence in the decision (`evidence`, `evidence_refs`, `rationale`: official unit, page hash, dates, limitations) and opens the cited official page; records `identity_review(id, 'recommend' | 'reject' | 'needs_evidence', note)`. `needs_evidence` defers (acceptance is then blocked); new evidence means a new proposal with a new digest.
2. High-risk items (ambiguous, any state-level decision, any `correct_state`) need **two** recommending reviewers. A `correct_state` additionally needs `evidence.marketSpecificEvidence` (an official listing of that mandi, a market code record or a gazette notification); none exists today.
3. An approver who neither proposed nor reviewed calls `identity_accept(id, set)` into the **draft** set, or `identity_reject(id, reason)`.
4. After each acceptance: one `accepted` event by the approver; the registry, aliases, mandis and observations unchanged (fingerprint); the decision appears in `identity_decision` only, and `identity_decision_in_effect` is still empty (the set is a draft).
5. **Activation** is not part of this gate (it belongs to gate D): the set stays a draft.

**Stop conditions:** an acceptance by someone who proposed or reviewed (the database refuses it; investigate any attempt), any change to another table.
**Reversal:** a new proposal about the same label with `supersedes_id`, reviewed and accepted into the same draft set; or leave the set unused.

## 5. Gate D: expose accepted mappings through application APIs

**Authorization needs:** a design reviewed first (what a reader does with `identity_decision_in_effect`, validity dates, caching, how an API labels a mapped versus an unmapped record, that observations keep their source labels), separate from this runbook.

1. Confirm `DEV` remains at Migration `0008` (with `db:grant-identity` applied and `db:inspect` unchanged; `db:verify` is disposable-only).
2. One approver freezes a snapshot and requests activation: `SELECT public.mapping_set_request_activation(set, 'reason')` (returns the 64-char SHA-256 snapshot hash and blocks further `identity_accept` calls into that draft set). To withdraw or refuse a pending request, call `SELECT public.mapping_set_cancel_activation(set, 'reason')`.
3. A **different, independent approver** (neither creator, activation requester, nor proposer/reviewer/acceptor of any decision in the set) verifies the snapshot and authorizes activation: `SELECT public.mapping_set_activate(set)`. Only one set is active; activation is reversible, and reactivating an inactive set requires a fresh request and independent approver.
4. Readers use `identity_decision_in_effect` through `interpretInEffect` / `resolveLabel` (read-only, fails closed, honours `valid_from` and `valid_to`).
5. Deactivation (`mapping_set_deactivate`) takes every decision out of effect at once.

Never authorized by any gate: rewriting an observation, a market, a district or an alias.

## 6. Post-operation integrity checks (after every gate)

- Same 28 tables; the fingerprint of every table except the three identity tables equals the pre-gate fingerprint; the three identity tables equal exactly what the gate should have created.
- 2,698,327 observations; 4 reference sets and 2,899 rows.
- `SELECT status, count(*) FROM identity_decision GROUP BY 1` as expected; every audit event names a real person's login.
- `db:inspect` digests are as expected (`db:verify` is disposable-only); the API health check is ok.

## 7. Access revocation

- Planned end: `review-logins.js revoke`, or let `VALID UNTIL` expire.
- After a gate that needs a login only for a short time: revoke at once.
- **Emergency** (a leaked credential, a suspect login): `review-logins.js revoke-all` terminates all sessions and drops all review logins; then investigate with the audit log; re-provision after the cause is fixed.
- The administrator removes credential files from disk after delivery.

## 8. Rollback and recovery

| Situation                            | Action                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a wrong proposal                     | the proposer withdraws it (reason required)                                                                                                               |
| a wrong acceptance in a draft set    | a superseding decision, or leave the set unused                                                                                                           |
| a wrong active set                   | `mapping_set_deactivate`, or activate the previous set                                                                                                    |
| a wrong login                        | revoke and provision again                                                                                                                                |
| anything unexpected in another table | stop; compare fingerprints; restore from the verified backup only with the owner's approval (the identity workflow never writes outside its three tables) |

The three identity tables are append-only history by design: decisions are never deleted, only closed.

## 9. Stop conditions (any time)

A failed preflight; a fingerprint difference outside the identity tables; a refused or surprising database error (`FIxxx`, `42501`) that is not understood; an expired or missing authorization for the gate; Docker Desktop stopping; a person asking to act in the other role. Stop, record the state, report, and wait for the owner.
