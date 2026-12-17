ALTER TABLE "identity_review_event" DROP CONSTRAINT "irev_type_ck";--> statement-breakpoint
ALTER TABLE "mapping_set" ADD COLUMN "activation_requested_by" text;--> statement-breakpoint
ALTER TABLE "mapping_set" ADD COLUMN "activation_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mapping_set" ADD COLUMN "activation_snapshot_sha256" char(64);--> statement-breakpoint
ALTER TABLE "identity_review_event" ADD CONSTRAINT "irev_type_ck" CHECK ("identity_review_event"."event_type" IN ('proposed', 'reviewed', 'accepted', 'rejected', 'withdrawn', 'superseded', 'mapping_set_created', 'mapping_set_activation_requested', 'mapping_set_activation_cancelled', 'mapping_set_activation_rejected', 'mapping_set_activated', 'mapping_set_deactivated'));--> statement-breakpoint
ALTER TABLE "mapping_set" ADD CONSTRAINT "mset_act_req_pair_ck" CHECK (("mapping_set"."activation_requested_by" IS NULL) = ("mapping_set"."activation_requested_at" IS NULL) AND ("mapping_set"."activation_requested_by" IS NULL) = ("mapping_set"."activation_snapshot_sha256" IS NULL));--> statement-breakpoint
ALTER TABLE "mapping_set" ADD CONSTRAINT "mset_act_req_hash_ck" CHECK ("mapping_set"."activation_snapshot_sha256" IS NULL OR "mapping_set"."activation_snapshot_sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "mapping_set" ADD CONSTRAINT "mset_act_req_text_ck" CHECK ("mapping_set"."activation_requested_by" IS NULL OR btrim("mapping_set"."activation_requested_by") <> '');--> statement-breakpoint
ALTER TABLE "mapping_set" ADD CONSTRAINT "mset_act_sep_creator_ck" CHECK ("mapping_set"."status" <> 'active' OR "mapping_set"."activated_by" <> "mapping_set"."created_by");

--> statement-breakpoint
-- Migration 0008: Independent two-approver activation workflow and snapshot integrity for mapping sets.
-- Security boundary: PostgreSQL role separation and BEFORE triggers bind non-privileged, non-owner callers
-- (application, ingestion, reviewers, approvers). Privileged database administrators and the schema owner
-- remain outside this trigger/function boundary and are governed by host and audit controls.
CREATE FUNCTION public.mapping_set_snapshot_hash(p_mapping_set_id uuid) RETURNS char(64)
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
	SELECT pg_catalog.encode(
		pg_catalog.sha256(
			pg_catalog.convert_to(
				COALESCE(
					(
						SELECT pg_catalog.jsonb_agg(
							pg_catalog.jsonb_build_array(
								d.id,
								d.mapping_set_id,
								m.code,
								d.status,
								d.decision_kind,
								d.entity_kind,
								d.source_id,
								d.source_key,
								d.source_label,
								d.source_context,
								d.subject_market_id,
								d.target_state_id,
								d.target_district_id,
								d.target_market_id,
								d.target_admin_unit_version_id,
								d.decision_class,
								d.requires_two_reviewers,
								d.evidence,
								d.evidence_refs,
								d.rationale,
								d.ruleset_version,
								pg_catalog.to_char(d.valid_from, 'YYYY-MM-DD'),
								pg_catalog.to_char(d.valid_to, 'YYYY-MM-DD'),
								d.supersedes_id,
								d.proposed_by,
								d.accepted_by,
								v.reference_set_id,
								v.unit_type,
								v.lgd_code,
								v.history_seq,
								v.content_sha256,
								r.code,
								r.file_sha256
							)
							ORDER BY d.id
						)::text
						FROM public.mapping_set m
						JOIN public.identity_decision d
							ON d.mapping_set_id = m.id
							AND d.status IN ('accepted', 'superseded')
						LEFT JOIN public.admin_unit_version v
							ON v.id = d.target_admin_unit_version_id
						LEFT JOIN public.geo_reference_set r
							ON r.id = v.reference_set_id
						WHERE m.id = p_mapping_set_id
					),
					'[]'::text
				),
				'UTF8'
			)
		),
		'hex'
	)::char(64)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.mapping_set_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	moved text;
	movable text[] := ARRAY[
		'status',
		'activated_by',
		'activated_at',
		'deactivated_by',
		'deactivated_at',
		'activation_count',
		'activation_requested_by',
		'activation_requested_at',
		'activation_snapshot_sha256'
	];
	expected_hash char(64);
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW.status <> 'draft' OR NEW.activation_count <> 0 OR NEW.activation_requested_by IS NOT NULL THEN
			RAISE EXCEPTION 'a mapping set is created as a draft with no activation request' USING ERRCODE = 'FI025';
		END IF;
		IF NEW.created_by <> session_user THEN
			RAISE EXCEPTION 'created_by must be the session login' USING ERRCODE = 'FI022';
		END IF;
		RETURN NEW;
	END IF;
	IF (to_jsonb(NEW) - movable) <> (to_jsonb(OLD) - movable) THEN
		RAISE EXCEPTION 'the identity of a mapping set (code, description, creator) is immutable' USING ERRCODE = 'FI027';
	END IF;
	IF NEW.status = OLD.status THEN
		IF NEW.activated_by IS DISTINCT FROM OLD.activated_by
			OR NEW.activated_at IS DISTINCT FROM OLD.activated_at
			OR NEW.deactivated_by IS DISTINCT FROM OLD.deactivated_by
			OR NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at
			OR NEW.activation_count IS DISTINCT FROM OLD.activation_count
		THEN
			RAISE EXCEPTION 'a mapping set is immutable: activation metadata changes only with status transitions' USING ERRCODE = 'FI027';
		END IF;
		IF NEW.status = 'active' THEN
			RAISE EXCEPTION 'an active mapping set cannot accept or alter an activation request' USING ERRCODE = 'FI061';
		END IF;
		IF OLD.activation_requested_by IS NULL AND NEW.activation_requested_by IS NOT NULL THEN
			IF NEW.activation_requested_by <> session_user THEN
				RAISE EXCEPTION 'activation_requested_by must be the session login' USING ERRCODE = 'FI022';
			END IF;
			IF NOT EXISTS (
				SELECT 1 FROM public.identity_decision d
				WHERE d.mapping_set_id = NEW.id AND d.status = 'accepted'
			) THEN
				RAISE EXCEPTION 'a mapping set must contain at least one accepted decision before activation can be requested' USING ERRCODE = 'FI069';
			END IF;
			expected_hash := public.mapping_set_snapshot_hash(NEW.id);
			IF NEW.activation_snapshot_sha256 IS DISTINCT FROM expected_hash THEN
				RAISE EXCEPTION 'activation_snapshot_sha256 must match mapping_set_snapshot_hash(id)' USING ERRCODE = 'FI068';
			END IF;
			RETURN NEW;
		END IF;
		IF OLD.activation_requested_by IS NOT NULL AND NEW.activation_requested_by IS NULL THEN
			RETURN NEW;
		END IF;
		IF OLD.activation_requested_by IS NOT NULL AND NEW.activation_requested_by IS NOT NULL THEN
			RAISE EXCEPTION 'an activation request is already pending for this mapping set' USING ERRCODE = 'FI063';
		END IF;
		RAISE EXCEPTION 'a mapping set is immutable: it changes only by activation request, cancellation, activation or deactivation' USING ERRCODE = 'FI027';
	END IF;
	moved := OLD.status || '>' || NEW.status;
	IF moved NOT IN ('draft>active', 'draft>inactive', 'active>inactive', 'inactive>active') THEN
		RAISE EXCEPTION 'a mapping set cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'FI026';
	END IF;
	IF NEW.activation_count <> OLD.activation_count + (CASE WHEN NEW.status = 'active' THEN 1 ELSE 0 END) THEN
		RAISE EXCEPTION 'activation_count changes only when a set is activated' USING ERRCODE = 'FI028';
	END IF;
	IF NEW.status = 'active' THEN
		IF OLD.activation_requested_by IS NULL OR OLD.activation_requested_at IS NULL OR OLD.activation_snapshot_sha256 IS NULL THEN
			RAISE EXCEPTION 'activating a mapping set requires a pending activation request' USING ERRCODE = 'FI064';
		END IF;
		IF NEW.activation_requested_by IS NOT NULL THEN
			RAISE EXCEPTION 'activating a mapping set must consume the pending activation request' USING ERRCODE = 'FI070';
		END IF;
		IF NEW.activated_by <> session_user THEN
			RAISE EXCEPTION 'activated_by must be the session login' USING ERRCODE = 'FI022';
		END IF;
		IF session_user = OLD.created_by THEN
			RAISE EXCEPTION 'the creator of a mapping set cannot activate it' USING ERRCODE = 'FI065';
		END IF;
		IF session_user = OLD.activation_requested_by THEN
			RAISE EXCEPTION 'the approver who requested activation cannot authorize activation of the same request' USING ERRCODE = 'FI066';
		END IF;
		IF NOT EXISTS (
			SELECT 1 FROM public.identity_decision d
			WHERE d.mapping_set_id = NEW.id AND d.status = 'accepted'
		) THEN
			RAISE EXCEPTION 'a mapping set must contain at least one accepted decision to be activated' USING ERRCODE = 'FI069';
		END IF;
		IF EXISTS (
			SELECT 1 FROM public.identity_decision d
			WHERE d.mapping_set_id = NEW.id
				AND d.status IN ('accepted', 'superseded')
				AND (d.accepted_by = session_user OR d.proposed_by = session_user)
		) OR EXISTS (
			SELECT 1 FROM public.identity_review_event e
			JOIN public.identity_decision d ON d.id = e.decision_id
			WHERE d.mapping_set_id = NEW.id
				AND d.status IN ('accepted', 'superseded')
				AND e.event_type IN ('proposed', 'reviewed', 'accepted')
				AND e.actor = session_user
		) THEN
			RAISE EXCEPTION 'the activating approver cannot have proposed, reviewed or accepted any decision in this mapping set' USING ERRCODE = 'FI067';
		END IF;
		expected_hash := public.mapping_set_snapshot_hash(NEW.id);
		IF OLD.activation_snapshot_sha256 IS DISTINCT FROM expected_hash THEN
			RAISE EXCEPTION 'the mapping set snapshot changed since activation was requested: cancel and re-request activation' USING ERRCODE = 'FI068';
		END IF;
	ELSIF NEW.status = 'inactive' THEN
		IF NEW.activation_requested_by IS NOT NULL THEN
			RAISE EXCEPTION 'transitioning a mapping set to inactive must clear any pending activation request' USING ERRCODE = 'FI070';
		END IF;
		IF NEW.deactivated_by IS DISTINCT FROM session_user THEN
			RAISE EXCEPTION 'deactivated_by must be the session login' USING ERRCODE = 'FI022';
		END IF;
	END IF;
	RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.mapping_set_request_activation(p_mapping_set_id uuid, p_note text DEFAULT NULL) RETURNS char(64)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	role_name text := public.identity_require_role('approver');
	s public.mapping_set%ROWTYPE;
	accepted_count bigint;
	snapshot_hash char(64);
BEGIN
	SELECT * INTO s FROM public.mapping_set WHERE id = p_mapping_set_id FOR UPDATE;
	IF NOT FOUND THEN RAISE EXCEPTION 'mapping set not found' USING ERRCODE = 'FI050'; END IF;
	IF s.status = 'active' THEN
		RAISE EXCEPTION 'the mapping set is already active' USING ERRCODE = 'FI061';
	END IF;
	IF s.status NOT IN ('draft', 'inactive') THEN
		RAISE EXCEPTION 'activation cannot be requested for a mapping set in % status', s.status USING ERRCODE = 'FI026';
	END IF;
	IF s.activation_requested_by IS NOT NULL THEN
		RAISE EXCEPTION 'an activation request is already pending for this mapping set' USING ERRCODE = 'FI063';
	END IF;
	SELECT count(*) INTO accepted_count
	FROM public.identity_decision d
	WHERE d.mapping_set_id = s.id AND d.status = 'accepted';
	IF accepted_count = 0 THEN
		RAISE EXCEPTION 'a mapping set must contain at least one accepted decision before activation can be requested' USING ERRCODE = 'FI069';
	END IF;
	snapshot_hash := public.mapping_set_snapshot_hash(s.id);
	UPDATE public.mapping_set
		SET activation_requested_by = session_user,
			activation_requested_at = clock_timestamp(),
			activation_snapshot_sha256 = snapshot_hash
		WHERE id = s.id;
	PERFORM public.identity_log_event(
		'mapping_set_activation_requested',
		NULL,
		s.id,
		role_name,
		NULL,
		s.status,
		s.status,
		p_note,
		jsonb_build_object('activation_snapshot_sha256', snapshot_hash, 'accepted_decisions', accepted_count)
	);
	RETURN snapshot_hash;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.mapping_set_cancel_activation(p_mapping_set_id uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	role_name text := public.identity_require_role('approver');
	s public.mapping_set%ROWTYPE;
	ev text;
BEGIN
	IF p_reason IS NULL OR btrim(p_reason) = '' THEN
		RAISE EXCEPTION 'a reason is required' USING ERRCODE = 'FI043';
	END IF;
	SELECT * INTO s FROM public.mapping_set WHERE id = p_mapping_set_id FOR UPDATE;
	IF NOT FOUND THEN RAISE EXCEPTION 'mapping set not found' USING ERRCODE = 'FI050'; END IF;
	IF s.activation_requested_by IS NULL THEN
		RAISE EXCEPTION 'no pending activation request exists for this mapping set' USING ERRCODE = 'FI064';
	END IF;
	ev := CASE WHEN session_user = s.activation_requested_by
		THEN 'mapping_set_activation_cancelled'
		ELSE 'mapping_set_activation_rejected' END;
	UPDATE public.mapping_set
		SET activation_requested_by = NULL,
			activation_requested_at = NULL,
			activation_snapshot_sha256 = NULL
		WHERE id = s.id;
	PERFORM public.identity_log_event(
		ev,
		NULL,
		s.id,
		role_name,
		NULL,
		s.status,
		s.status,
		p_reason,
		jsonb_build_object(
			'activation_requested_by', s.activation_requested_by,
			'activation_snapshot_sha256', s.activation_snapshot_sha256
		)
	);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.identity_accept(p_decision_id uuid, p_mapping_set_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	role_name text := public.identity_require_role('approver');
	d public.identity_decision%ROWTYPE;
	s public.mapping_set%ROWTYPE;
	old_row public.identity_decision%ROWTYPE;
	needed int;
	recommends int;
	blockers int;
BEGIN
	SELECT * INTO d FROM public.identity_decision WHERE id = p_decision_id FOR UPDATE;
	IF NOT FOUND THEN RAISE EXCEPTION 'decision not found' USING ERRCODE = 'FI050'; END IF;
	IF d.status <> 'proposed' THEN
		RAISE EXCEPTION 'only a proposed decision can be accepted (it is %)', d.status USING ERRCODE = 'FI051';
	END IF;
	SELECT * INTO s FROM public.mapping_set WHERE id = p_mapping_set_id FOR UPDATE;
	IF NOT FOUND OR s.status <> 'draft' THEN
		RAISE EXCEPTION 'decisions are accepted only into an existing DRAFT mapping set' USING ERRCODE = 'FI052';
	END IF;
	IF s.activation_requested_by IS NOT NULL THEN
		RAISE EXCEPTION 'cannot accept decisions into a mapping set with a pending activation request: cancel the request first' USING ERRCODE = 'FI063';
	END IF;
	IF d.proposed_by = session_user THEN
		RAISE EXCEPTION 'the approver cannot be the proposer' USING ERRCODE = 'FI053';
	END IF;
	IF EXISTS (SELECT 1 FROM public.identity_review_event e WHERE e.decision_id = d.id AND e.event_type = 'reviewed' AND e.actor = session_user) THEN
		RAISE EXCEPTION 'the approver cannot be a reviewer of the same decision' USING ERRCODE = 'FI054';
	END IF;
	-- serialise everything that concerns the same label (and the same mandi) inside this set
	PERFORM pg_advisory_xact_lock(hashtextextended('idec|' || p_mapping_set_id::text || '|' || d.source_id::text || '|' || d.entity_kind || '|' || d.source_key, 0));
	IF d.subject_market_id IS NOT NULL THEN
		PERFORM pg_advisory_xact_lock(hashtextextended('idecm|' || p_mapping_set_id::text || '|' || d.subject_market_id::text || '|' || d.decision_kind, 0));
	END IF;
	SELECT count(DISTINCT e.actor) FILTER (WHERE e.verdict = 'recommend'),
		count(*) FILTER (WHERE e.verdict IN ('reject', 'needs_evidence'))
	INTO recommends, blockers
	FROM public.identity_review_event e
	WHERE e.decision_id = d.id AND e.event_type = 'reviewed' AND e.actor <> d.proposed_by;
	needed := CASE WHEN d.requires_two_reviewers THEN 2 ELSE 1 END;
	IF blockers > 0 THEN
		RAISE EXCEPTION 'a reviewer rejected or asked for more evidence: propose a new decision' USING ERRCODE = 'FI055';
	END IF;
	IF recommends < needed THEN
		RAISE EXCEPTION 'this decision needs % distinct recommending reviewers, it has %', needed, recommends USING ERRCODE = 'FI056';
	END IF;
	-- conflicting accepted mapping inside the same set (the unique indexes enforce it again at commit)
	IF EXISTS (
		SELECT 1 FROM public.identity_decision o
		WHERE o.id <> d.id AND o.status = 'accepted' AND o.mapping_set_id = p_mapping_set_id
			AND ((o.source_id = d.source_id AND o.entity_kind = d.entity_kind AND o.source_key = d.source_key AND o.id IS DISTINCT FROM d.supersedes_id)
				OR (d.subject_market_id IS NOT NULL AND o.subject_market_id = d.subject_market_id AND o.decision_kind = d.decision_kind AND o.id IS DISTINCT FROM d.supersedes_id))
	) THEN
		RAISE EXCEPTION 'a conflicting accepted decision already exists in this mapping set' USING ERRCODE = 'FI058';
	END IF;
	-- Replacing a decision of the SAME draft set closes the old one; replacing a decision of another set is lineage only,
	-- so that older sets stay intact and reactivating them is a true rollback.
	IF d.supersedes_id IS NOT NULL THEN
		SELECT * INTO old_row FROM public.identity_decision WHERE id = d.supersedes_id FOR UPDATE;
		IF FOUND AND old_row.status = 'accepted' AND old_row.mapping_set_id = p_mapping_set_id THEN
			UPDATE public.identity_decision
				SET status = 'superseded', closed_by = session_user, closed_at = clock_timestamp(), closed_reason = 'superseded by ' || d.id
				WHERE id = old_row.id;
			PERFORM public.identity_log_event('superseded', old_row.id, p_mapping_set_id, role_name, NULL, 'accepted', 'superseded', 'superseded by ' || d.id, '{}'::jsonb);
		END IF;
	END IF;
	UPDATE public.identity_decision
		SET status = 'accepted', mapping_set_id = p_mapping_set_id, accepted_by = session_user, accepted_at = clock_timestamp()
		WHERE id = d.id;
	PERFORM public.identity_log_event('accepted', d.id, p_mapping_set_id, role_name, NULL, 'proposed', 'accepted', NULL,
		jsonb_build_object('recommending_reviewers', recommends, 'required', needed));
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.mapping_set_activate(p_mapping_set_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	role_name text := public.identity_require_role('approver');
	s public.mapping_set%ROWTYPE;
	previous record;
	current_hash char(64);
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('fasalytics.mapping_set.activation', 0));
	SELECT * INTO s FROM public.mapping_set WHERE id = p_mapping_set_id FOR UPDATE;
	IF NOT FOUND THEN RAISE EXCEPTION 'mapping set not found' USING ERRCODE = 'FI050'; END IF;
	IF s.status = 'active' THEN
		RAISE EXCEPTION 'the mapping set is already active' USING ERRCODE = 'FI061';
	END IF;
	IF s.activation_requested_by IS NULL THEN
		RAISE EXCEPTION 'activating a mapping set requires a pending activation request' USING ERRCODE = 'FI064';
	END IF;
	IF session_user = s.created_by THEN
		RAISE EXCEPTION 'the creator of a mapping set cannot activate it' USING ERRCODE = 'FI065';
	END IF;
	IF session_user = s.activation_requested_by THEN
		RAISE EXCEPTION 'the approver who requested activation cannot authorize activation of the same request' USING ERRCODE = 'FI066';
	END IF;
	IF EXISTS (
		SELECT 1 FROM public.identity_decision d
		WHERE d.mapping_set_id = s.id
			AND d.status IN ('accepted', 'superseded')
			AND (d.accepted_by = session_user OR d.proposed_by = session_user)
	) OR EXISTS (
		SELECT 1 FROM public.identity_review_event e
		JOIN public.identity_decision d ON d.id = e.decision_id
		WHERE d.mapping_set_id = s.id
			AND d.status IN ('accepted', 'superseded')
			AND e.event_type IN ('proposed', 'reviewed', 'accepted')
			AND e.actor = session_user
	) THEN
		RAISE EXCEPTION 'the activating approver cannot have proposed, reviewed or accepted any decision in this mapping set' USING ERRCODE = 'FI067';
	END IF;
	current_hash := public.mapping_set_snapshot_hash(s.id);
	IF s.activation_snapshot_sha256 IS DISTINCT FROM current_hash THEN
		RAISE EXCEPTION 'the mapping set snapshot changed since activation was requested: cancel and re-request activation' USING ERRCODE = 'FI068';
	END IF;
	FOR previous IN SELECT id FROM public.mapping_set WHERE status = 'active' AND id <> s.id FOR UPDATE
	LOOP
		UPDATE public.mapping_set
			SET status = 'inactive',
				deactivated_by = session_user,
				deactivated_at = clock_timestamp(),
				activation_requested_by = NULL,
				activation_requested_at = NULL,
				activation_snapshot_sha256 = NULL
			WHERE id = previous.id;
		PERFORM public.identity_log_event('mapping_set_deactivated', NULL, previous.id, role_name, NULL, 'active', 'inactive', 'replaced by ' || s.id, '{}'::jsonb);
	END LOOP;
	UPDATE public.mapping_set
		SET status = 'active',
			activated_by = session_user,
			activated_at = clock_timestamp(),
			activation_count = activation_count + 1,
			activation_requested_by = NULL,
			activation_requested_at = NULL,
			activation_snapshot_sha256 = NULL
		WHERE id = s.id;
	PERFORM public.identity_log_event(
		'mapping_set_activated',
		NULL,
		s.id,
		role_name,
		NULL,
		s.status,
		'active',
		NULL,
		jsonb_build_object(
			'activation_requested_by', s.activation_requested_by,
			'activation_requested_at', s.activation_requested_at,
			'activation_snapshot_sha256', s.activation_snapshot_sha256
		)
	);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.mapping_set_deactivate(p_mapping_set_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	role_name text := public.identity_require_role('approver');
	s public.mapping_set%ROWTYPE;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('fasalytics.mapping_set.activation', 0));
	SELECT * INTO s FROM public.mapping_set WHERE id = p_mapping_set_id FOR UPDATE;
	IF NOT FOUND THEN RAISE EXCEPTION 'mapping set not found' USING ERRCODE = 'FI050'; END IF;
	IF s.status <> 'active' THEN
		RAISE EXCEPTION 'only an active mapping set can be deactivated (it is %)', s.status USING ERRCODE = 'FI062';
	END IF;
	UPDATE public.mapping_set
		SET status = 'inactive',
			deactivated_by = session_user,
			deactivated_at = clock_timestamp(),
			activation_requested_by = NULL,
			activation_requested_at = NULL,
			activation_snapshot_sha256 = NULL
		WHERE id = s.id;
	PERFORM public.identity_log_event('mapping_set_deactivated', NULL, s.id, role_name, NULL, 'active', 'inactive', NULL, '{}'::jsonb);
END
$$;
--> statement-breakpoint
COMMENT ON TABLE public.mapping_set IS 'Versioned group of accepted identity decisions. One active set at most; draft sets accept decisions; activation requires a pending request, snapshot hash verification and an independent activating approver.';
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_snapshot_hash(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_request_activation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_cancel_activation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.identity_accept(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_activate(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.mapping_set_deactivate(uuid) FROM PUBLIC;
