CREATE TABLE specialty_intakes (
 id uuid PRIMARY KEY,request_id uuid NOT NULL,source_site text NOT NULL CHECK(source_site='junkremoval.net'),
 secret_hash text NOT NULL CHECK(secret_hash ~ '^[0-9a-f]{64}$'),zip text NOT NULL CHECK(zip ~ '^[0-9]{5}$'),
 current_revision integer NOT NULL DEFAULT 1 CHECK(current_revision>=1),
 consumer_id text REFERENCES accounts(id),quote_id text UNIQUE REFERENCES quote_requests(id),
 created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 UNIQUE(source_site,request_id)
);
CREATE TABLE specialty_intake_revisions (
 intake_id uuid NOT NULL REFERENCES specialty_intakes(id) ON DELETE CASCADE,revision integer NOT NULL,
 snapshot jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(intake_id,revision)
);
CREATE TABLE specialty_intake_photos (
 id uuid PRIMARY KEY,intake_id uuid NOT NULL REFERENCES specialty_intakes(id) ON DELETE CASCADE,
 filename text NOT NULL,bytes bytea NOT NULL,content_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(intake_id,content_hash)
);
CREATE TABLE specialty_intake_estimates (
 intake_id uuid NOT NULL,revision integer NOT NULL,request_id uuid NOT NULL UNIQUE,job_id text,
 state text NOT NULL DEFAULT 'pending',result jsonb,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(intake_id,revision),FOREIGN KEY(intake_id,revision) REFERENCES specialty_intake_revisions(intake_id,revision) ON DELETE CASCADE
);
CREATE TABLE specialty_quotas (bucket text NOT NULL,day date NOT NULL DEFAULT current_date,uses integer NOT NULL CHECK(uses>0),PRIMARY KEY(bucket,day));
CREATE INDEX specialty_intakes_expiry ON specialty_intakes(expires_at) WHERE quote_id IS NULL;
