-- FASALYTICS — Idempotent 19-Market Telangana Reclassification Script (Milestone 15.0 / 15.1)
--
-- Reclassifies the exact 19 confirmed Telangana markets from ANDHRA PRADESH (LGD 28) to
-- TELANGANA (LGD 36) with their verified canonical Telangana district UUIDs.
--
-- Guarantees:
--   - Runs inside a single transaction; ANY precondition mismatch raises an exception and rolls back.
--   - 100% idempotent: a market already in TELANGANA with the exact target district_id is skipped.
--   - Preserves market UUIDs, name, normalized_name, disambiguator, and all historical/OGD observations.
--   - Leaves all 8 unresolved markets untouched:
--       Asifabad, Gajwel, Hanmarkonda(Rythu Bazar), Jainath,
--       Karimnagar, Karimnagar(Rythu Bazar), Mancharial, Nizamabad.
--
-- Do NOT run against development (already applied in Milestone 15.1) or production without a fresh
-- verified backup and explicit approval.

BEGIN;

DO $$
DECLARE
  v_ap_state_id constant uuid := '0c6b4cb6-2e5c-431c-aee7-d18abd0cec0c';
  v_tg_state_id constant uuid := 'f7b46134-e69d-41e8-bad4-aa91ff14f351';
  v_bad_count   integer;
  v_updated     integer;
  v_post_ok     integer;
  v_unresolved  integer;
