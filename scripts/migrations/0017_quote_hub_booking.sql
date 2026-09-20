-- Keep source information and a durable Hub request separate from display status.
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS job_details jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS quote_photos (
  id uuid PRIMARY KEY,
  quote_request_id text NOT NULL REFERENCES quote_requests(id) ON DELETE CASCADE,
  filename text NOT NULL,
  content_hash text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (quote_request_id, content_hash)
);
CREATE INDEX IF NOT EXISTS quote_photos_quote_idx ON quote_photos(quote_request_id);

CREATE TABLE IF NOT EXISTS quote_hub_bookings (
  quote_request_id text PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
  request_id uuid NOT NULL UNIQUE,
  contractor_id text NOT NULL REFERENCES contractors(id),
  destination jsonb NOT NULL,
  payload jsonb NOT NULL,
  input jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','confirmed','rejected')),
  receipt jsonb,
  error_message text,
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'confirmed') = (receipt IS NOT NULL))
);
