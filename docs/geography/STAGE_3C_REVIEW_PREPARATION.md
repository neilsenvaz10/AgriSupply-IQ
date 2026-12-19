# Stage 3c: geographic identity review preparation

Milestone 2.4, Stage 3c + Migration 0008. Development status: migrations `0000`–`0008` (9 migrations) and the 4 LGD reference sets (2,899 unit rows) are present in development with 0 logins, 0 proposals, 0 mapping sets and 0 review events. Migration `0008_mapping_set_activation_separation` is applied and verified (`db:verify`) in development, while Gate A (named roster & login provisioning) has not yet been authorized or opened.

> **Migration 0008 security update and boundary:** Migration `0008` adds database-enforced independent activation separation (`mapping_set_request_activation`, `mapping_set_cancel_activation`, hardened `mapping_set_activate`, `mapping_set_snapshot_hash`, and `mapping_set_guard()`): the activating approver can never be the set creator (`FI065`), the activation requester (`FI066`), or any proposer, reviewer or acceptor of an accepted/superseded decision in the set (`FI067`), and activation verifies a canonical SHA-256 snapshot (`FI068`). **Security boundary:** these PostgreSQL BEFORE triggers and SECURITY DEFINER functions bind application, ingestion, reviewer and approver logins as well as normal owner SQL, whereas PostgreSQL superusers and schema owners capable of disabling triggers or replacing functions remain outside the database enforcement boundary (mitigated by host/administrator audit controls and one-human-per-login provisioning).

## 1. Audit of the existing workflow

Read from migrations 0006, 0007 and 0008 (all live in development).

| Area                         | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Write path                   | With 0008: `identity_propose`, `identity_review`, `identity_accept`, `identity_reject`, `identity_withdraw`, `mapping_set_create`, `mapping_set_request_activation`, `mapping_set_cancel_activation`, `mapping_set_activate`, `mapping_set_deactivate` (plus read-only `mapping_set_snapshot_hash`). All write functions are SECURITY DEFINER with `search_path = pg_catalog, pg_temp`; `identity_owner_only_guard` refuses direct non-owner writes. Superusers and schema owners disabling triggers remain outside this boundary.               |
| Privileges (actual)          | `identity_propose`, `identity_review`, `identity_withdraw`: `fasalytics_reviewer` (3 functions). `identity_accept`, `identity_reject`, `mapping_set_create`, `mapping_set_snapshot_hash`, `mapping_set_request_activation`, `mapping_set_cancel_activation`, `mapping_set_activate`, `mapping_set_deactivate`: `fasalytics_approver` (8 functions with 0008; 5 in development prior to 0008). `PUBLIC` holds nothing; internal helpers/guards are owner-only. Application and ingest roles hold SELECT on identity tables only.                  |
| Caller identity              | `session_user`, never a parameter. A login in neither group (`FI011`) or in both (`FI010`) is refused, so the administrator and the owner cannot act as reviewer or approver.                                                                                                                                                                                                                                                                                                                                                                    |
| Separation                   | the proposer cannot review (`FI041`), nobody reviews twice (`FI042`), the approver is never the proposer (`FI053`, and a check constraint) or a reviewer of the decision (`FI054`); two distinct recommending reviewers for `correct_state`, `merge_markets`, class A and every state-level decision (`FI056`); any reject or `needs_evidence` verdict blocks acceptance (`FI055`); with 0008, activation additionally requires a pending request (`FI064`), matching snapshot (`FI068`), and an independent approver (`FI065`/`FI066`/`FI067`). |
| Transactions and concurrency | every function locks the decision row (`FOR UPDATE`), the mapping-set row (`FOR UPDATE`), and advisory locks per label, per mandi and for global mapping-set activation; unique indexes + trigger guards serialize concurrent acceptance vs request (`FI063`) and cancel vs activation (`FI061`/`FI064`). Rehearsed across concurrency and adversarial tests on disposable PostgreSQL.                                                                                                                                                           |
| Audit                        | `identity_review_event` is append-only (UPDATE, DELETE and TRUNCATE refused for normal callers and non-disabling owner sessions) and records the session login and role of every step, including `mapping_set_activation_requested`, `mapping_set_activation_cancelled`, `mapping_set_activation_rejected`, `mapping_set_activated` and `mapping_set_deactivated`. Logins can be dropped without losing their name in the log (it is text).                                                                                                      |
| Migration 0007               | present and enabled in development: `idec_open_proposal_key_uq`, `idec_proposal_evidence_uq`, trigger `idec_state_evidence` (`FI057`).                                                                                                                                                                                                                                                                                                                                                                                                           |
| View                         | `identity_decision_in_effect` is `security_invoker`; it shows accepted decisions of the one active set. Nothing reads it yet.                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Findings and recommendations

