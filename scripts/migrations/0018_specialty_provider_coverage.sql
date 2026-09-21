-- Additive evidence; existing blended directory ratings are not migrated into sourced claims.
CREATE TABLE specialty_recommendation_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  minimum_rating numeric CHECK (minimum_rating BETWEEN 0 AND 5),
  minimum_count integer CHECK (minimum_count >= 1),
  freshness_days integer CHECK (freshness_days BETWEEN 1 AND 730),
  CHECK (NOT enabled OR (minimum_rating IS NOT NULL AND minimum_count IS NOT NULL AND freshness_days IS NOT NULL))
);
INSERT INTO specialty_recommendation_policy(singleton) VALUES(true);
CREATE TABLE specialty_provider_evidence (
  contractor_id text PRIMARY KEY REFERENCES contractors(id) ON DELETE CASCADE,
  ownership text NOT NULL CHECK (ownership IN ('locally-owned','family-owned','unknown','corporate')),
  ownership_url text, ownership_checked_at timestamptz,
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  coverage_checked_at timestamptz
);
CREATE TABLE specialty_provider_zips (
  contractor_id text NOT NULL REFERENCES specialty_provider_evidence(contractor_id) ON DELETE CASCADE,
  zip text NOT NULL CHECK (zip ~ '^[0-9]{5}$'), PRIMARY KEY(contractor_id,zip)
);
CREATE INDEX specialty_provider_zip_lookup ON specialty_provider_zips(zip);
CREATE TABLE specialty_provider_reviews (
  contractor_id text NOT NULL REFERENCES specialty_provider_evidence(contractor_id) ON DELETE CASCADE,
  source text NOT NULL, rating numeric NOT NULL CHECK (rating BETWEEN 0 AND 5),
  review_count integer NOT NULL CHECK (review_count >= 0), source_url text NOT NULL,
  checked_at timestamptz NOT NULL, PRIMARY KEY(contractor_id,source)
);
