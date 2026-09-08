-- Business ownership claims are fail-closed: a business account is linked to a
-- contractor only after independently sourced evidence and a successful challenge.

CREATE TABLE IF NOT EXISTS business_ownership_claims (
  id                    text PRIMARY KEY,
  account_id            text NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  contractor_id         text NOT NULL REFERENCES contractors(id) ON DELETE RESTRICT,
  status                text NOT NULL DEFAULT 'pending_research'
                        CHECK (status IN ('pending_research', 'researching', 'challenge_pending', 'needs_review', 'verified', 'rejected', 'failed')),
  ai_confidence         text CHECK (ai_confidence IN ('high', 'medium', 'low')),
  ai_summary            text,
  ai_model              text,
  ai_questions          jsonb NOT NULL DEFAULT '[]'::jsonb,
  selected_evidence_id  text,
  decision_actor        text CHECK (decision_actor IN ('automatic', 'admin')),
  decision_note         text,
  reviewed_by           text,
  research_started_at   timestamptz,
  research_completed_at timestamptz,
  verified_at           timestamptz,
  rejected_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS business_claim_evidence (
  id                 text PRIMARY KEY,
  claim_id           text NOT NULL REFERENCES business_ownership_claims(id) ON DELETE CASCADE,
  source_type        text NOT NULL
                     CHECK (source_type IN ('website', 'facebook', 'instagram', 'government', 'other_authoritative')),
  source_url         text NOT NULL,
  source_title       text NOT NULL,
  contact_type       text CHECK (contact_type IN ('email', 'phone')),
  contact_value      text,
  contact_hash       text,
  contact_masked     text,
  is_eligible        boolean NOT NULL DEFAULT false,
  eligibility_reason text NOT NULL DEFAULT '',
  observed_at        timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (contact_type IS NULL AND contact_value IS NULL AND contact_hash IS NULL AND contact_masked IS NULL)
    OR
    (contact_type IS NOT NULL AND contact_value IS NOT NULL AND contact_hash IS NOT NULL AND contact_masked IS NOT NULL)
  ),
  UNIQUE (id, claim_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'business_ownership_claims_selected_evidence_id_fkey'
      AND conrelid = 'business_ownership_claims'::regclass
  ) THEN
    ALTER TABLE business_ownership_claims
      ADD CONSTRAINT business_ownership_claims_selected_evidence_id_fkey
      FOREIGN KEY (selected_evidence_id, id)
      REFERENCES business_claim_evidence(id, claim_id)
      ON DELETE SET NULL (selected_evidence_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS business_claim_challenges (
  id                 text PRIMARY KEY,
  claim_id           text NOT NULL REFERENCES business_ownership_claims(id) ON DELETE CASCADE,
  evidence_id        text NOT NULL,
  channel            text NOT NULL CHECK (channel IN ('email', 'sms')),
  provider           text NOT NULL CHECK (provider IN ('resend', 'telnyx')),
  provider_reference text,
  code_hash          text,
  status             text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'sent', 'verified', 'expired', 'failed', 'attempts_exceeded')),
  attempt_count      integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  expires_at         timestamptz NOT NULL,
  sent_at            timestamptz,
  verified_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (channel = 'email' AND provider = 'resend')
    OR
    (channel = 'sms' AND provider = 'telnyx')
  ),
  CHECK (channel = 'email' OR code_hash IS NULL),
  FOREIGN KEY (evidence_id, claim_id)
    REFERENCES business_claim_evidence(id, claim_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS business_claim_audit_events (
  id           text PRIMARY KEY,
  claim_id     text NOT NULL REFERENCES business_ownership_claims(id) ON DELETE RESTRICT,
  actor_type   text NOT NULL CHECK (actor_type IN ('account', 'automatic', 'admin', 'system')),
  actor_id     text,
  event_type   text NOT NULL,
  safe_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_verified_account_per_listing
  ON accounts (listing_id)
  WHERE role = 'business' AND verification_status = 'verified' AND listing_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_claim_per_account
  ON business_ownership_claims (account_id)
  WHERE status IN ('pending_research','researching','challenge_pending','needs_review','failed');

CREATE INDEX IF NOT EXISTS idx_business_claims_admin_queue
  ON business_ownership_claims (status, updated_at DESC);