1. **Migration 0008 enforces independent mapping-set activation:** Before Migration 0008, one approver could create, fill and activate a mapping set (`mapping_set_activate` lacked second-person separation). Migration `0008` closes that weakness in the database schema, triggers and functions (`FI063`–`FI070`) and is deployed on development alongside `db:grant-identity`.
2. **Adding a person to a group needs a superuser.** The group roles have no `CREATEROLE` members, so a reviewer cannot make anyone a reviewer. Membership is granted `WITH INHERIT TRUE, SET FALSE`, so a person uses the group's privileges but cannot `SET ROLE` into it (tested).
3. **Human-identity limit:** PostgreSQL enforces distinct login names (`session_user`), not distinct humans; provisioning one personal login per named individual remains an administrative governance control alongside Gate A.

## 2. Reviewer and approver access design

### Principles

One person, one login, one group; personal logins only (no shared accounts, no service accounts that can propose or approve); least privilege; credentials outside Git; every act attributable to a person by the audit log; access ends at a stated date by itself.

### Roles

| Role                                    | Responsibilities                                                                                                   | Can                                                                                                           | Cannot                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Reviewer** (`fasalytics_rv_<person>`) | proposes decisions, records an evidence verdict (`recommend`, `reject`, `needs_evidence`), withdraws own proposals | `identity_propose`, `identity_review`, `identity_withdraw`; SELECT on reference, registry and identity tables | accept, reject as approver, manage sets, review own proposal, write any table directly |
| **Approver** (`fasalytics_ap_<person>`) | accepts or rejects a reviewed proposal into a **draft** mapping set, creates, activates and deactivates sets       | `identity_accept`, `identity_reject`, `mapping_set_*`; SELECT as above                                        | propose, review, accept own or reviewed decisions, write any table directly            |
| **Administrator**                       | creates and revokes logins, backups, migrations                                                                    | database administration                                                                                       | act as reviewer or approver (refused by the functions)                                 |
| **Operator**                            | runs the runbook, holds the authorization of each gate                                                             | runs the tooling                                                                                              | decide on evidence                                                                     |

A person who proposes is a reviewer; the person who approves is another person. Two reviewers are required for high-risk items; the approver must be a third person.

### Provisioning (administrator, after gate A)

`node scripts/review-logins.js provision --person <id> --kind reviewer|approver --valid-days <1-90> --credential-file <path outside Git>` (with optional `--enable-statement-timeout` or `--statement-timeout 30s`) with `DATABASE_ADMIN_URL` set explicitly (no `.env` is read). Before `provision`, `revoke`, and `revoke-all`, the CLI enforces a fail-closed target database identity check (`fasalytics`, system identifier `7697971194938445858`, not in recovery, Migration `0008`+), and strictly validates `--valid-days` as an integer `1..90`. The login: LOGIN, no superuser, create-role, create-database, replication or bypass-RLS, `CONNECTION LIMIT 2`, `VALID UNTIL` (at most 90 days), member of exactly one group with INHERIT and no SET, nothing else. The random 192-bit password is written only to the owner-only credential file (`DATABASE_REVIEW_URL=` for reviewers, `DATABASE_APPROVER_URL=` for approvers; mode 600 / owner-only ACL, refused inside the Git tree, never printed). The person receives it by a channel outside this repository; the administrator deletes the original. `node scripts/review-logins.js verify-login --kind reviewer|approver` verifies least-privilege conformance (`reviewLoginProblems`) and cross-role SQLSTATE `42501` denial for both roles without printing secrets, and `geo-submit.js` also runs `reviewLoginProblems` automatically for reviewers.

