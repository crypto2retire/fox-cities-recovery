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

async function integratedWorkflowTests() {
  const { createBusinessClaim, saveResearchDecision, getCurrentClaimForAccount, getAdminClaimQueue,
    getAdminClaimDetail, adminDecideClaim, redactBusinessClaim } = await import('../src/lib/business-claims');
  const { researchBusinessClaim } = await import('../src/lib/business-claim-research');
  const { sendClaimChallenge, confirmClaimChallenge } = await import('../src/lib/verification-delivery');
  const { getAccountById } = await import('../src/lib/accounts');
  const { getContractorById } = await import('../src/lib/data-store');
  // Explicit synthetic fixtures, used exclusively in this disposable database.
  const keys = ['email', 'sms', 'medium', 'low', 'missing-citation', 'conflict', 'research-failure',
    'delivery-failure', 'duplicate', 'forged-eligibility', 'rescan-rollback'];
  for (const key of keys) {
    await query(`INSERT INTO accounts (id,role,email,password_hash) VALUES ($1,'business',$2,'fixture-only')`,
      [`integrated-${key}`, `integrated-${key}@example.test`]);
    await query(`INSERT INTO contractors (id,name,category) VALUES ($1,$2,'roofing')`,
      [`integrated-${key}`, `Synthetic integrated ${key} test fixture`]);
  }
  const source = 'https://integrated.example.test/contact';
  const citations = [{ url: source, title: 'Synthetic official contact fixture' }];
  const research = (key: string) => ({ confidence: 'high' as ClaimResearchDecision['confidence'], summary: 'Synthetic research fixture',
    questions: [] as string[], conflicts: [] as string[], contacts: [{
      type: key === 'sms' ? 'phone' as const : 'email' as const,
      value: key === 'sms' ? '+12025550123' : `integrated-${key}@example.test`,
      sourceType: 'website', sourceUrl: source, official: true, active: true,
    }] });
  async function decisionFor(key: string, changes: Partial<ReturnType<typeof research>> = {}, grounded = true) {
    const contractor = await getContractorById(`integrated-${key}`);
    assert.ok(contractor);
    return researchBusinessClaim(contractor, async () => ({ text: JSON.stringify({ ...research(key), ...changes }),
      citations: grounded ? citations : [], toolCalls: [] }));
  }
  const originalEnvironment = { ...process.env };
  Object.assign(process.env, { RESEND_API_KEY: 'synthetic-resend-key', RESEND_FROM_EMAIL: 'verification@example.test',
    TELNYX_API_KEY: 'synthetic-telnyx-key', TELNYX_VERIFY_PROFILE_ID: 'synthetic-profile',
    CLAIM_CODE_HMAC_SECRET: 'synthetic-integrated-code-secret' });
  const expectedCode = '654321';
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fakeDelivery = { randomCode: () => expectedCode, fetchImpl: (async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url, body });
    assert.equal(init?.method, 'POST');
    if (url === 'https://api.resend.com/emails') {
      assert.ok(String(body.text).includes(expectedCode));
      return Response.json({ id: 'synthetic-resend-reference' });
    }
    if (url === 'https://api.telnyx.com/v2/verifications/sms') {
      assert.equal(body.phone_number, '+12025550123');
      return Response.json({ data: { id: 'synthetic-telnyx-reference', status: 'pending' } });
    }
    assert.equal(url, 'https://api.telnyx.com/v2/verifications/by_phone_number/%2B12025550123/actions/verify');
    assert.equal(body.code, expectedCode);
    return Response.json({ data: { response_code: 'accepted' } });
  }) as typeof fetch };
  try {
    // A forged private decision must still pass the persistence citation gate.
    // This regression deliberately bypasses the adapter to test defense in depth.
    const forged = await createBusinessClaim('integrated-forged-eligibility', 'integrated-forged-eligibility');
    const cited = await decisionFor('forged-eligibility');
    await saveResearchDecision(forged.id, { ...cited, citations: [] });
    assert.equal((await getCurrentClaimForAccount('integrated-forged-eligibility'))?.status, 'needs_review',
      'Persistence must reject forged eligibility without grounding citations');
    assert.ok((await getAdminClaimDetail(forged.id))?.evidence.every((item) => !item.isEligible));
    const submissions = await Promise.all([
      createBusinessClaim('integrated-medium', 'integrated-medium'),
      createBusinessClaim('integrated-low', 'integrated-medium'),
    ]);
    assert.deepEqual(submissions.map((claim) => claim.status).sort(), ['needs_review', 'pending_research'],
      'Concurrent competing submissions must reserve only one automatic research path');
    for (const claim of submissions) await adminDecideClaim(claim.id, 'reject', 'Synthetic submission race fixture cleanup');

    for (const key of ['email', 'sms']) {
      const claim = await createBusinessClaim(`integrated-${key}`, `integrated-${key}`);
      await saveResearchDecision(claim.id, await decisionFor(key));
      const current = await getCurrentClaimForAccount(`integrated-${key}`);
      assert.equal(current?.status, 'challenge_pending');
      assert.equal((await getAccountById(`integrated-${key}`))?.listingId, null, 'Research alone cannot link a listing');
      const challenge = await sendClaimChallenge(`integrated-${key}`, claim.id, current!.evidence[0].id, fakeDelivery);
      assert.equal(challenge.channel, key === 'email' ? 'email' : 'sms');
      assert.equal((await getAccountById(`integrated-${key}`))?.listingId, null, 'Delivery acceptance alone cannot link a listing');
      assert.equal((await confirmClaimChallenge(`integrated-${key}`, claim.id, challenge.id, expectedCode, fakeDelivery)).status, 'verified');
      const account = await getAccountById(`integrated-${key}`);
      assert.equal(account?.listingId, `integrated-${key}`);
      assert.equal(account?.verificationStatus, 'verified');
      const detail = await getAdminClaimDetail(claim.id);
      assert.equal(detail?.claim.decisionActor, 'automatic');
      assert.equal(detail?.audit.filter((event) => event.eventType === 'claim_verified').length, 1);
      assert.equal((await query('SELECT code_hash FROM business_claim_challenges WHERE id=$1', [challenge.id]))[0].code_hash, null);
      assert.ok(!(await getAdminClaimQueue()).some((item) => item.id === claim.id));
      const safe = JSON.stringify({ current: await getCurrentClaimForAccount(`integrated-${key}`), challenge, audit: detail?.audit });
      for (const privateValue of [research(key).contacts[0].value, expectedCode, 'synthetic-resend-reference', 'synthetic-telnyx-reference']) {
        assert.ok(!safe.includes(privateValue), 'Safe projection and audit must omit contacts, codes and provider references');
      }
    }
    assert.deepEqual(calls.map((call) => call.url), ['https://api.resend.com/emails',
      'https://api.telnyx.com/v2/verifications/sms',
      'https://api.telnyx.com/v2/verifications/by_phone_number/%2B12025550123/actions/verify']);
    assert.equal(calls[0].body.to, 'integrated-email@example.test');

    const reviewClaims: { key: string; id: string }[] = [];
    for (const key of ['medium', 'low', 'missing-citation', 'conflict', 'research-failure', 'delivery-failure', 'duplicate']) {
      const claim = await createBusinessClaim(`integrated-${key}`, key === 'duplicate' ? 'integrated-email' : `integrated-${key}`);
      if (key === 'duplicate') {
        assert.equal(claim.status, 'needs_review', 'An already-owned listing must reach review at submission');
        assert.equal(claim.safeMessage, 'Your claim needs administrator review.');
      }
      const decision = key === 'research-failure'
        ? await researchBusinessClaim((await getContractorById(`integrated-${key}`))!, async () => {
          throw new Error('synthetic-raw-provider-body private-destination@example.test');
        })
        : await decisionFor(key, key === 'medium' || key === 'low' ? { confidence: key }
          : key === 'conflict' ? { conflicts: ['Synthetic conflicting business identity; administrator must reconcile sources.'] } : {}, key !== 'missing-citation');
      await saveResearchDecision(claim.id, decision);
      if (key === 'delivery-failure' || key === 'duplicate') {
        const current = (await getCurrentClaimForAccount(`integrated-${key}`))!;
        if (key === 'delivery-failure') {
          await expectReject(() => sendClaimChallenge(`integrated-${key}`, claim.id, current.evidence[0].id,
            { ...fakeDelivery, fetchImpl: async () => Response.json({ error: 'synthetic-raw-provider-body' }, { status: 503 }) }), 'Verification delivery unavailable');
        } else {
          const sent = await sendClaimChallenge(`integrated-${key}`, claim.id, current.evidence[0].id, fakeDelivery);
          assert.equal((await confirmClaimChallenge(`integrated-${key}`, claim.id, sent.id, expectedCode, fakeDelivery)).status, 'needs_review');
          assert.equal((await getAccountById('integrated-email'))?.listingId, 'integrated-email', 'Duplicate cannot displace the verified owner');
        }
      }
      reviewClaims.push({ key, id: claim.id });
    }
    const queue = await getAdminClaimQueue();
    for (const { key, id } of reviewClaims) {
      assert.equal(queue.find((item) => item.id === id)?.status, 'needs_review', `${key} must reach the administrator queue`);
      const detail = (await getAdminClaimDetail(id))!;
      const reasons = ['insufficient_confidence', 'missing_grounding', 'conflicting_evidence'];
      assert.ok(detail.claim.aiQuestions.length > 0 || detail.conflicts.length > 0 ||
        detail.evidence.some((item) => reasons.includes(item.eligibilityReason)) ||
        detail.audit.some((event) => event.eventType === 'challenge_delivery_failed' || event.safeDetails?.reason === 'listing_owned'),
      `${key} must retain an actionable question or controlled review reason`);
      assert.equal((await getAccountById(`integrated-${key}`))?.listingId, null);
      assert.ok(!JSON.stringify(detail).includes('synthetic-raw-provider-body'));
      assert.ok(!JSON.stringify(detail).includes('private-destination@example.test'));
    }

    // Snapshot every participating row so a failure after invalidation/redaction
    // must restore private values, metadata, timestamps, ownership and audit.
    async function snapshot(claimId: string, accountId: string) {
      return {
        claim: await query('SELECT * FROM business_ownership_claims WHERE id=$1', [claimId]),
        evidence: await query('SELECT * FROM business_claim_evidence WHERE claim_id=$1 ORDER BY id', [claimId]),
        challenges: await query('SELECT * FROM business_claim_challenges WHERE claim_id=$1 ORDER BY id', [claimId]),
        audit: await query('SELECT * FROM business_claim_audit_events WHERE claim_id=$1 ORDER BY id', [claimId]),
        account: await query('SELECT * FROM accounts WHERE id=$1', [accountId]),
      };
    }
    const rollback = await createBusinessClaim('integrated-rescan-rollback', 'integrated-rescan-rollback');
    const oldDecision = await decisionFor('rescan-rollback');
    await saveResearchDecision(rollback.id, oldDecision);
    const oldEvidence = (await getCurrentClaimForAccount('integrated-rescan-rollback'))!.evidence[0];
    await sendClaimChallenge('integrated-rescan-rollback', rollback.id, oldEvidence.id, fakeDelivery);
    await query("UPDATE business_ownership_claims SET status='needs_review' WHERE id=$1", [rollback.id]);
    const beforeRescan = await snapshot(rollback.id, 'integrated-rescan-rollback');
    await query(`CREATE FUNCTION fail_integrated_rescan() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type='research_completed' THEN RAISE EXCEPTION 'synthetic rescan audit failure'; END IF; RETURN NEW; END $$`);
    await query('CREATE TRIGGER fail_integrated_rescan BEFORE INSERT ON business_claim_audit_events FOR EACH ROW EXECUTE FUNCTION fail_integrated_rescan()');
    try { await expectReject(() => saveResearchDecision(rollback.id, oldDecision), 'synthetic rescan audit failure'); }
    finally {
      await query('DROP TRIGGER fail_integrated_rescan ON business_claim_audit_events');
      await query('DROP FUNCTION fail_integrated_rescan()');
    }
    assert.deepEqual(await snapshot(rollback.id, 'integrated-rescan-rollback'), beforeRescan, 'Failed rescan restores all old evidence, challenge and claim rows');
    await saveResearchDecision(rollback.id, oldDecision);
    const rescanned = await getAdminClaimDetail(rollback.id);
    assert.equal(rescanned?.claim.selectedEvidenceId, null);
    assert.equal(rescanned?.evidence.find((item) => item.id === oldEvidence.id)?.isEligible, false);
    assert.ok(rescanned?.challenges.every((item) => item.status === 'expired'));
    await adminDecideClaim(rollback.id, 'approve', 'Synthetic administrator rollback fixture');
    const beforeRedaction = await snapshot(rollback.id, 'integrated-rescan-rollback');
    await query(`CREATE FUNCTION fail_integrated_redaction() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.ai_summary IS NULL AND OLD.ai_summary IS NOT NULL THEN RAISE EXCEPTION 'synthetic redaction final-write failure'; END IF; RETURN NEW; END $$`);
    await query('CREATE TRIGGER fail_integrated_redaction BEFORE UPDATE ON business_ownership_claims FOR EACH ROW EXECUTE FUNCTION fail_integrated_redaction()');
    try { await expectReject(() => redactBusinessClaim(rollback.id, 'Synthetic authorized deletion fixture'), 'synthetic redaction final-write failure'); }
    finally {
      await query('DROP TRIGGER fail_integrated_redaction ON business_ownership_claims');
      await query('DROP FUNCTION fail_integrated_redaction()');
    }
    assert.deepEqual(await snapshot(rollback.id, 'integrated-rescan-rollback'), beforeRedaction, 'Failed redaction restores private evidence, challenge secrets and audit');
    await redactBusinessClaim(rollback.id, 'Synthetic authorized deletion fixture');
    assert.equal((await getAccountById('integrated-rescan-rollback'))?.listingId, 'integrated-rescan-rollback');
    assert.ok((await query('SELECT contact_value,contact_hash FROM business_claim_evidence WHERE claim_id=$1', [rollback.id]))
      .every((row) => row.contact_value === null && row.contact_hash === null));
    console.log('PASS integrated fake Resend/Telnyx activation, seven review outcomes, persistence citation gate, rescan/redaction rollback');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in originalEnvironment)) delete process.env[key];
    Object.assign(process.env, originalEnvironment);
  }
}

