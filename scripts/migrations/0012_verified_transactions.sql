-- Bind hiring, business completion confirmation, and reviews to one transaction.
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS hired_contractor_id text REFERENCES contractors(id) ON DELETE SET NULL;
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS consumer_hired_at timestamptz;
ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS business_completed_at timestamptz;

ALTER TABLE reviews ADD COLUMN IF NOT EXISTS quote_request_id text REFERENCES quote_requests(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_verified_transaction
  ON reviews(quote_request_id)
  WHERE quote_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quote_requests_hired_contractor
  ON quote_requests(hired_contractor_id);
