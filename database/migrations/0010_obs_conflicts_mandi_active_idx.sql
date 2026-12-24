CREATE INDEX IF NOT EXISTS "obs_conflicts_mandi_active_idx"
  ON "public"."observation_conflicts" ("mandi_observation_id")
  WHERE ("fact_type" = 'mandi_price' AND "status" <> 'dismissed');