### Revocation

`review-logins.js revoke --person <id> --kind ...` terminates the person's sessions, drops owned objects and the login. **Emergency:** `review-logins.js revoke-all` removes every review login at once; it needs only the administrator connection. Decisions and audit events survive (the actor is stored as text). `VALID UNTIL` ends access by itself even if nobody acts.

### Credential storage

Outside Git, in a folder only that person and the administrator can read; the repository never contains a password, a connection string with a password, or an authorization. People keep their credential in their own secret store, not in a shared folder; rotation = revoke and provision again.

### Identity attribution

The audit log records `session_user`, so the login name must identify the person: `fasalytics_rv_<person>` / `fasalytics_ap_<person>`, one-to-one with a named human recorded in the operator's access register (outside Git).

### Separation of duties and high-risk items

Enforced by the database (section 1). High-risk items (ambiguous labels, state labels, any `correct_state`) need two distinct recommending reviewers plus an approver, three different people.

## 3. Pilot candidates (not submitted)

`selectPilot` (pure, deterministic) allows only: an exact current official name (or a spaces-or-punctuation difference only) of exactly one district of the label's own state; an official unit with a single version still carrying LGD's 2005 default date (no recorded change of name or boundary), active, already a district of the registry, no partial name match, one reviewer. Renames, ambiguous labels (Bangalore, Delhi, Kanpur), state mismatches (Telangana), name-only candidates and any unit with undated version changes are never pilot items.

**Strict pilot (recommended): 2 items.**

| Label (source geography)                                                               | Proposed official unit                     | Match                         | Evidence (loaded reference)                                                                                                                                                         | LGD dates                                                                             | Observations                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------ |
| `ambedkarnagar` (label state `uttar pradesh`, dataset `mandi_daily_prices_historical`) | **Ambedkar Nagar, LGD 121**, Uttar Pradesh | equal once spaces are ignored | set `lgd-district-pages-20261020` (fingerprint `62904cd1ac36`), page `globalviewDistrictDetail.do?globaldistrictId=121`, SHA-256 `6fdfe982a1f9…`, retrieved 2026-10-20 11:15:39 UTC | one version; current version dated 2005-01-01 (LGD default, **not** a formation date) | 1,887, one mandi, 2023-06-06 to 2025-06-11 |
| `yamuna nagar` (label state `haryana`, same dataset)                                   | **Yamunanagar, LGD 76**, Haryana           | equal once spaces are ignored | same set, page `…globaldistrictId=76`, SHA-256 `af16b0c401b8…`, retrieved 2026-10-20 11:15:23 UTC                                                                                   | one version; 2005-01-01 default                                                       | 6,052, six mandis, same window             |

Both: decision `map_label` (district), expected class **S** (strong candidate, no identifier on the label), **one** recommending reviewer plus an approver. Limitations: no LGD code accompanies the labels, so identity rests on the name inside the label's own state; the official dates are LGD's default and say nothing about when the district was formed; the dated LGD modification log is unavailable; the retrieval times are provenance, not legal dates.

**Conditional extension (up to three more, only if you accept the stated caveat):** these are exact current-name matches that the strict rules exclude for a reason a reviewer can weigh.

| Label                                     | Unit                     | Caveat                                                                                                            | Observations       |
| ----------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------ |
| `kushinagar` (Uttar Pradesh)              | Kushinagar, LGD 160      | two versions in the unit's history, dates not published; current version 2005 default                             | 560, one mandi     |
| `dahod` (Gujarat)                         | Dahod, LGD 445           | three versions (undated); the last history row shows "inactive", an unreliable status (active states show it too) | 1,822, four mandis |
| `jajpur` (Orissa, state spelled `orissa`) | Jajpur, LGD 356 (Odisha) | two versions (undated); same unreliable "inactive" flag                                                           | 17, one mandi      |

