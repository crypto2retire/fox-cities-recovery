import { query, getPool } from '../src/lib/db';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ClaimResearchDecision } from '../src/lib/business-claim-policy';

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

async function expectReject(run: () => Promise<unknown>, fragment: string) {
  let rejected = false;
  try { await run(); } catch (error) {
    rejected = true;
    assert.ok(String(error).toLowerCase().includes(fragment.toLowerCase()), String(error));
  }
  assert.ok(rejected, `Expected rejection containing ${fragment}`);
}

async function lifecycleTests() {
  const {
    createBusinessClaim, getCurrentClaimForAccount, saveResearchDecision,
    getAdminClaimQueue, getAdminClaimDetail, activateVerifiedClaim,
    adminDecideClaim, redactBusinessClaim, appendClaimAudit,
  } = await import('../src/lib/business-claims');
  for (const id of ['consumer', 'business', 'rival', 'reviewer', 'rejected', 'rollback', 'no-evidence']) {
    await query(`INSERT INTO accounts (id, role, email, password_hash) VALUES ($1,$2,$3,$4)`,
      [id, id === 'consumer' ? 'consumer' : 'business', `${id}@example.test`, 'fixture-only']);
  }
  for (const id of ['listing', 'other', 'review-listing', 'rejected-listing', 'rollback-listing', 'empty-listing']) {
    await query('INSERT INTO contractors (id, name, category) VALUES ($1,$2,$3)', [id, id, 'roofing']);
  }
  const decision: ClaimResearchDecision = {
    status: 'challenge_pending', confidence: 'high', summary: 'Official contact found', model: 'test-research-model',
    questions: [], conflicts: [], citations: [{ url: 'https://official.example.test/contact', title: 'Official business' }],
    contacts: [{ type: 'email', value: ' Office@Example.Test ', sourceType: 'website',
      sourceUrl: 'https://official.example.test/contact', sourceTitle: 'Official contact', official: true,
      active: true, isEligible: true, eligibilityReason: 'Official grounded contact' }],
  };
  await expectReject(() => createBusinessClaim('consumer', 'listing'), 'business account');
  await expectReject(() => createBusinessClaim('business', 'absent'), 'listing');
  const claim = await createBusinessClaim('business', 'listing');
  assert.equal(claim.status, 'pending_research');
  await expectReject(() => createBusinessClaim('business', 'other'), 'active claim');
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'missing_challenge'), 'challenge');
  assert.equal(await getCurrentClaimForAccount('rival'), null);
  assert.equal(await getCurrentClaimForAccount("business' OR true --"), null);
  await expectReject(() => redactBusinessClaim(claim.id, 'Retention request'), 'terminal');
  await saveResearchDecision(claim.id, decision);
  const detail = await getAdminClaimDetail(claim.id);
  assert.ok(detail);
  assert.equal(detail.claim.aiModel, 'test-research-model');
  assert.equal(detail.claim.aiConfidence, 'high');
  assert.deepEqual(detail.citations, decision.citations);
  const evidence = (await query<{ id: string; contact_value: string; contact_hash: string }>(
    'SELECT id, contact_value, contact_hash FROM business_claim_evidence WHERE claim_id=$1', [claim.id]))[0];
  assert.equal(evidence.contact_value, 'office@example.test');
  assert.match(evidence.contact_hash, /^[a-f0-9]{64}$/);
  const safe = await getCurrentClaimForAccount('business');
  assert.equal(safe?.status, 'challenge_pending');
  assert.equal(safe?.evidence[0].contactMasked, 'o***e@example.test');
  const serialized = JSON.stringify(safe);
  for (const secret of ['office@example.test', evidence.contact_hash, 'citations', 'aiQuestions', 'accountId', 'providerReference']) {
    assert.ok(!serialized.includes(secret), `Claimant projection leaked ${secret}`);
  }
  await query('UPDATE business_claim_evidence SET source_url=$2,source_title=$3 WHERE id=$1',
    [evidence.id, 'https://official.example.test/contact?email=office@example.test', 'Contact office@example.test']);
  assert.ok(!JSON.stringify(await getCurrentClaimForAccount('business')).includes('office@example.test'), 'Source metadata cannot leak a raw contact');
  async function challenge(claimId: string, evidenceId: string, id: string, status = 'verified') {
    await query(`UPDATE business_ownership_claims SET selected_evidence_id=$1 WHERE id=$2`, [evidenceId, claimId]);
    await query(`INSERT INTO business_claim_challenges
      (id,claim_id,evidence_id,channel,provider,provider_reference,code_hash,status,expires_at,verified_at)
      VALUES ($1,$2,$3,'email','resend','private-provider-reference','private-code-hash',$4,now()+interval '5 minutes',now())`,
    [id, claimId, evidenceId, status]);
  }
  await challenge(claim.id, evidence.id, 'challenge-main', 'sent');
  await expectReject(() => activateVerifiedClaim(claim.id, 'rival', 'challenge-main'), 'claim');
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'challenge');
  await query("UPDATE business_claim_challenges SET status='verified' WHERE id='challenge-main'");
  await query("UPDATE business_claim_challenges SET expires_at=now()-interval '1 minute' WHERE id='challenge-main'");
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'challenge');
  await query("UPDATE business_claim_challenges SET expires_at=now()+interval '5 minutes' WHERE id='challenge-main'");
  await query('UPDATE business_ownership_claims SET selected_evidence_id=NULL WHERE id=$1', [claim.id]);
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'evidence');
  await query('UPDATE business_ownership_claims SET selected_evidence_id=$2 WHERE id=$1', [claim.id, evidence.id]);
  await query("UPDATE business_claim_evidence SET is_eligible=false WHERE id=$1", [evidence.id]);
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'evidence');
  await query("UPDATE business_claim_evidence SET is_eligible=true WHERE id=$1", [evidence.id]);
  await query("UPDATE business_ownership_claims SET ai_confidence='medium' WHERE id=$1", [claim.id]);
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'confidence');
  await query("UPDATE business_ownership_claims SET ai_confidence='high' WHERE id=$1", [claim.id]);
  // Reproduce values accepted by the original 0013 JSONB column. An object's
  // missing length (or a scalar's falsy length) must never mean no questions.
  await query('ALTER TABLE business_ownership_claims DROP CONSTRAINT IF EXISTS business_claims_ai_questions_array');
  for (const invalidQuestions of [{ unresolved: 'Identity conflict' }, '', 0, false, null, ['Unresolved identity']]) {
    await query('UPDATE business_ownership_claims SET ai_questions=$2::jsonb WHERE id=$1', [claim.id, JSON.stringify(invalidQuestions)]);
    await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-main'), 'confidence');
    assert.equal((await query('SELECT listing_id FROM accounts WHERE id=$1', ['business']))[0].listing_id, null);
    assert.equal((await getCurrentClaimForAccount('business'))?.status, 'challenge_pending');
    assert.ok(!(await getAdminClaimDetail(claim.id))?.audit.some((event) => event.eventType === 'claim_verified'));
  }
  await query("UPDATE business_ownership_claims SET ai_questions='[]'::jsonb WHERE id=$1", [claim.id]);
  await query(readFileSync(join(process.cwd(), 'scripts/migrations/0016_business_claim_questions_array.sql'), 'utf8'));
  const rival = await createBusinessClaim('rival', 'listing');
  await saveResearchDecision(rival.id, decision);
  const rivalEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [rival.id]))[0];
  await challenge(rival.id, rivalEvidence.id, 'challenge-rival');
  await expectReject(() => activateVerifiedClaim(claim.id, 'business', 'challenge-rival'), 'challenge');
  const outcomes = await Promise.allSettled([
    activateVerifiedClaim(claim.id, 'business', 'challenge-main'),
    activateVerifiedClaim(rival.id, 'rival', 'challenge-rival'),
  ]);
  assert.ok(outcomes.every((outcome) => outcome.status === 'fulfilled'), JSON.stringify(outcomes));
  const states = outcomes.map((outcome) => outcome.status === 'fulfilled' ? outcome.value.status : 'error').sort();
  assert.deepEqual(states, ['needs_review', 'verified']);
  const owners = await query<{id:string}>("SELECT id FROM accounts WHERE listing_id='listing' AND verification_status='verified'");
  assert.equal(owners.length, 1);
  const winner = owners[0].id === 'business' ? claim : rival;
  const loser = winner.id === claim.id ? rival : claim;
  await expectReject(() => createBusinessClaim(owners[0].id, 'other'), 'verified');
  await expectReject(() => saveResearchDecision(winner.id, decision), 'state');
  assert.equal((await adminDecideClaim(loser.id, 'approve', 'Reviewed competing ownership')).status, 'needs_review');
  assert.ok((await getAdminClaimDetail(loser.id))?.audit.some((event) => event.actorType === 'admin' && event.safeDetails?.action === 'approve'),
    'Even an escalated administrator decision must record its actor and action');
  await expectReject(() => appendClaimAudit(winner.id, { actorType: 'system', eventType: 'custom', safeDetails: { contact_value: 'secret@example.test' } }), 'safe');
  await appendClaimAudit(winner.id, { actorType: 'system', eventType: 'retention_checked', safeDetails: { count: 1 } });
  await query('UPDATE business_claim_evidence SET source_url=$2,source_title=$3,eligibility_reason=$4 WHERE claim_id=$1',
    [winner.id, 'https://official.example.test/contact?email=office@example.test', 'Contact office@example.test', 'Published office@example.test']);
  await redactBusinessClaim(winner.id, 'Terminal retention request');
  const redacted = (await query(`SELECT contact_value,contact_hash,contact_masked FROM business_claim_evidence WHERE claim_id=$1`, [winner.id]))[0];
  assert.deepEqual(redacted, { contact_value: null, contact_hash: null, contact_masked: null });
  const erased = (await query('SELECT code_hash,provider_reference FROM business_claim_challenges WHERE claim_id=$1', [winner.id]))[0];
  assert.deepEqual(erased, { code_hash: null, provider_reference: null });
  assert.equal((await query<{listing_id:string}>('SELECT listing_id FROM accounts WHERE id=$1', [owners[0].id]))[0].listing_id, 'listing');
  assert.ok((await getAdminClaimDetail(winner.id))?.audit.some((event) => event.eventType === 'claim_redacted'));
  assert.ok(!JSON.stringify(await getAdminClaimDetail(winner.id)).includes('office@example.test'), 'Redaction removes contacts embedded in source metadata');
  const review = await createBusinessClaim('reviewer', 'review-listing');
  await saveResearchDecision(review.id, { ...decision, status: 'needs_review', confidence: 'medium', questions: ['Private identity question'], conflicts: ['Private conflict'] });
  assert.ok((await getAdminClaimQueue()).some((item) => item.id === review.id));
  const reviewDetail = await getAdminClaimDetail(review.id);
  assert.deepEqual(reviewDetail?.claim.aiQuestions, ['Private identity question']);
  assert.deepEqual(reviewDetail?.conflicts, ['Private conflict']);
  assert.ok(!JSON.stringify(await getCurrentClaimForAccount('reviewer')).includes('Private'));
  await expectReject(() => adminDecideClaim(review.id, 'approve', ' '), 'note');
  assert.equal((await adminDecideClaim(review.id, 'approve', 'Independently reviewed owner')).status, 'verified');
  const rejection = await createBusinessClaim('rejected', 'rejected-listing');
  await saveResearchDecision(rejection.id, { ...decision, status: 'needs_review' });
  assert.equal((await adminDecideClaim(rejection.id, 'reject', 'Ownership not established')).status, 'rejected');
  await expectReject(() => adminDecideClaim(rejection.id, 'approve', 'Wrong terminal reversal'), 'state');
  await redactBusinessClaim(rejection.id, 'Rejected retention request');
  const empty = await createBusinessClaim('no-evidence', 'empty-listing');
  await saveResearchDecision(empty.id, { ...decision, contacts: [] });
  assert.equal((await getCurrentClaimForAccount('no-evidence'))?.status, 'needs_review');
  const rollback = await createBusinessClaim('rollback', 'rollback-listing');
  const oldSecret = process.env.CLAIM_CONTACT_HASH_SECRET;
  delete process.env.CLAIM_CONTACT_HASH_SECRET;
  try { await expectReject(() => saveResearchDecision(rollback.id, decision), 'secret'); }
  finally { process.env.CLAIM_CONTACT_HASH_SECRET = oldSecret; }
  assert.equal((await getCurrentClaimForAccount('rollback'))?.status, 'pending_research');
  assert.equal((await query('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [rollback.id])).length, 0);
  await saveResearchDecision(rollback.id, decision);
  const rollbackEvidence = (await query<{ id: string }>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [rollback.id]))[0];
  await challenge(rollback.id, rollbackEvidence.id, 'challenge-rollback');
  await query(`CREATE FUNCTION test_reject_claim_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type = 'claim_verified' THEN RAISE EXCEPTION 'test audit unavailable'; END IF; RETURN NEW; END $$`);
  await query('CREATE TRIGGER test_reject_claim_audit BEFORE INSERT ON business_claim_audit_events FOR EACH ROW EXECUTE FUNCTION test_reject_claim_audit()');
  try { await expectReject(() => activateVerifiedClaim(rollback.id, 'rollback', 'challenge-rollback'), 'audit unavailable'); }
  finally {
    await query('DROP TRIGGER test_reject_claim_audit ON business_claim_audit_events');
    await query('DROP FUNCTION test_reject_claim_audit()');
  }
  assert.equal((await getCurrentClaimForAccount('rollback'))?.status, 'challenge_pending');
  assert.equal((await query('SELECT listing_id FROM accounts WHERE id=$1', ['rollback']))[0].listing_id, null);
  assert.ok(!(await getAdminClaimDetail(rollback.id))?.audit.some((event) => event.eventType === 'claim_verified'));

  // A writer outside the application already holds an uncommitted unique-index
  // entry. Activation cannot see it yet and must recover after its own UPDATE
  // waits for that writer to commit and raises a uniqueness violation.
  await query(`INSERT INTO accounts (id,role,email,password_hash,listing_id)
    VALUES ('external-owner','business','external@example.test','fixture','rollback-listing')`);
  const competingWriter = await getPool().connect();
  let racingActivation: ReturnType<typeof activateVerifiedClaim> | undefined;
  try {
    await competingWriter.query('BEGIN');
    await competingWriter.query("UPDATE accounts SET verification_status='verified' WHERE id='external-owner'");
    racingActivation = activateVerifiedClaim(rollback.id, 'rollback', 'challenge-rollback');
    const deadline = Date.now() + 5000;
    let blocked = false;
    while (Date.now() < deadline) {
      blocked = (await query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE 'UPDATE accounts SET listing_id=%'`)).length > 0;
      if (blocked) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(blocked, 'Activation must actually reach the competing unique-index write');
    await competingWriter.query('COMMIT');
    assert.equal((await racingActivation).status, 'needs_review');
    assert.ok((await getAdminClaimDetail(rollback.id))?.audit.some((event) => event.safeDetails?.reason === 'ownership_race'));
    assert.equal((await query('SELECT listing_id FROM accounts WHERE id=$1', ['rollback']))[0].listing_id, null);
  } finally {
    await competingWriter.query('ROLLBACK');
    competingWriter.release();
    if (racingActivation) await Promise.allSettled([racingActivation]);
  }
  await query("INSERT INTO contractors (id,name,category) VALUES ('admin-race-listing','Admin race fixture','roofing')");
  await query(`INSERT INTO accounts (id,role,email,password_hash,listing_id) VALUES
    ('admin-race','business','admin-race@example.test','fixture',NULL),
    ('external-admin-owner','business','external-admin@example.test','fixture','admin-race-listing')`);
  const adminRace = await createBusinessClaim('admin-race', 'admin-race-listing');
  const adminWriter = await getPool().connect();
  let adminActivation: ReturnType<typeof adminDecideClaim> | undefined;
  try {
    await adminWriter.query('BEGIN');
    await adminWriter.query("UPDATE accounts SET verification_status='verified' WHERE id='external-admin-owner'");
    adminActivation = adminDecideClaim(adminRace.id, 'approve', 'Independent admin ownership review');
    const deadline = Date.now() + 5000;
    let blocked = false;
    while (Date.now() < deadline) {
      blocked = (await query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE 'UPDATE accounts SET listing_id=%'`)).length > 0;
      if (blocked) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(blocked, 'Administrator activation must reach the competing unique-index write');
    await adminWriter.query('COMMIT');
    assert.equal((await adminActivation).status, 'needs_review');
    const adminRaceDetail = await getAdminClaimDetail(adminRace.id);
    assert.ok(adminRaceDetail?.audit.some((event) => event.actorType === 'admin' && event.safeDetails?.action === 'approve'),
      'Unique-race rollback must not discard the administrator decision audit');
    assert.equal(adminRaceDetail?.claim.decisionNote, 'Independent admin ownership review');
  } finally {
    await adminWriter.query('ROLLBACK');
    adminWriter.release();
    if (adminActivation) await Promise.allSettled([adminActivation]);
  }
  console.log('PASS claim lifecycle, safe projections, audit, terminal redaction, rollback, and concurrent ownership');
}

async function runDisposable() {
  // Fixed, isolated test database; refuse to reuse any existing database.
  const database = 'fcr_task4_claims_20260908';
  const admin = new Pool({ connectionString: 'postgresql://127.0.0.1:55439/postgres', max: 1 });
  let created = false;
  try {
    const location = (await admin.query('SHOW data_directory')).rows[0].data_directory as string;
    assert.ok(location.startsWith('/Volumes/Backup drive/Chatgpt/'), 'Test PostgreSQL must use external-drive storage');
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0, 'Refusing to reuse existing database');
    await admin.query('CREATE DATABASE fcr_task4_claims_20260908');
    created = true;
    process.env.DATABASE_URL = `postgresql://127.0.0.1:55439/${database}`;
    process.env.CLAIM_CONTACT_HASH_SECRET = 'disposable-test-secret';
    // Reproduce an existing installation whose migrations 0001–0014 have
    // already been recorded, then run the real forward migration runner.
    await query('CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const migrationDirectory = join(process.cwd(), 'scripts/migrations');
    for (const migration of readdirSync(migrationDirectory).filter((name) => name.endsWith('.sql') && name < '0015').sort()) {
      await query(readFileSync(join(migrationDirectory, migration), 'utf8'));
      await query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration]);
    }
    await query("INSERT INTO accounts (id,role,email,password_hash) VALUES ('legacy','business','legacy@example.test','fixture')");
    await query("INSERT INTO contractors (id,name,category) VALUES ('legacy','Legacy fixture','roofing')");
    await query("INSERT INTO business_ownership_claims (id,account_id,contractor_id) VALUES ('legacy','legacy','legacy')");
    await query("UPDATE business_ownership_claims SET ai_questions='{\"unresolved\":\"Legacy identity question\"}'::jsonb WHERE id='legacy'");
    assert.throws(() => execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' }),
      /business_claims_ai_questions_array/, 'Forward migration must reject malformed questions accepted by 0013');
    assert.deepEqual((await query("SELECT ai_questions FROM business_ownership_claims WHERE id='legacy'"))[0].ai_questions,
      { unresolved: 'Legacy identity question' }, 'Failed migration must preserve invalid legacy data');
    assert.equal((await query("SELECT name FROM schema_migrations WHERE name='0015_business_claim_research_metadata.sql'")).length, 1);
    assert.equal((await query("SELECT name FROM schema_migrations WHERE name='0016_business_claim_questions_array.sql'")).length, 0);
    // This explicit repair applies only to the disposable fixture, allowing us
    // to prove a valid recorded-0015 installation upgrades successfully too.
    await query("UPDATE business_ownership_claims SET ai_questions='[]'::jsonb WHERE id='legacy'");
    execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' });
    assert.equal((await query("SELECT name FROM schema_migrations WHERE name='0016_business_claim_questions_array.sql'")).length, 1);
    for (const invalidQuestions of [{}, '', 0, false, null]) {
      await expectDatabaseRejection(() => query('UPDATE business_ownership_claims SET ai_questions=$1::jsonb WHERE id=$2',
        [JSON.stringify(invalidQuestions), 'legacy']), 'non-array research questions after forward upgrade');
    }
    console.log(`Disposable PostgreSQL: ${database}; data_directory: ${location}`);
    assert.deepEqual((await query("SELECT ai_conflicts,grounding_citations FROM business_ownership_claims WHERE id='legacy'"))[0],
      { ai_conflicts: [], grounding_citations: [] });
    await expectDatabaseRejection(() => query("UPDATE business_ownership_claims SET ai_conflicts='{}'::jsonb WHERE id='legacy'"), 'non-array conflicts');
    await expectDatabaseRejection(() => query("UPDATE business_ownership_claims SET grounding_citations='null'::jsonb WHERE id='legacy'"), 'non-array grounding citations');
    const migrationCheck = await getPool().connect();
    try {
      await migrationCheck.query('BEGIN');
      await migrationCheck.query(`ALTER TABLE business_ownership_claims
        DROP CONSTRAINT business_claims_ai_conflicts_array, DROP CONSTRAINT business_claims_grounding_citations_array`);
      await migrationCheck.query("UPDATE business_ownership_claims SET ai_conflicts='{}'::jsonb WHERE id='legacy'");
      await migrationCheck.query('SAVEPOINT invalid_legacy');
      await expectDatabaseRejection(() => migrationCheck.query(readFileSync(join(migrationDirectory, '0015_business_claim_research_metadata.sql'), 'utf8')),
        'invalid legacy research metadata instead of rewriting it');
      await migrationCheck.query('ROLLBACK TO SAVEPOINT invalid_legacy');
      assert.deepEqual((await migrationCheck.query("SELECT ai_conflicts FROM business_ownership_claims WHERE id='legacy'")).rows[0].ai_conflicts, {});
      await migrationCheck.query('ALTER TABLE business_ownership_claims ALTER COLUMN ai_conflicts DROP NOT NULL');
      await migrationCheck.query("UPDATE business_ownership_claims SET ai_conflicts=NULL WHERE id='legacy'");
      await migrationCheck.query('SAVEPOINT null_legacy');
      await expectDatabaseRejection(() => migrationCheck.query(readFileSync(join(migrationDirectory, '0015_business_claim_research_metadata.sql'), 'utf8')),
        'null legacy research metadata instead of silently accepting it');
      await migrationCheck.query('ROLLBACK TO SAVEPOINT null_legacy');
    } finally { await migrationCheck.query('ROLLBACK'); migrationCheck.release(); }
    console.log('PASS recorded migration upgrade, JSON array constraints, and invalid legacy data preservation');
    await main();
    await lifecycleTests();
  } finally {
    if (created) {
      await getPool().end();
      await admin.query('DROP DATABASE fcr_task4_claims_20260908');
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0);
      console.log('PASS exact disposable database removed');
    }
    await admin.end();
  }
}

runDisposable().catch((error) => { console.error(error); process.exitCode = 1; });
