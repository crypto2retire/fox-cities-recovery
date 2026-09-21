ALTER TABLE contractors ADD COLUMN IF NOT EXISTS state text CHECK (state IS NULL OR state ~ '^[A-Z]{2}$');
UPDATE contractors c SET state=upper(r.state) FROM regions r WHERE c.region_id=r.id AND c.state IS NULL AND r.state ~* '^[A-Z]{2}$';
