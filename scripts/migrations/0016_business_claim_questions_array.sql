-- The original 0013 JSONB column allowed objects/scalars. Refuse an upgrade
-- containing malformed legacy questions rather than treating them as resolved
-- or rewriting potentially important ownership-review evidence.
ALTER TABLE business_ownership_claims
  ALTER COLUMN ai_questions SET NOT NULL,
  ADD CONSTRAINT business_claims_ai_questions_array
    CHECK (jsonb_typeof(ai_questions) = 'array');
