import { query, getPool } from '../src/lib/db';

const fixture = {
  accounts: ['claim-schema-test-account-a', 'claim-schema-test-account-b'],
  claims: ['claim-schema-test-claim-a', 'claim-schema-test-claim-b'],
  contractors: ['claim-schema-test-contractor-a', 'claim-schema-test-contractor-b'],
  evidence: ['claim-schema-test-evidence-a', 'claim-schema-test-evidence-b'],
};

async function expectDatabaseRejection(operation: () => Promise<unknown>, description: string) {
  try {
    await operation();
  } catch {
    return;
  }
  throw new Error(`Expected database to reject ${description}`);
}

async function clearFixtures() {
  await query('DELETE FROM business_ownership_claims WHERE id = ANY($1::text[])', [fixture.claims]);
  await query('DELETE FROM accounts WHERE id = ANY($1::text[])', [fixture.accounts]);
  await query('DELETE FROM contractors WHERE id = ANY($1::text[])', [fixture.contractors]);
}

async function seedFixtures() {
  await query(
    `INSERT INTO contractors (id, name, category)
     VALUES ($1, 'Claim schema contractor A', 'roofing'), ($2, 'Claim schema contractor B', 'roofing')`,
    fixture.contractors,
  );
  await query(
    `INSERT INTO accounts (id, role, email, password_hash, name)
     VALUES
       ($1, 'business', 'claim-schema-a@example.test', 'test-hash-a', 'Claim schema account A'),
       ($2, 'business', 'claim-schema-b@example.test', 'test-hash-b', 'Claim schema account B')`,
    fixture.accounts,
  );
  await query(
    `INSERT INTO business_ownership_claims (id, account_id, contractor_id)
     VALUES ($1, $2, $3), ($4, $5, $6)`,
    [fixture.claims[0], fixture.accounts[0], fixture.contractors[0], fixture.claims[1], fixture.accounts[1], fixture.contractors[1]],
  );
  await query(
    `INSERT INTO business_claim_evidence
       (id, claim_id, source_type, source_url, source_title, contact_type, contact_value, contact_hash, contact_masked, is_eligible, eligibility_reason)
     VALUES
       ($1, $2, 'website', 'https://example.test/a', 'Contractor A', 'email', 'claim-schema-a@example.test', 'test-hmac-a', 'c***@example.test', true, 'Test fixture'),
       ($3, $4, 'website', 'https://example.test/b', 'Contractor B', 'email', 'claim-schema-b@example.test', 'test-hmac-b', 'c***@example.test', true, 'Test fixture')`,
    [fixture.evidence[0], fixture.claims[0], fixture.evidence[1], fixture.claims[1]],
  );
}

async function main() {
  const tables = await query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [[
      'business_ownership_claims',
      'business_claim_evidence',
      'business_claim_challenges',
      'business_claim_audit_events',
    ]],
  );
  if (tables.length !== 4) throw new Error(`Expected 4 claim tables, found ${tables.length}`);
  console.log('PASS claim schema exists');

  await clearFixtures();
  try {
    await seedFixtures();

    await expectDatabaseRejection(
      () => query(
        'UPDATE business_ownership_claims SET selected_evidence_id = $1 WHERE id = $2',
        [fixture.evidence[1], fixture.claims[0]],
      ),
      'a claim selecting evidence owned by another claim',
    );

    await expectDatabaseRejection(
      () => query(
        `INSERT INTO business_claim_challenges
           (id, claim_id, evidence_id, channel, provider, expires_at)
         VALUES ('claim-schema-test-cross-claim-challenge', $1, $2, 'email', 'resend', now() + interval '5 minutes')`,
        [fixture.claims[0], fixture.evidence[1]],
      ),
      'a challenge using evidence owned by another claim',
    );

    await expectDatabaseRejection(
      () => query(
        `INSERT INTO business_claim_challenges
           (id, claim_id, evidence_id, channel, provider, code_hash, expires_at)
         VALUES ('claim-schema-test-sms-code-hash-challenge', $1, $2, 'sms', 'telnyx', 'must-not-store-sms-code', now() + interval '5 minutes')`,
        [fixture.claims[0], fixture.evidence[0]],
      ),
      'an SMS challenge carrying an application code hash',
    );

    console.log('PASS claim schema invariants');
  } finally {
    await clearFixtures();
  }
}

main().finally(() => getPool().end());
