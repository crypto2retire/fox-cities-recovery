-- Records outlive redirects, including after an undo and a later re-merge.
CREATE TABLE listing_merge_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  old_id text NOT NULL,
  kept_id text NOT NULL,
  retired jsonb NOT NULL,
  kept_before jsonb NOT NULL,
  kept_after jsonb,
  review_ids text[] NOT NULL DEFAULT '{}',
  location_ids text[] NOT NULL DEFAULT '{}',
  prior_aliases text[] NOT NULL DEFAULT '{}',
  merged_at timestamptz NOT NULL,
  undone_at timestamptz,
  CHECK (old_id <> kept_id)
);
CREATE UNIQUE INDEX active_listing_merge ON listing_merge_history(old_id) WHERE undone_at IS NULL;
CREATE INDEX listing_merge_destination ON listing_merge_history(kept_id,id) WHERE undone_at IS NULL;

-- Earlier merges did not record moved IDs. Only the manually audited CR Fochs
-- merge has a known post-merge snapshot and no transferred reviews or locations.
INSERT INTO listing_merge_history(old_id,kept_id,retired,kept_before,kept_after,merged_at)
SELECT r.old_id,r.kept_before->>'id',r.retired,r.kept_before,
  CASE WHEN r.old_id='cr-fochs-electrical-contractors-fox-crossing-wi'
    AND r.target_id='cr-fochs-electrical'
    AND c.updated_at='2026-12-27T07:43:17.688408Z' THEN to_jsonb(c) END,
  r.merged_at
FROM listing_redirects r JOIN contractors c ON c.id=r.target_id
ORDER BY r.merged_at;