BEGIN
  -- 1. Verify state identities.
  IF NOT EXISTS (
    SELECT 1 FROM public.states WHERE id = v_ap_state_id AND lgd_code = '28'
  ) THEN
    RAISE EXCEPTION 'Precondition failed: ANDHRA PRADESH (LGD 28) state UUID mismatch.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.states WHERE id = v_tg_state_id AND lgd_code = '36'
  ) THEN
    RAISE EXCEPTION 'Precondition failed: TELANGANA (LGD 36) state UUID mismatch.';
  END IF;

  -- 2. Stage the exact 19 verified mappings from Milestone 15.0 / 15.1.
  CREATE TEMP TABLE _tg_reclass_targets (
    market_id      uuid PRIMARY KEY,
    expected_name  text NOT NULL,
    expected_norm  text NOT NULL,
    expected_disamb text NOT NULL,
    district_id    uuid NOT NULL
  ) ON COMMIT DROP;

  INSERT INTO _tg_reclass_targets (market_id, expected_name, expected_norm, expected_disamb, district_id) VALUES
    ('febff832-b77d-4fef-ad5d-5d85c4ae2474', 'Adilabad(Rythu Bazar)',     'adilabad(rythu bazar)',     'src-district:adilabad',    '20150178-67a2-4a25-a35e-b989605ddae7'),
    ('b361694d-f6c4-414e-87f5-5d86c3f495b1', 'Bhainsa',                   'bhainsa',                   'src-district:adilabad',    '87dbc9a3-30c9-4e6b-b83f-3b50e3cd2b26'),
    ('f16ffb69-e0f8-4b76-838e-db213378c4cc', 'Bowenpally',                'bowenpally',                'src-district:hyderabad',   '8e6e56d6-6980-4234-853c-3a5253a93239'),
    ('16c2c461-0d09-4494-b818-cb95b4150bf1', 'Devarakadra',               'devarakadra',               'src-district:mahbubnagar', 'b40d063c-402b-4468-8550-0565e88078a3'),
    ('ec11c87e-107a-4f07-bc7b-ab736286f009', 'Erragadda(Rythu Bazar)',    'erragadda(rythu bazar)',    'src-district:hyderabad',   '8e6e56d6-6980-4234-853c-3a5253a93239'),
    ('88441513-23dc-45af-b136-00223f73d419', 'Gudimalkapur',              'gudimalkapur',              'src-district:hyderabad',   '8e6e56d6-6980-4234-853c-3a5253a93239'),
    ('7dd01ec2-c3d3-45c9-bdda-b5ea371fe042', 'Kalwakurthy',               'kalwakurthy',               'src-district:mahbubnagar', '2fcf266e-a986-4b7b-9b65-e327593dbda0'),
    ('469c6c02-a342-4472-8a8f-b52d9882814c', 'L B Nagar',                 'l b nagar',                 'src-district:hyderabad',   '923fac7b-068a-4acf-bc4b-c02a0416b2fb'),
    ('abcc5904-b35d-4953-bbd8-4003491f21a3', 'Mahabubnagar(Rythu Bazar)', 'mahabubnagar(rythu bazar)', 'src-district:mahbubnagar', 'b40d063c-402b-4468-8550-0565e88078a3'),
    ('8de685b8-450b-41f0-8cd7-6b1efe01737c', 'Mahboob Manison',           'mahboob manison',           'src-district:hyderabad',   '8e6e56d6-6980-4234-853c-3a5253a93239'),
    ('2291c96c-b041-4692-851d-0e3f8a2aa87a', 'Miryalguda(Rythu Bazar)',   'miryalguda(rythu bazar)',   'src-district:nalgonda',    '794ba65d-fec6-4adc-bf4d-7d8ef7a34550'),
    ('3eed4034-dcb3-4808-ad3f-eddb215abc7a', 'Sadasivpet',                'sadasivpet',                'src-district:medak',       'ea9ec53c-55c9-45cd-a3f9-b0130d2d6b59'),
    ('9dc49f9a-eaea-4cc2-997a-633c9c1a1fc5', 'Sangareddy',                'sangareddy',                'src-district:medak',       'ea9ec53c-55c9-45cd-a3f9-b0130d2d6b59'),
    ('a5975f93-3f90-475f-a79c-58d41e16896a', 'Shadnagar',                 'shadnagar',                 'src-district:mahbubnagar', '923fac7b-068a-4acf-bc4b-c02a0416b2fb'),
    ('d37e9ce6-85fd-46c6-8aaf-9af2fdc0f140', 'Siddipet(Rythu Bazar)',     'siddipet(rythu bazar)',     'src-district:medak',       '3fdc813c-6a77-4cb5-b33d-353f7621d4d5'),
    ('12f19061-f1b1-4374-9fac-e660e82e9f7f', 'Vantamamidi',               'vantamamidi',               'src-district:medak',       '3fdc813c-6a77-4cb5-b33d-353f7621d4d5'),
    ('6fbdf04c-a611-47f0-92d0-fccd836e0df3', 'Venkateswarnagar',          'venkateswarnagar',          'src-district:nalgonda',    '794ba65d-fec6-4adc-bf4d-7d8ef7a34550'),
    ('858b22dc-4ddf-4a1a-bd1c-3cbc14948319', 'Warangal',                  'warangal',                  'src-district:warangal',    '77ecc8df-7ade-429f-8ee4-9595a8dce155'),
    ('68ec6a64-7c8a-4e00-9798-d3546f641a30', 'Zaheerabad',                'zaheerabad',                'src-district:medak',       'ea9ec53c-55c9-45cd-a3f9-b0130d2d6b59');

  -- 3. Verify every target district exists and belongs to TELANGANA (LGD 36).
  SELECT count(*) INTO v_bad_count
  FROM (SELECT DISTINCT district_id FROM _tg_reclass_targets) t
  LEFT JOIN public.districts d ON d.id = t.district_id AND d.state_id = v_tg_state_id
  WHERE d.id IS NULL;
  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'Precondition failed: % target district UUID(s) missing or not in TELANGANA.', v_bad_count;
  END IF;

  -- 4. Verify all 19 markets exist with exact identity fields and are in EITHER expected pre-state
  --    (AP + NULL district) OR expected post-state (TG + exact target district_id).
  SELECT count(*) INTO v_bad_count
  FROM _tg_reclass_targets t
  LEFT JOIN public.markets m ON m.id = t.market_id
  WHERE m.id IS NULL
     OR m.normalized_name <> t.expected_norm
     OR m.disambiguator <> t.expected_disamb
     OR NOT (
          (m.state_id = v_ap_state_id AND m.district_id IS NULL)
       OR (m.state_id = v_tg_state_id AND m.district_id = t.district_id)
     );
  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'Precondition failed: % target market row(s) missing or in unexpected state/identity.', v_bad_count;
  END IF;

  -- 5. Apply update ONLY to pending rows (idempotent on re-run).
  UPDATE public.markets m
  SET state_id    = v_tg_state_id,
      district_id = t.district_id
  FROM _tg_reclass_targets t
  WHERE m.id = t.market_id
    AND m.state_id = v_ap_state_id
    AND m.district_id IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  -- 6. Post-check: all 19 are now in TELANGANA with exact target district_id.
  SELECT count(*) INTO v_post_ok
  FROM _tg_reclass_targets t
  JOIN public.markets m ON m.id = t.market_id
  WHERE m.state_id = v_tg_state_id
    AND m.district_id = t.district_id;
  IF v_post_ok <> 19 THEN
    RAISE EXCEPTION 'Post-check failed: expected 19 reclassified markets, found %.', v_post_ok;
  END IF;

  -- 7. Post-check: the 8 unresolved markets remain in ANDHRA PRADESH with NULL district_id (if present).
  SELECT count(*) INTO v_unresolved
  FROM public.markets m
  WHERE m.id IN (
    'c487fe5b-bbf1-4ff8-aee4-4fb7b21b6c0d', -- Asifabad
    '2774b2cf-cc49-4c96-b75f-d53f0c80e661', -- Gajwel
    '32e70f31-4ad5-4c79-a71f-fffdd97ed637', -- Hanmarkonda(Rythu Bazar)
    '55119fe7-7dd8-483b-949c-1e3203189f20', -- Jainath
    '584a8688-98c2-456a-87bf-de5ccd23bd9e', -- Karimnagar
    '2ac48cb6-f2d0-4fb9-8991-ebde7159fb63', -- Karimnagar(Rythu Bazar)
    'c9eb86c9-bca2-4704-9967-6e8ddf60781b', -- Mancharial
    '614aa3d0-b7db-47ee-9453-fec2ee7fb398'  -- Nizamabad
  )
    AND NOT (m.state_id = v_ap_state_id AND m.district_id IS NULL);
  IF v_unresolved > 0 THEN
    RAISE EXCEPTION 'Post-check failed: % unresolved market(s) were altered.', v_unresolved;
  END IF;

  RAISE NOTICE 'Telangana reclassification complete: % row(s) updated, %/19 verified in TELANGANA.', v_updated, v_post_ok;
END $$;

COMMIT;
