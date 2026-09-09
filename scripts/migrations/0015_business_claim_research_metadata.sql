-- Preserve private research metadata separately from claimant projections.
ALTER TABLE business_ownership_claims
  ADD COLUMN IF NOT EXISTS ai_conflicts jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS grounding_citations jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE business_ownership_claims
  ALTER COLUMN ai_conflicts SET NOT NULL,
  ALTER COLUMN ai_conflicts SET DEFAULT '[]'::jsonb,
  ALTER COLUMN grounding_citations SET NOT NULL,
  ALTER COLUMN grounding_citations SET DEFAULT '[]'::jsonb,
  ADD CONSTRAINT business_claims_ai_conflicts_array CHECK (jsonb_typeof(ai_conflicts) = 'array'),
  ADD CONSTRAINT business_claims_grounding_citations_array CHECK (jsonb_typeof(grounding_citations) = 'array');
