-- Redirects always point directly at a live contractor. Keep original
-- snapshots even when the destination itself is later consolidated.
CREATE TABLE listing_redirects (
  old_id text PRIMARY KEY,
  target_id text NOT NULL REFERENCES contractors(id) ON DELETE RESTRICT,
  retired jsonb NOT NULL,
  kept_before jsonb NOT NULL,
  merged_at timestamptz NOT NULL DEFAULT now(),
  CHECK (old_id <> target_id)
);
CREATE INDEX listing_redirect_target ON listing_redirects(target_id);

CREATE TABLE distinct_listings (
  first_id text REFERENCES contractors(id) ON DELETE CASCADE,
  second_id text REFERENCES contractors(id) ON DELETE CASCADE,
  first_version text NOT NULL,
  second_version text NOT NULL,
  PRIMARY KEY(first_id,second_id)
);