Excluded exact-name candidates and why: `ahmedabad`, `sabarkantha`, `kancheepuram` and `north 24 parganas` have a current version dated after 2005 (a recorded change whose nature and date are not published) and several versions.

## 4. Rehearsal of the complete workflow (disposable only)

Run twice: (a) in the automated suite on a synthetic geography, with logins created by the real provisioning code (`src/geography/rehearsal.integration.test.js`, run by `npm run test:disposable`); (b) on a **restored copy of the development database** with its real data and the real pilot candidates (`scripts/geo-rehearse.js`, which refuses to run against anything but a verified disposable database).

Original pre-0008 rehearsal result on the restored copy of development: **37 of 37 checks passed** (under `0006` with two approvers). Following Migration `0008`, the updated rehearsal harness (`rehearsal.js` / `geo-rehearse.js` / `rehearsal.integration.test.js`) provisions three synthetic approvers (`app1`, `app2`, `app3`) and additionally asserts refusal of direct activation (`FI064`), snapshot hash generation, creator/requester/acceptor separation (`FI065`/`FI066`/`FI067`), independent activation, post-deactivation reactivation gating, and post-activation audit attribution, covering:

- proposal submission (five proposals, attributed to the proposer's login), a duplicate by another reviewer reported, nothing changed state by being proposed;
- privilege enforcement: a reviewer cannot accept, an approver cannot propose, a read-only login cannot run any function, nobody writes the tables directly, the proposer cannot review, acceptance without a review is refused;
- two reviewers reviewing at the same time (both recorded once), two approvers accepting one decision at the same time (exactly one acceptance, the other told it is no longer proposed);
- rejection (closed; the same evidence cannot be proposed again, new evidence can), deferral by `needs_evidence` (acceptance blocked, still proposed);
- supersession (the reversal closes the old decision inside the draft set) and activation / deactivation of the set (reversible);
- audit attribution: every event names one of the synthetic logins in its own role, proposals by reviewers, acceptances by approvers who neither proposed nor reviewed, audit log append-only for the owner;
- read-only interpretation: nothing in effect before activation; after activation exactly the accepted decisions, a reader resolves an accepted label to its district, the superseded label to its replacement, rejected / deferred / unproposed labels to nothing; deactivation empties it;
- **no other table changed**: the fingerprint of every table except the three identity tables, every observation row included (735,461 + 1,953,793 + 2,800 + 6,273), is identical before and after.

The automated suite adds: login attributes (one group, no `SET ROLE`, no write, expiring), refusal of a second login for a person and of an over-long life, the command-line submitter (dry run, once, never twice, refuses non-pilot, approver and over-privileged connections), and revocation (a person's open session is terminated, their name stays in the audit log; emergency revocation of everyone).

## 5. Authorization gates

| Gate  | Authorizes                                                                                        | Not included                                                   |
| ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **A** | creating the real reviewer and approver logins (named people, groups, expiry)                     | any proposal                                                   |
| **B** | creating a draft mapping set and submitting the pilot proposals                                   | any review or acceptance                                       |
| **C** | reviewing and accepting individual proposals (each acceptance is its own decision of an approver) | activation for readers                                         |
| **D** | exposing accepted mappings through application APIs (and activating the set that feeds them)      | rewriting any historical row (never authorized by these gates) |

Full procedure, stop conditions, rollback and revocation: `STAGE_3C_OPERATOR_RUNBOOK.md`.

## 6. Remaining risks and blockers

- Real people have not been named: gate A needs a list (person identifiers, group, expiry).
- Only two pilot items qualify under the strict rules; the other three need a caveat accepted.
- Evidence limits remain: no dated LGD modification log, no market-specific evidence for the 27 Telangana mandis, districts 599, 601 and 671 without an official record.
- Acceptance does not change any API output or row; gate D must be designed (what a reader does with `identity_decision_in_effect`, caching, dated validity) before it is opened.
