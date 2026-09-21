CREATE TABLE specialty_handoffs (
 id uuid PRIMARY KEY,intake_id uuid NOT NULL REFERENCES specialty_intakes(id) ON DELETE CASCADE,
 revision integer NOT NULL,code_hash text NOT NULL UNIQUE,pending_hash text UNIQUE,
 provider_ids jsonb NOT NULL,expires_at timestamptz NOT NULL,staged_at timestamptz,
 account_id text REFERENCES accounts(id),quote_id text REFERENCES quote_requests(id),
 consent_version text,confirmed_at timestamptz
);
