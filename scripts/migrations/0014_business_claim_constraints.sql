-- Upgrade 0013 claim schemas without guessing how to repair invalid data.
-- Any legacy row that would violate the new co-ownership or SMS invariants
-- blocks this migration and requires an explicit, user-directed resolution.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM business_ownership_claims AS claim
    LEFT JOIN business_claim_evidence AS evidence
      ON evidence.id = claim.selected_evidence_id
     AND evidence.claim_id = claim.id
    WHERE claim.selected_evidence_id IS NOT NULL
      AND evidence.id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot add claim evidence ownership constraint: selected evidence belongs to another claim or is missing';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM business_claim_challenges AS challenge
    LEFT JOIN business_claim_evidence AS evidence
      ON evidence.id = challenge.evidence_id
     AND evidence.claim_id = challenge.claim_id
    WHERE evidence.id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot add claim evidence ownership constraint: challenge evidence belongs to another claim or is missing';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM business_claim_challenges
    WHERE channel = 'sms' AND code_hash IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot add SMS code hash constraint: existing SMS challenges have code hashes';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'business_claim_evidence_id_claim_id_key'
      AND conrelid = 'business_claim_evidence'::regclass
  ) THEN
    ALTER TABLE business_claim_evidence
      ADD CONSTRAINT business_claim_evidence_id_claim_id_key UNIQUE (id, claim_id);
  END IF;
END $$;

ALTER TABLE business_ownership_claims
  DROP CONSTRAINT IF EXISTS business_ownership_claims_selected_evidence_id_fkey;

ALTER TABLE business_ownership_claims
  ADD CONSTRAINT business_ownership_claims_selected_evidence_id_fkey
  FOREIGN KEY (selected_evidence_id, id)
  REFERENCES business_claim_evidence(id, claim_id)
  ON DELETE SET NULL (selected_evidence_id);

ALTER TABLE business_claim_challenges
  DROP CONSTRAINT IF EXISTS business_claim_challenges_evidence_id_fkey;

ALTER TABLE business_claim_challenges
  DROP CONSTRAINT IF EXISTS business_claim_challenges_evidence_id_claim_id_fkey;

ALTER TABLE business_claim_challenges
  DROP CONSTRAINT IF EXISTS business_claim_challenges_evidence_claim_id_fkey;

ALTER TABLE business_claim_challenges
  ADD CONSTRAINT business_claim_challenges_evidence_claim_id_fkey
  FOREIGN KEY (evidence_id, claim_id)
  REFERENCES business_claim_evidence(id, claim_id)
  ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'business_claim_challenges'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%code_hash IS NULL%'
  ) THEN
    ALTER TABLE business_claim_challenges
      ADD CONSTRAINT business_claim_challenges_sms_code_hash_check
      CHECK (channel = 'email' OR code_hash IS NULL);
  END IF;
END $$;
