import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPool, query } from '../src/lib/db';

const root = process.cwd();
const fixture = {
  accounts: ['claim-upgrade-test-account-a', 'claim-upgrade-test-account-b'],
  claims: ['claim-upgrade-test-claim-a', 'claim-upgrade-test-claim-b'],
  contractors: ['claim-upgrade-test-contractor-a', 'claim-upgrade-test-contractor-b'],
  evidence: ['claim-upgrade-test-evidence-a', 'claim-upgrade-test-evidence-b'],
};

async function expectDatabaseRejection(operation: () => Promise<unknown>, description: string) {
  try {
    await operation();
  } catch {
    return;
  }
  throw new Error(`Expected database to reject ${description}`);
}

async function applyMigration(name: string, sql: string) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function applyOriginal0013State() {
  await query(`CREATE TABLE schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);

  const originalMigrations = [
    '0001_init.sql',
    '0002_region_slug.sql',
    '0003_ads_copy.sql',
    '0004_market_scans.sql',
    '0005_help_tickets.sql',
    '0006_ad_markets.sql',
    '0007_accounts.sql',
    '0008_quote_extensions.sql',
    '0009_message_sender.sql',
    '0010_contractor_contact_audit.sql',
    '0011_contractor_verification.sql',
    '0012_verified_transactions.sql',
  ];
  for (const migrationName of originalMigrations) {
    await applyMigration(
      migrationName,
      readFileSync(join(root, 'scripts', 'migrations', migrationName), 'utf8'),
    );
  }

  const original0013 = execFileSync(
    'git',
    ['show', '3cc07cb:scripts/migrations/0013_business_ownership_claims.sql'],
    { cwd: root, encoding: 'utf8' },
  );
  await applyMigration('0013_business_ownership_claims.sql', original0013);
}

async function clearFixtures() {
  await query('DELETE FROM business_ownership_claims WHERE id = ANY($1::text[])', [fixture.claims]);
  await query('DELETE FROM accounts WHERE id = ANY($1::text[])', [fixture.accounts]);
  await query('DELETE FROM contractors WHERE id = ANY($1::text[])', [fixture.contractors]);
}

async function seedFixtures() {
  await query(
    `INSERT INTO contractors (id, name, category)
     VALUES ($1, 'Claim upgrade contractor A', 'roofing'), ($2, 'Claim upgrade contractor B', 'roofing')`,
    fixture.contractors,
  );
  await query(
    `INSERT INTO accounts (id, role, email, password_hash, name)
     VALUES
       ($1, 'business', 'claim-upgrade-a@example.test', 'test-hash-a', 'Claim upgrade account A'),
       ($2, 'business', 'claim-upgrade-b@example.test', 'test-hash-b', 'Claim upgrade account B')`,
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
       ($1, $2, 'website', 'https://example.test/a', 'Contractor A', 'email', 'claim-upgrade-a@example.test', 'test-hmac-a', 'c***@example.test', true, 'Test fixture'),
       ($3, $4, 'website', 'https://example.test/b', 'Contractor B', 'email', 'claim-upgrade-b@example.test', 'test-hmac-b', 'c***@example.test', true, 'Test fixture')`,
    [fixture.evidence[0], fixture.claims[0], fixture.evidence[1], fixture.claims[1]],
  );
}

async function main() {
  await applyOriginal0013State();

  execFileSync(process.execPath, ['scripts/migrate.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });

  await clearFixtures();
  try {
    await seedFixtures();

    await expectDatabaseRejection(
      () => query(
        'UPDATE business_ownership_claims SET selected_evidence_id = $1 WHERE id = $2',
        [fixture.evidence[1], fixture.claims[0]],
      ),
      'a claim selecting evidence owned by another claim after upgrade',
    );

    await expectDatabaseRejection(
      () => query(
        `INSERT INTO business_claim_challenges
           (id, claim_id, evidence_id, channel, provider, expires_at)
         VALUES ('claim-upgrade-cross-claim-challenge', $1, $2, 'email', 'resend', now() + interval '5 minutes')`,
        [fixture.claims[0], fixture.evidence[1]],
      ),
      'a challenge using evidence owned by another claim after upgrade',
    );

    await expectDatabaseRejection(
      () => query(
        `INSERT INTO business_claim_challenges
           (id, claim_id, evidence_id, channel, provider, code_hash, expires_at)
         VALUES ('claim-upgrade-sms-code-hash-challenge', $1, $2, 'sms', 'telnyx', 'must-not-store-sms-code', now() + interval '5 minutes')`,
        [fixture.claims[0], fixture.evidence[0]],
      ),
      'an SMS challenge carrying an application code hash after upgrade',
    );

    console.log('PASS claim schema upgrade invariants');
  } finally {
    await clearFixtures();
  }
}

main().finally(() => getPool().end());