async function claimantRouteTests() {
  const { NextRequest } = await import('next/server');
  const { createAccountToken } = await import('../src/lib/accounts');
  const create = (await import('../src/app/api/business-claims/route')).POST;
  const current = (await import('../src/app/api/business-claims/current/route')).GET;
  const research = (await import('../src/app/api/business-claims/current/research/route')).POST;
  const challenge = (await import('../src/app/api/business-claims/current/challenge/route')).POST;
  const confirm = (await import('../src/app/api/business-claims/current/confirm/route')).POST;
  process.env.SESSION_SECRET = 'route-fixture-session-secret';
  process.env.GEMINI_API_KEY = 'fake-only';
  process.env.LLM_PROVIDER = 'gemini';
  process.env.RESEND_API_KEY = 'fake-only';
  process.env.RESEND_FROM_EMAIL = 'test@example.test';
  process.env.CLAIM_CODE_HMAC_SECRET = 'route-fixture-hmac';
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  let deliveredCode = '';
  let providerFailure = false;
  let pauseResearch: Promise<void> | null = null;
  let researchEntered: (() => void) | null = null;
  globalThis.fetch = async (url, init) => {
    providerCalls++;
    if (providerFailure) throw new Error('PRIVATE provider diagnostic');
    if (String(url).includes('generativelanguage.googleapis.com')) {
      researchEntered?.();
      if (pauseResearch) await pauseResearch;
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        confidence: 'high', summary: 'PRIVATE research', questions: [], conflicts: [],
        contacts: [{ type: 'email', value: 'private-route@example.test', sourceType: 'website',
          sourceUrl: 'https://official.example.test/contact', official: true, active: true }],
      }) }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://official.example.test/contact', title: 'PRIVATE source' } }] } }] });
    }
    if (String(url).startsWith('https://api.telnyx.com/')) {
      return String(url).endsWith('/actions/verify')
        ? Response.json({ data: { response_code: 'accepted' } })
        : Response.json({ data: { id: 'fake-telnyx-reference', status: 'pending' } });
    }
    assert.equal(String(url), 'https://api.resend.com/emails');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.to, 'private-route@example.test');
    deliveredCode = body.text.match(/\b\d{6}\b/)[0];
    return Response.json({ id: 'fake-resend-reference' });
  };
  const request = (account: string | null, body?: unknown, ip = '192.0.2.60', role: 'business' | 'consumer' = 'business') =>
    new NextRequest('https://example.test/api/business-claims/current', {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip,
        ...(account ? { cookie: `account_session=${createAccountToken(account, role)}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const safeBody = async (response: Response) => {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    for (const forbidden of ['private-route@example.test', 'PRIVATE', 'fake-resend-reference', 'codeHash', 'contactHash', 'password']) {
      assert.ok(!text.includes(forbidden), `Unsafe route response: ${forbidden}`);
    }
    return JSON.parse(text);
  };
  try {
    for (const name of ['route-owner', 'route-rival', 'route-failure', 'route-research-limit', 'route-consumer', 'route-sms', 'route-delivery-failure', 'route-race', 'route-config-failure', 'route-persistence-failure']) {
      await query('INSERT INTO accounts (id,role,email,password_hash) VALUES ($1,$2,$3,$4)',
        [name, name === 'route-consumer' ? 'consumer' : 'business', `${name}@example.test`, 'fixture']);
      await query('INSERT INTO contractors (id,name,category) VALUES ($1,$2,$3)', [name, name, 'roofing']);
    }
    for (const handler of [create, current, research, challenge, confirm]) {
      assert.equal((await handler(request(null, handler === current ? undefined : {}))).status, 401);
      assert.equal((await handler(request('route-consumer', handler === current ? undefined : {}))).status, 403, 'Token business role cannot override database consumer role');
      assert.equal((await handler(request('deleted-account', handler === current ? undefined : {}))).status, 401);
    }
    assert.equal((await current(new NextRequest('https://example.test/api/business-claims/current', { headers: { cookie: 'account_session=forged' } }))).status, 401);
    assert.equal((await research(request('route-rival', {}))).status, 404);
    assert.equal((await create(new NextRequest('https://example.test/api/business-claims', {
      method: 'POST', headers: { cookie: `account_session=${createAccountToken('route-rival', 'business')}` }, body: '{invalid',
    }))).status, 400);
    assert.deepEqual(await safeBody(await current(request('route-rival'))), { claim: null });
    assert.equal((await create(request('route-owner', { contractorId: 'missing' }))).status, 404);
    assert.equal((await create(request('route-owner', { contractorId: 'route-owner', listingId: 'route-rival' }))).status, 400);
    const created = await create(request('route-owner', { contractorId: 'route-owner' }, undefined, 'consumer'));
    assert.equal(created.status, 201, 'Fresh persisted business role is authoritative');
    const own = (await safeBody(created)).claim;
    assert.equal(own.status, 'pending_research');
    assert.equal((await create(request('route-owner', { contractorId: 'route-rival' }))).status, 409);
    assert.equal((await challenge(request('route-owner', { evidenceId: 'unknown' }))).status, 404);
    assert.equal((await research(request('route-owner', { claimId: 'foreign' }))).status, 400);
    const researched = await research(request('route-owner', {}));
    assert.equal(researched.status, 200);
    const researchedClaim = (await safeBody(researched)).claim;
    assert.equal(researchedClaim.status, 'challenge_pending');
    const evidenceId = researchedClaim.evidence[0].id;
    assert.ok(researchedClaim.evidence[0].contactMasked.includes('*'));
    assert.equal((await research(request('route-owner', {}))).status, 409);
    await create(request('route-rival', { contractorId: 'route-rival' }));
    for (const selector of ['destination', 'email', 'phone', 'contact', 'contractorId', 'accountId', 'claimId']) {
      assert.equal((await challenge(request('route-owner', { evidenceId, [selector]: 'attacker-value' }))).status, 400, `Actual challenge schema rejects ${selector}`);
    }
    const beforeForeign = providerCalls;
    assert.equal((await challenge(request('route-rival', { evidenceId }))).status, 404);
    const sent = await challenge(request('route-owner', { evidenceId }));
    assert.equal(sent.status, 200);
    const sentBody = await safeBody(sent);
    assert.equal(providerCalls, beforeForeign + 1);
    assert.equal(sentBody.challenge.status, 'sent');
    const challengeId = sentBody.challenge.id;
    assert.equal((await challenge(request('route-owner', { evidenceId }))).status, 429, 'Database resend cooldown returns 429');
    assert.equal((await confirm(request('route-rival', { challengeId, code: deliveredCode }))).status, 404);
    assert.equal((await confirm(request('route-owner', { challengeId, code: deliveredCode, destination: 'attacker' }))).status, 400);
    const { rateLimit } = await import('../src/lib/rate-limit');
    const rivalClaimId = (await safeBody(await current(request('route-rival')))).claim.id;
    for (let i = 0; i < 100; i++) rateLimit(`business-claims:create:route-rival:192.0.2.99:${rivalClaimId}`, 100, 600_000);
    assert.equal((await create(request('route-rival', { contractorId: 'route-rival' }, '192.0.2.99'))).status, 429);
    // Fill the actual combined buckets and prove handlers stop before any provider.
    for (const operation of ['challenge', 'confirm']) {
      for (let i = 0; i < 100; i++) rateLimit(`business-claims:${operation}:route-owner:192.0.2.99:${own.id}`, 100, 600_000);
      const before = providerCalls;
      const limited = await (operation === 'challenge' ? challenge : confirm)(request('route-owner',
        operation === 'challenge' ? { evidenceId } : { challengeId, code: deliveredCode }, '192.0.2.99'));
      assert.equal(limited.status, 429);
      assert.ok(limited.headers.get('retry-after'));
      assert.equal(providerCalls, before);
    }
    const verified = await confirm(request('route-owner', { challengeId, code: deliveredCode }));
    assert.equal(verified.status, 200);
    assert.equal((await safeBody(verified)).claim.status, 'verified');
    assert.equal((await confirm(request('route-owner', { challengeId, code: deliveredCode }))).status, 409);
    assert.equal((await challenge(request('route-owner', { evidenceId }))).status, 409);
    assert.equal((await research(request('route-owner', {}))).status, 409);
    const limitedClaim = (await safeBody(await create(request('route-research-limit', { contractorId: 'route-research-limit' })))).claim;
    for (let i = 0; i < 100; i++) rateLimit(`business-claims:research:route-research-limit:192.0.2.60:${limitedClaim.id}`, 100, 600_000);
    const beforeLimited = providerCalls;
    assert.equal((await research(request('route-research-limit', {}))).status, 429);
    assert.equal(providerCalls, beforeLimited);
    await create(request('route-failure', { contractorId: 'route-failure' }));
    providerFailure = true;
    const failed = await research(request('route-failure', {}));
    assert.equal(failed.status, 200);
    assert.equal((await safeBody(failed)).claim.status, 'needs_review');
    assert.equal((await research(request('route-failure', {}))).status, 409, 'Claimant cannot bypass administrator review');
    providerFailure = false;
    const { getAdminClaimDetail } = await import('../src/lib/business-claims');
    const configuredHashSecret = process.env.CLAIM_CONTACT_HASH_SECRET;
    const configClaim = (await safeBody(await create(request('route-config-failure', { contractorId: 'route-config-failure' })))).claim;
    delete process.env.CLAIM_CONTACT_HASH_SECRET;
    const configFailed = await research(request('route-config-failure', {}));
    assert.equal(configFailed.status, 503);
    await safeBody(configFailed);
    assert.equal((await safeBody(await current(request('route-config-failure')))).claim.status, 'needs_review',
      'A missing contact hash secret must not strand the claim in researching');
    const configDetail = await getAdminClaimDetail(configClaim.id);
    assert.ok(configDetail?.audit.some((event) => event.eventType === 'research_failed' && event.safeDetails?.status === 'needs_review'));
    assert.deepEqual(configDetail?.evidence, [], 'Failed research persistence rolls back partially written evidence');
    assert.equal((await research(request('route-config-failure', {}))).status, 409);
    process.env.CLAIM_CONTACT_HASH_SECRET = configuredHashSecret;
    const persistenceClaim = (await safeBody(await create(request('route-persistence-failure', { contractorId: 'route-persistence-failure' })))).claim;
    await query(`CREATE FUNCTION fail_route_research_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'PRIVATE simulated evidence persistence failure'; END $$`);
    await query(`CREATE TRIGGER fail_route_research_evidence BEFORE INSERT ON business_claim_evidence
      FOR EACH ROW EXECUTE FUNCTION fail_route_research_evidence()`);
    try {
      const persistenceFailed = await research(request('route-persistence-failure', {}));
      assert.equal(persistenceFailed.status, 503);
      await safeBody(persistenceFailed);
      assert.equal((await safeBody(await current(request('route-persistence-failure')))).claim.status, 'needs_review');
      assert.ok((await getAdminClaimDetail(persistenceClaim.id))?.audit.some((event) => event.eventType === 'research_failed'));
    } finally {
      await query('DROP TRIGGER fail_route_research_evidence ON business_claim_evidence');
      await query('DROP FUNCTION fail_route_research_evidence()');
    }
    const raceClaim = (await safeBody(await create(request('route-race', { contractorId: 'route-race' })))).claim;
    let resumeResearch!: () => void;
    pauseResearch = new Promise<void>((resolve) => { resumeResearch = resolve; });
    const entered = new Promise<void>((resolve) => { researchEntered = resolve; });
    const racing = research(request('route-race', {}));
    await entered;
    const beforeRace = providerCalls;
    assert.equal((await research(request('route-race', {}))).status, 409);
    assert.equal(providerCalls, beforeRace, 'Only one overlapping request reaches Gemini');
    const { adminDecideClaim, saveResearchDecision } = await import('../src/lib/business-claims');
    await adminDecideClaim(raceClaim.id, 'reject', 'Independent administrator decision during research');
    delete process.env.CLAIM_CONTACT_HASH_SECRET;
    resumeResearch();
    assert.equal((await racing).status, 409);
    assert.equal((await safeBody(await current(request('route-race')))).claim.status, 'rejected');
    assert.ok(!(await getAdminClaimDetail(raceClaim.id))?.audit.some((event) => event.eventType === 'research_failed'),
      'Failure recovery must not overwrite or append a failure decision after an administrator terminal decision');
    process.env.CLAIM_CONTACT_HASH_SECRET = configuredHashSecret;
    pauseResearch = null;
    researchEntered = null;
    process.env.TELNYX_API_KEY = 'fake-only';
    process.env.TELNYX_VERIFY_PROFILE_ID = 'fake-profile';
    for (const [accountId, phone] of [['route-sms', '+19205550160'], ['route-delivery-failure', '+19205550161']]) {
      const next = (await safeBody(await create(request(accountId, { contractorId: accountId })))).claim;
      await saveResearchDecision(next.id, {
        status: 'challenge_pending', confidence: 'high', summary: 'PRIVATE fixture', model: 'fixture',
        questions: [], conflicts: [], citations: [{ url: 'https://official.example.test', title: 'Official fixture' }],
        contacts: [{ type: 'phone', value: phone, sourceType: 'website', sourceUrl: 'https://official.example.test',
          sourceTitle: 'Official fixture', official: true, active: true, isEligible: true, eligibilityReason: 'Official' }],
      });
      const evidence = (await safeBody(await current(request(accountId)))).claim.evidence[0].id;
      providerFailure = accountId === 'route-delivery-failure';
      const delivered = await challenge(request(accountId, { evidenceId: evidence }));
      if (providerFailure) {
        assert.equal(delivered.status, 503);
        await safeBody(delivered);
        assert.equal((await safeBody(await current(request(accountId)))).claim.status, 'needs_review');
      } else {
        assert.equal(delivered.status, 200);
        const sms = (await safeBody(delivered)).challenge;
        for (let i = 0; i < 100; i++) rateLimit(`business-claims:confirm:${accountId}:192.0.2.99:${next.id}`, 100, 600_000);
        const before = providerCalls;
        assert.equal((await confirm(request(accountId, { challengeId: sms.id, code: '123456' }, '192.0.2.99'))).status, 429);
        assert.equal(providerCalls, before, 'Rate limited confirmation does not call Telnyx');
        assert.equal((await confirm(request(accountId, { challengeId: sms.id, code: '123456' }))).status, 200);
        assert.equal(providerCalls, before + 1);
      }
    }
    assert.equal((await current(request('route-owner', undefined, undefined, 'business'))).status, 200);
    await query("UPDATE accounts SET role='consumer' WHERE id='route-owner'");
    assert.equal((await current(request('route-owner'))).status, 403, 'Role changes take effect on next request');
    console.log('PASS exported claimant routes: authentication, fresh roles, strict schemas, ownership, states, rate limits, masked responses, provider failure, and activation');
  } finally { globalThis.fetch = originalFetch; }
}

async function adminRouteTests() {
  const { NextRequest } = await import('next/server');
  const { createSessionToken } = await import('../src/lib/auth');
  const { createAccountToken } = await import('../src/lib/accounts');
  const list = (await import('../src/app/api/admin/business-claims/route')).GET;
  const { GET: detail, PATCH: decide } = await import('../src/app/api/admin/business-claims/[id]/route');
  const rescan = (await import('../src/app/api/admin/business-claims/[id]/research/route')).POST;
  const { createBusinessClaim, saveResearchDecision, getAdminClaimDetail } = await import('../src/lib/business-claims');
  const { rateLimit } = await import('../src/lib/rate-limit');
  const adminCookie = `admin_session=${encodeURIComponent(createSessionToken())}`;
  const accountCookie = `account_session=${createAccountToken('admin-route-owner', 'business')}`;
  const request = (method = 'GET', body?: unknown, cookie = adminCookie, ip = '192.0.2.170') =>
    new NextRequest('https://example.test/api/admin/business-claims', {
      method, headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': ip },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const context = (id: string) => ({ params: Promise.resolve({ id }) });
  const json = async (response: Response) => {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    for (const forbidden of ['contact_value', 'contact_hash', 'code_hash', 'codeHash', 'contactHash',
      'admin-route-code-secret', 'admin-route-provider-secret', 'providerReference', 'rawProviderBody',
      'admin-route-password-secret', 'PRIVATE_PROVIDER_ERROR', 'fake-only']) {
      assert.ok(!text.includes(forbidden), `Admin route leaked ${forbidden}`);
    }
    return JSON.parse(text);
  };
  for (const cookie of ['', accountCookie, 'admin_session=forged',
    `admin_session=admin:9999999999999.${'z'.repeat(64)}`,
    `admin_session=${encodeURIComponent(createAccountToken('admin-route-owner', 'business'))}`]) {
    for (const response of [await list(request('GET', undefined, cookie)),
      await detail(request('GET', undefined, cookie), context('missing')),
      await decide(request('PATCH', { action: 'approve', note: 'Test' }, cookie), context('missing')),
      await rescan(request('POST', {}, cookie), context('missing'))]) {
      assert.equal(response.status, 401);
      assert.deepEqual(await json(response), { error: 'Unauthorized' });
    }
  }
  const claims: Record<string, string> = {};
  for (const name of ['owner', 'rival', 'reject', 'rescan', 'failure', 'terminal-race', 'limit', 'unique-race']) {
    const id = `admin-route-${name}`;
    await query('INSERT INTO accounts (id,role,email,password_hash) VALUES ($1,$2,$3,$4)',
      [id, 'business', `${id}@example.test`, 'admin-route-password-secret']);
    if (name !== 'rival') await query('INSERT INTO contractors (id,name,category) VALUES ($1,$2,$3)', [id, id, 'roofing']);
    claims[name] = (await createBusinessClaim(id, name === 'rival' ? 'admin-route-owner' : id)).id;
  }
  const researchDecision: ClaimResearchDecision = {
    status: 'needs_review', confidence: 'medium', summary: 'Admin private grounded summary', model: 'fixture-model',
    questions: ['Confirm public business identity'], conflicts: ['Identity question remains'],
    citations: [{ url: 'https://admin.example.test/contact', title: 'Grounded source' }],
    contacts: [{ type: 'email', value: 'admin-private@example.test', sourceType: 'website',
      sourceUrl: 'https://admin.example.test/contact', sourceTitle: 'Grounded source', official: true,
      active: true, isEligible: false, eligibilityReason: 'Needs identity review' }],
  };
  await saveResearchDecision(claims.owner, researchDecision);
  const evidenceId = (await getAdminClaimDetail(claims.owner))!.evidence[0].id;
  await query(`INSERT INTO business_claim_challenges
    (id,claim_id,evidence_id,channel,provider,provider_reference,code_hash,status,expires_at)
    VALUES ('admin-route-challenge',$1,$2,'email','resend','admin-route-provider-secret','admin-route-code-secret','sent',now()+interval '5 minutes')`,
  [claims.owner, evidenceId]);
  const queueResponse = await list(request());
  assert.equal(queueResponse.status, 200);
  const queue = await json(queueResponse);
  assert.ok(queue.claims.some((claim: { id: string; aiSummary: string }) => claim.id === claims.owner && claim.aiSummary === researchDecision.summary));
  const ownerDetail = await json(await detail(request(), context(claims.owner)));
  assert.deepEqual(ownerDetail.citations, researchDecision.citations);
  assert.deepEqual(ownerDetail.conflicts, researchDecision.conflicts);
  assert.equal(ownerDetail.evidence[0].sourceUrl, researchDecision.contacts[0].sourceUrl);
  assert.equal(ownerDetail.challenges[0].status, 'sent');
  assert.ok(!JSON.stringify(ownerDetail).includes('admin-private@example.test'));
  for (const cookie of ['', accountCookie]) {
    const response = await detail(request('GET', undefined, cookie), context(claims.owner));
    assert.equal(response.status, 401);
    assert.ok(!JSON.stringify(await json(response)).includes('Admin private grounded summary'));
    assert.equal((await decide(request('PATCH', { action: 'approve', note: 'Unauthorized decision' }, cookie), context(claims.owner))).status, 401);
    assert.equal((await rescan(request('POST', {}, cookie), context(claims.owner))).status, 401);
  }
  assert.equal((await getAdminClaimDetail(claims.owner))!.claim.status, 'needs_review');
  for (const response of [await detail(request(), context('missing')),
    await decide(request('PATCH', { action: 'approve', note: 'Review' }), context('missing')),
    await rescan(request('POST', {}), context('missing'))]) assert.equal(response.status, 404);

  for (const action of ['approve', 'reject', 'redact']) {
    for (const note of [undefined, null, false, 3, '', ' \n\t ', 'x'.repeat(501)]) {
      assert.equal((await decide(request('PATCH', { action, note }), context(claims.owner))).status, 400);
    }
  }
  for (const body of [null, [], 'approve', {}, { action: 'unknown', note: 'Review' },
    { action: 'approve', note: 'Review', status: 'verified' }, { action: 'approve', note: 'Review', accountId: 'other' }]) {
    assert.equal((await decide(request('PATCH', body), context(claims.owner))).status, 400);
  }
  assert.equal((await decide(new NextRequest('https://example.test/api/admin/business-claims', {
    method: 'PATCH', headers: { cookie: adminCookie }, body: '{invalid',
  }), context(claims.owner))).status, 400);
  assert.equal((await decide(request('PATCH', { action: 'redact', note: 'Retention' }), context(claims.owner))).status, 409);
  assert.ok(!(await getAdminClaimDetail(claims.owner))!.audit.some((event) => event.eventType === 'claim_redacted'));
  const approve = await decide(request('PATCH', { action: 'approve', note: `  ${'a'.repeat(500)}  ` }), context(claims.owner));
  assert.equal(approve.status, 200);
  assert.deepEqual(await json(approve), { claimId: claims.owner, status: 'verified' });
  const approved = await json(await detail(request(), context(claims.owner)));
  assert.equal(approved.claim.decisionNote, 'a'.repeat(500));
  assert.ok(approved.audit.some((event: { eventType: string }) => event.eventType === 'claim_verified'));
  assert.ok(approved.audit.some((event: { safeDetails: { action?: string } }) => event.safeDetails.action === 'approve'));
  const rival = await decide(request('PATCH', { action: 'approve', note: 'Competing ownership review' }), context(claims.rival));
  assert.equal(rival.status, 200);
  assert.equal((await json(rival)).status, 'needs_review');
  assert.deepEqual((await query("SELECT id FROM accounts WHERE listing_id='admin-route-owner' AND verification_status='verified'")).map((row) => row.id), ['admin-route-owner']);
  const escalated = await json(await detail(request(), context(claims.rival)));
  assert.ok(escalated.audit.some((event: { safeDetails: { reason?: string } }) => event.safeDetails.reason === 'listing_owned'));
  assert.equal(escalated.claim.decisionNote, 'Competing ownership review');
  assert.equal((await decide(request('PATCH', { action: 'reject', note: '  Evidence insufficient  ' }), context(claims.reject))).status, 200);
  const rejected = await json(await detail(request(), context(claims.reject)));
  assert.equal(rejected.claim.decisionNote, 'Evidence insufficient');
  assert.ok(rejected.audit.some((event: { eventType: string }) => event.eventType === 'claim_rejected'));
  for (const id of [claims.owner, claims.reject]) {
    for (const action of ['approve', 'reject']) assert.equal((await decide(request('PATCH', { action, note: 'No reversal' }), context(id))).status, 409);
    assert.equal((await rescan(request('POST', {}), context(id))).status, 409);
    const redacted = await decide(request('PATCH', { action: 'redact', note: 'Do not retain this redaction text' }), context(id));
    assert.equal(redacted.status, 200);
    assert.equal((await json(redacted)).redacted, true);
    const state = await json(await detail(request(), context(id)));
    assert.ok(state.audit.some((event: { eventType: string }) => event.eventType === 'claim_redacted'));
    assert.ok(!JSON.stringify(state).includes('Do not retain this redaction text'));
  }
  assert.equal((await query('SELECT contact_value,contact_hash FROM business_claim_evidence WHERE id=$1', [evidenceId]))[0].contact_value, null);
  assert.equal((await query("SELECT listing_id FROM accounts WHERE id='admin-route-owner'"))[0].listing_id, 'admin-route-owner');
  assert.ok(!(await json(await list(request()))).claims.some((claim: { id: string }) => claim.id === claims.owner || claim.id === claims.reject));

  // Force a real unique-index race through the exported PATCH handler.
  await query(`INSERT INTO accounts (id,role,email,password_hash,listing_id) VALUES
    ('admin-route-external','business','admin-route-external@example.test','fixture','admin-route-unique-race')`);
  const writer = await getPool().connect();
  let pending: Promise<Response> | undefined;
  try {
    await writer.query('BEGIN');
    await writer.query("UPDATE accounts SET verification_status='verified' WHERE id='admin-route-external'");
    pending = decide(request('PATCH', { action: 'approve', note: 'Racing admin decision' }), context(claims['unique-race']));
    const deadline = Date.now() + 5000;
    let blocked = false;
    while (Date.now() < deadline) {
      blocked = (await query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE 'UPDATE accounts SET listing_id=%'`)).length > 0;
      if (blocked) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(blocked, 'Actual PATCH reaches competing unique-index write');
    await writer.query('COMMIT');
    assert.equal((await json(await pending)).status, 'needs_review');
    const state = await json(await detail(request(), context(claims['unique-race'])));
    assert.equal(state.claim.decisionNote, 'Racing admin decision');
    assert.ok(state.audit.some((event: { safeDetails: { reason?: string } }) => event.safeDetails.reason === 'ownership_race'));
    assert.ok(state.audit.some((event: { safeDetails: { action?: string } }) => event.safeDetails.action === 'approve'));
    assert.equal((await query("SELECT listing_id FROM accounts WHERE id='admin-route-unique-race'"))[0].listing_id, null);
  } finally {
    await writer.query('ROLLBACK'); writer.release();
    if (pending) await Promise.allSettled([pending]);
  }

  const originalFetch = globalThis.fetch;
  let calls = 0;
  let providerFailure = false;
  let entered: (() => void) | undefined;
  let pause: Promise<void> | undefined;
  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes('generativelanguage.googleapis.com'));
    calls++; entered?.(); if (pause) await pause;
    if (providerFailure) throw new Error('PRIVATE_PROVIDER_ERROR');
    return Response.json({ rawProviderBody: 'PRIVATE_PROVIDER_ERROR', candidates: [{ content: { parts: [{ text: JSON.stringify({
      confidence: 'high', summary: 'Grounded administrator rescan', questions: [], conflicts: [],
      contacts: [{ type: 'email', value: 'rescan-private@example.test', sourceType: 'website',
        sourceUrl: 'https://admin.example.test/contact', official: true, active: true }],
    }) }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://admin.example.test/contact', title: 'Grounded rescan source' } }] } }] });
  };
  try {
    await saveResearchDecision(claims.rescan, researchDecision);
    const previousEvidence = (await getAdminClaimDetail(claims.rescan))!.evidence[0].id;
    await query('UPDATE business_ownership_claims SET selected_evidence_id=$1 WHERE id=$2', [previousEvidence, claims.rescan]);
    await query(`INSERT INTO business_claim_challenges
      (id,claim_id,evidence_id,channel,provider,code_hash,status,expires_at)
      VALUES ('admin-rescan-old',$1,$2,'email','resend','admin-route-code-secret','sent',now()+interval '5 minutes')`,
    [claims.rescan, previousEvidence]);
    for (const body of [null, [], { claimId: claims.owner }]) assert.equal((await rescan(request('POST', body), context(claims.rescan))).status, 400);
    let release!: () => void;
    pause = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const first = rescan(request('POST', {}), context(claims.rescan));
    await started;
    assert.equal((await rescan(request('POST', {}), context(claims.rescan))).status, 409);
    assert.equal(calls, 1);
    release(); pause = undefined; entered = undefined;
    assert.equal((await json(await first)).claim.status, 'challenge_pending');
    const scanned = await json(await detail(request(), context(claims.rescan)));
    assert.ok(scanned.audit.some((event: { actorType: string; eventType: string }) => event.actorType === 'admin' && event.eventType === 'research_started'));
    assert.equal(scanned.claim.selectedEvidenceId, null);
    assert.equal(scanned.evidence.find((evidence: { id: string }) => evidence.id === previousEvidence).isEligible, false);
    assert.ok(scanned.evidence.some((evidence: { id: string; isEligible: boolean }) => evidence.id !== previousEvidence && evidence.isEligible));
    assert.deepEqual((await query("SELECT status,code_hash FROM business_claim_challenges WHERE id='admin-rescan-old'"))[0], { status: 'expired', code_hash: null });
    assert.equal((await rescan(request('POST', {}), context(claims.rescan))).status, 409);
    await query("UPDATE business_ownership_claims SET status='failed' WHERE id=$1", [claims.failure]);
    providerFailure = true;
    assert.equal((await json(await rescan(request('POST', {}), context(claims.failure)))).claim.status, 'needs_review');
    providerFailure = false;
    const hashSecret = process.env.CLAIM_CONTACT_HASH_SECRET;
    delete process.env.CLAIM_CONTACT_HASH_SECRET;
    try {
      const failure = await rescan(request('POST', {}), context(claims.failure));
      assert.equal(failure.status, 503); await json(failure);
      const state = await json(await detail(request(), context(claims.failure)));
      assert.equal(state.claim.status, 'needs_review');
      assert.ok(state.audit.some((event: { eventType: string }) => event.eventType === 'research_failed'));
    } finally { process.env.CLAIM_CONTACT_HASH_SECRET = hashSecret; }
    pause = new Promise<void>((resolve) => { release = resolve; });
    const raceStarted = new Promise<void>((resolve) => { entered = resolve; });
    const race = rescan(request('POST', {}), context(claims['terminal-race']));
    await raceStarted;
    assert.equal((await decide(request('PATCH', { action: 'reject', note: 'Terminal while researching' }), context(claims['terminal-race']))).status, 200);
    release(); pause = undefined; entered = undefined;
    assert.equal((await race).status, 409);
    assert.equal((await json(await detail(request(), context(claims['terminal-race'])))).claim.status, 'rejected');
    await query(`CREATE FUNCTION fail_admin_research_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type='research_started' THEN RAISE EXCEPTION 'PRIVATE_PROVIDER_ERROR'; END IF; RETURN NEW; END $$`);
    await query('CREATE TRIGGER fail_admin_research_audit BEFORE INSERT ON business_claim_audit_events FOR EACH ROW EXECUTE FUNCTION fail_admin_research_audit()');
    try {
      const beforeReservation = calls;
      const failure = await rescan(request('POST', {}), context(claims.limit));
      assert.equal(failure.status, 503); await json(failure);
      assert.equal(calls, beforeReservation, 'Failed reservation audit cannot start provider research');
      assert.equal((await getAdminClaimDetail(claims.limit))!.claim.status, 'pending_research');
      assert.ok(!(await getAdminClaimDetail(claims.limit))!.audit.some((event) => event.eventType === 'research_started'));
    } finally {
      await query('DROP TRIGGER fail_admin_research_audit ON business_claim_audit_events');
      await query('DROP FUNCTION fail_admin_research_audit()');
    }
    for (let count = 0; count < 3; count++) rateLimit(`admin-business-claims:research:claim:${claims.limit}`, 3, 600_000);
    const before = calls;
    assert.equal((await rescan(request('POST', {}), context(claims.limit))).status, 429);
    assert.equal(calls, before);
    for (let count = 0; count < 30; count++) rateLimit(`admin-business-claims:decision:claim:${claims.limit}`, 30, 600_000);
    assert.equal((await decide(request('PATCH', { action: 'approve', note: 'Rate limited' }), context(claims.limit))).status, 429);
  } finally { globalThis.fetch = originalFetch; }
  console.log('PASS exported admin routes: admin-only sessions, private projections, strict notes/schema, decisions, uniqueness race, terminal redaction, audit, rescan reservation/recovery and limits');
}

async function runDisposable() {
  // Fixed, isolated test database; refuse to reuse any existing database.
  const database = 'fcr_task7_claims_20260908';
  const admin = new Pool({ connectionString: 'postgresql://127.0.0.1:55439/postgres', max: 1 });
  let created = false;
  try {
    const location = (await admin.query('SHOW data_directory')).rows[0].data_directory as string;
    assert.ok(location.startsWith('/Volumes/Backup drive/Chatgpt/'), 'Test PostgreSQL must use external-drive storage');
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0, 'Refusing to reuse existing database');
    await admin.query('CREATE DATABASE fcr_task7_claims_20260908');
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
    await integratedWorkflowTests();
    await lifecycleTests();
    await claimantRouteTests();
    await adminRouteTests();
  } finally {
    if (created) {
      await getPool().end();
      await admin.query('DROP DATABASE fcr_task7_claims_20260908');
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0);
      console.log('PASS exact disposable database removed');
    }
    await admin.end();
  }
}

runDisposable().catch((error) => { console.error(error); process.exitCode = 1; });
