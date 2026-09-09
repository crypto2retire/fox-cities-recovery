import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Pool } from 'pg';
import { getPool, query } from '../src/lib/db';
import type { ClaimResearchDecision } from '../src/lib/business-claim-policy';

type RecordedCall = { url: string; init: RequestInit; body: Record<string, unknown> };

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function expectReject(run: () => Promise<unknown>, fragment: string, forbidden: string[] = []) {
  let message = '';
  try { await run(); } catch (error) { message = String(error); }
  assert.ok(message.toLowerCase().includes(fragment.toLowerCase()), message || `Expected rejection containing ${fragment}`);
  for (const value of forbidden) assert.ok(!message.includes(value), `Error leaked private value: ${message}`);
}

async function providerContracts() {
  const { sendEmailVerification } = await import('../src/lib/resend-verification');
  const { startSmsVerification, checkSmsVerification } = await import('../src/lib/telnyx-verification');
  const calls: RecordedCall[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ url, init, body });
    if (url === 'https://api.resend.com/emails') return response({ id: 'email-provider-reference' });
    if (url === 'https://api.telnyx.com/v2/verifications/sms') return response({ data: { id: 'sms-provider-reference', status: 'pending' } });
    return response({ data: { phone_number: '+19205550123', response_code: 'accepted' } });
  };

  const email = await sendEmailVerification({
    to: 'public@example.test', code: '123456', apiKey: 'resend-test-key', from: 'Fox Cities Recovery <verify@example.test>',
  }, fakeFetch);
  assert.deepEqual(email, { providerReference: 'email-provider-reference' });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.method, 'POST');
  const emailHeaders = new Headers(calls[0].init.headers);
  assert.equal(emailHeaders.get('authorization'), 'Bearer resend-test-key');
  assert.equal(emailHeaders.get('content-type'), 'application/json');
  assert.match(emailHeaders.get('user-agent') ?? '', /fox-cities-recovery/i);
  assert.equal(calls[0].body.to, 'public@example.test');
  assert.match(String(calls[0].body.text), /public business contact/i);
  assert.match(String(calls[0].body.text), /never ask/i);
  assert.match(String(calls[0].body.text), /123456/);

  const sms = await startSmsVerification({
    phoneNumber: '+19205550123', apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
  }, fakeFetch);
  assert.deepEqual(sms, { providerReference: 'sms-provider-reference' });
  assert.equal(calls[1].url, 'https://api.telnyx.com/v2/verifications/sms');
  assert.equal(new Headers(calls[1].init.headers).get('authorization'), 'Bearer telnyx-test-key');
  assert.deepEqual(calls[1].body, { phone_number: '+19205550123', verify_profile_id: 'profile-test-id' });

  const checked = await checkSmsVerification({
    phoneNumber: '+19205550123', code: '654321', apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
  }, fakeFetch);
  assert.deepEqual(checked, { status: 'accepted' });
  assert.equal(calls[2].url, 'https://api.telnyx.com/v2/verifications/by_phone_number/%2B19205550123/actions/verify');
  assert.deepEqual(calls[2].body, { code: '654321', verify_profile_id: 'profile-test-id' });

  for (const [providerCode, safeStatus] of [
    ['rejected', 'rejected'], ['expired', 'expired'], ['max_attempts_exceeded', 'attempts_exceeded'],
    ['timeout', 'failed'], ['something_new', 'failed'],
  ] as const) {
    const result = await checkSmsVerification({
      phoneNumber: '+19205550123', code: '654321', apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
    }, async () => response({ data: { phone_number: '+19205550123', response_code: providerCode } }));
    assert.equal(result.status, safeStatus, providerCode);
  }
  const malformed = await checkSmsVerification({
    phoneNumber: '+19205550123', code: '654321', apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
  }, async () => response({ data: {} }));
  assert.deepEqual(malformed, { status: 'failed' });

  const privateValues = ['public@example.test', '+19205550123', 'secret provider details'];
  const originalTimeout = AbortSignal.timeout;
  let timeoutRequests = 0;
  let abortedRequests = 0;
  // Advance only the provider's native deadline; never make a network request
  // or wait fifteen real seconds to exercise a hung provider.
  AbortSignal.timeout = (milliseconds: number) => {
    assert.equal(milliseconds, 15_000);
    timeoutRequests++;
    const controller = new AbortController();
    queueMicrotask(() => controller.abort(new DOMException('Synthetic deadline', 'TimeoutError')));
    return controller.signal;
  };
  const hungFetch: typeof fetch = async (_input, init) => {
    if (!init?.signal) return response({ id: 'unbounded-provider', data: { id: 'unbounded-provider', status: 'pending', response_code: 'accepted' } });
    return new Promise((_resolve, reject) => {
      const abort = () => { abortedRequests++; reject(init.signal!.reason); };
      if (init.signal!.aborted) abort();
      else init.signal!.addEventListener('abort', abort, { once: true });
    });
  };
  try {
    await expectReject(() => sendEmailVerification({ to: 'public@example.test', code: '123456',
      apiKey: 'synthetic-key', from: 'verify@example.test' }, hungFetch), 'delivery unavailable', privateValues);
    await expectReject(() => startSmsVerification({ phoneNumber: '+19205550123',
      apiKey: 'synthetic-key', verifyProfileId: 'synthetic-profile' }, hungFetch), 'delivery unavailable', privateValues);
    assert.deepEqual(await checkSmsVerification({ phoneNumber: '+19205550123', code: '123456',
      apiKey: 'synthetic-key', verifyProfileId: 'synthetic-profile' }, hungFetch), { status: 'failed' });
    assert.equal(timeoutRequests, 3, 'Every delivery/check request must set a bounded deadline');
    assert.equal(abortedRequests, 3, 'Every stalled provider must observe cancellation');
  } finally { AbortSignal.timeout = originalTimeout; }
  await expectReject(() => sendEmailVerification({
    to: privateValues[0], code: '123456', apiKey: 'resend-test-key', from: 'verify@example.test',
  }, async () => response({ message: `${privateValues[2]} ${privateValues[0]}` }, 422)), 'delivery unavailable', privateValues);
  await expectReject(() => startSmsVerification({
    phoneNumber: privateValues[1], apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
  }, async () => response({ errors: [{ detail: `${privateValues[2]} ${privateValues[1]}` }] }, 400)), 'delivery unavailable', privateValues);
  console.log('PASS provider endpoints, headers, accepted-only semantics, and redacted failures');
}

async function orchestrationContracts() {
  const { createBusinessClaim, saveResearchDecision, adminDecideClaim, getAdminClaimDetail } = await import('../src/lib/business-claims');
  const {
    CLAIM_CODE_TTL_MS, CLAIM_MAX_CODE_ATTEMPTS, CLAIM_RESEND_COOLDOWN_MS,
    sendClaimChallenge, confirmClaimChallenge,
  } = await import('../src/lib/verification-delivery');
  const now = new Date('2026-09-08T15:00:00.000Z');
  const calls: RecordedCall[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    if (url.includes('resend.com')) return response({ id: `resend-${calls.length}` });
    if (url.endsWith('/verifications/sms')) return response({ data: { id: `telnyx-${calls.length}`, status: 'pending' } });
    return response({ data: { phone_number: '+19205550123', response_code: 'accepted' } });
  };
  const context = { fetchImpl: fakeFetch, now: () => now, randomCode: () => '123456' };
  assert.equal(CLAIM_CODE_TTL_MS, 600_000);
  assert.equal(CLAIM_MAX_CODE_ATTEMPTS, 5);
  assert.equal(CLAIM_RESEND_COOLDOWN_MS, 60_000);

  await query(`INSERT INTO accounts (id,role,email,password_hash) VALUES
    ('provider-owner','business','owner@example.test','fixture'),
    ('provider-rival','business','rival@example.test','fixture'),
    ('provider-sms-owner','business','sms-owner@example.test','fixture'),
    ('provider-expired-owner','business','expired-owner@example.test','fixture'),
    ('provider-config-owner','business','config-owner@example.test','fixture'),
    ('provider-failure-owner','business','failure-owner@example.test','fixture'),
    ('provider-destination-owner','business','destination-owner@example.test','fixture'),
    ('provider-race-a','business','race-a@example.test','fixture'),
    ('provider-race-b','business','race-b@example.test','fixture'),
    ('provider-confirm-config','business','confirm-config@example.test','fixture'),
    ('provider-late-reject','business','late-reject@example.test','fixture'),
    ('provider-late-approve','business','late-approve@example.test','fixture'),
    ('provider-late-confirm','business','late-confirm@example.test','fixture'),
    ('provider-persistence-failure','business','persistence-failure@example.test','fixture')`);
  await query(`INSERT INTO contractors (id,name,category) VALUES
    ('provider-listing','Provider listing','roofing'),
    ('provider-sms-listing','Provider SMS listing','roofing'),
    ('provider-expired-listing','Provider expired listing','roofing'),
    ('provider-config-listing','Provider config listing','roofing'),
    ('provider-failure-listing','Provider failure listing','roofing'),
    ('provider-destination-listing','Provider destination listing','roofing'),
    ('provider-race-listing-a','Provider race listing A','roofing'),
    ('provider-race-listing-b','Provider race listing B','roofing'),
    ('provider-confirm-config-listing','Provider confirm config listing','roofing'),
    ('provider-late-reject-listing','Provider late reject listing','roofing'),
    ('provider-late-approve-listing','Provider late approve listing','roofing'),
    ('provider-late-confirm-listing','Provider late confirm listing','roofing'),
    ('provider-persistence-failure-listing','Provider persistence failure listing','roofing')`);
  const research: ClaimResearchDecision = {
    status: 'challenge_pending', confidence: 'high', summary: 'Official contacts found', model: 'fixture', questions: [], conflicts: [],
    citations: [{ url: 'https://official.example.test/contact', title: 'Official contact' }],
    contacts: [
      { type: 'email', value: 'public@example.test', sourceType: 'website', sourceUrl: 'https://official.example.test/contact',
        sourceTitle: 'Official contact', official: true, active: true, isEligible: true, eligibilityReason: 'Official grounded contact' },
      { type: 'phone', value: '+19205550123', sourceType: 'website', sourceUrl: 'https://official.example.test/contact',
        sourceTitle: 'Official contact', official: true, active: true, isEligible: true, eligibilityReason: 'Official grounded contact' },
    ],
  };
  const emailResearch = (email: string): ClaimResearchDecision => ({
    ...research,
    contacts: [{ ...research.contacts[0], value: email }],
  });
  const phoneResearch = (phone: string): ClaimResearchDecision => ({
    ...research,
    contacts: [{ ...research.contacts[1], value: phone }],
  });

  const raceClaimA = await createBusinessClaim('provider-race-a', 'provider-race-listing-a');
  const raceClaimB = await createBusinessClaim('provider-race-b', 'provider-race-listing-b');
  await saveResearchDecision(raceClaimA.id, emailResearch('shared-race@example.test'));
  await saveResearchDecision(raceClaimB.id, emailResearch('shared-race@example.test'));
  const raceEvidenceA = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [raceClaimA.id]))[0];
  const raceEvidenceB = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [raceClaimB.id]))[0];
  const insertionGate = await getPool().connect();
  let raceNetworkCalls = 0;
  try {
    await insertionGate.query('BEGIN');
    await insertionGate.query('LOCK TABLE business_claim_challenges IN SHARE MODE');
    const raceFetch: typeof fetch = async () => response({ id: `race-${++raceNetworkCalls}` });
    const sends = Promise.allSettled([
      sendClaimChallenge('provider-race-a', raceClaimA.id, raceEvidenceA.id, { ...context, fetchImpl: raceFetch }),
      sendClaimChallenge('provider-race-b', raceClaimB.id, raceEvidenceB.id, { ...context, fetchImpl: raceFetch }),
    ]);
    const deadline = Date.now() + 5000;
    let blockedWriters = false;
    while (Date.now() < deadline) {
      blockedWriters = (await query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND wait_event_type='Lock'
        AND (query LIKE '%business_claim_challenges%' OR query LIKE '%pg_advisory_xact_lock%')`)).length >= 2;
      if (blockedWriters) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(blockedWriters, 'Both concurrent sends must reach their serialization boundary');
    await insertionGate.query('COMMIT');
    const outcomes = await sends;
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1,
      'Exactly one concurrent send to the same contact may pass the cooldown');
    assert.equal(raceNetworkCalls, 1, 'Same-contact race may trigger only one provider request');
  } finally {
    await insertionGate.query('ROLLBACK').catch(() => undefined);
    insertionGate.release();
  }
  const claim = await createBusinessClaim('provider-owner', 'provider-listing');
  await saveResearchDecision(claim.id, research);
  const evidence = await query<{id:string;contact_type:'email'|'phone'}>(
    'SELECT id,contact_type FROM business_claim_evidence WHERE claim_id=$1 ORDER BY contact_type', [claim.id]);
  const emailEvidence = evidence.find((item) => item.contact_type === 'email')!;
  const phoneEvidence = evidence.find((item) => item.contact_type === 'phone')!;

  await expectReject(() => sendClaimChallenge('provider-rival', claim.id, emailEvidence.id, context), 'claim');
  assert.equal(calls.length, 0, 'Ownership rejection must happen before network delivery');
  await query('UPDATE business_claim_evidence SET is_eligible=false WHERE id=$1', [phoneEvidence.id]);
  await expectReject(() => sendClaimChallenge('provider-owner', claim.id, phoneEvidence.id, context), 'evidence');
  assert.equal(calls.length, 0, 'Ineligible evidence rejection must happen before network delivery');

  const sent = await sendClaimChallenge('provider-owner', claim.id, emailEvidence.id, context);
  assert.equal(sent.status, 'sent');
  assert.equal(sent.channel, 'email');
  assert.ok(!JSON.stringify(sent).includes('public@example.test'));
  assert.equal(calls[0].body.to, 'public@example.test', 'Destination must come from selected evidence');
  const stored = (await query<{code_hash:string;expires_at:Date;provider_reference:string}>(
    'SELECT code_hash,expires_at,provider_reference FROM business_claim_challenges WHERE id=$1', [sent.id]))[0];
  assert.ok(stored.code_hash && !stored.code_hash.includes('123456'));
  assert.equal(stored.expires_at.toISOString(), '2026-09-08T15:10:00.000Z');
  assert.equal(stored.provider_reference, 'resend-1');
  const destinationClaim = await createBusinessClaim('provider-destination-owner', 'provider-destination-listing');
  await saveResearchDecision(destinationClaim.id, research);
  const repeatedDestination = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [destinationClaim.id, 'email']))[0];
  await expectReject(() => sendClaimChallenge('provider-owner', claim.id, repeatedDestination.id, context), 'evidence');
  await expectReject(() => sendClaimChallenge('provider-destination-owner', destinationClaim.id, repeatedDestination.id, context), 'wait');
  assert.equal(calls.length, 1, 'Destination cooldown must reject before network delivery');
  await expectReject(() => sendClaimChallenge('provider-owner', claim.id, emailEvidence.id, context), 'wait');
  assert.equal(calls.length, 1, 'Cooldown rejection must happen before network delivery');

  now.setTime(now.getTime() + CLAIM_RESEND_COOLDOWN_MS);
  const replacement = await sendClaimChallenge('provider-owner', claim.id, emailEvidence.id, context);
  assert.equal((await query<{status:string}>('SELECT status FROM business_claim_challenges WHERE id=$1', [sent.id]))[0].status, 'expired');
  for (let attempt = 1; attempt <= CLAIM_MAX_CODE_ATTEMPTS; attempt += 1) {
    const result = await confirmClaimChallenge('provider-owner', claim.id, replacement.id, '000000', context);
    assert.equal(result.status, attempt === CLAIM_MAX_CODE_ATTEMPTS ? 'attempts_exceeded' : 'rejected');
  }
  await expectReject(() => confirmClaimChallenge('provider-owner', claim.id, replacement.id, '123456', context), 'challenge');
  assert.equal((await query<{attempt_count:number;status:string}>('SELECT attempt_count,status FROM business_claim_challenges WHERE id=$1', [replacement.id]))[0].attempt_count, 5);
  assert.ok((await getAdminClaimDetail(claim.id))?.audit.some((event) => event.eventType === 'challenge_attempts_exceeded'));

  now.setTime(now.getTime() + CLAIM_RESEND_COOLDOWN_MS);
  const valid = await sendClaimChallenge('provider-owner', claim.id, emailEvidence.id, context);
  const activated = await confirmClaimChallenge('provider-owner', claim.id, valid.id, '123456', context);
  assert.equal(activated.status, 'verified');
  assert.equal((await query<{listing_id:string}>('SELECT listing_id FROM accounts WHERE id=$1', ['provider-owner']))[0].listing_id, 'provider-listing');
  await expectReject(() => confirmClaimChallenge('provider-owner', claim.id, valid.id, '123456', context), 'challenge');

  const expiredClaim = await createBusinessClaim('provider-expired-owner', 'provider-expired-listing');
  await saveResearchDecision(expiredClaim.id, research);
  const expiredEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [expiredClaim.id, 'email']))[0];
  now.setTime(now.getTime() + CLAIM_RESEND_COOLDOWN_MS);
  const expiring = await sendClaimChallenge('provider-expired-owner', expiredClaim.id, expiredEvidence.id, context);
  now.setTime(now.getTime() + CLAIM_CODE_TTL_MS);
  assert.equal((await confirmClaimChallenge('provider-expired-owner', expiredClaim.id, expiring.id, '123456', context)).status, 'expired');
  assert.equal((await query<{code_hash:string|null}>('SELECT code_hash FROM business_claim_challenges WHERE id=$1', [expiring.id]))[0].code_hash, null);
  assert.equal((await query<{listing_id:string|null}>('SELECT listing_id FROM accounts WHERE id=$1', ['provider-expired-owner']))[0].listing_id, null);
  assert.ok((await getAdminClaimDetail(expiredClaim.id))?.audit.some((event) => event.eventType === 'challenge_expired'));

  const configClaim = await createBusinessClaim('provider-config-owner', 'provider-config-listing');
  await saveResearchDecision(configClaim.id, research);
  const configEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [configClaim.id, 'email']))[0];
  const codeHmacSecret = process.env.CLAIM_CODE_HMAC_SECRET;
  delete process.env.CLAIM_CODE_HMAC_SECRET;
  try {
    await expectReject(() => sendClaimChallenge('provider-config-owner', configClaim.id, configEvidence.id, context), 'delivery unavailable');
  } finally { process.env.CLAIM_CODE_HMAC_SECRET = codeHmacSecret; }
  assert.equal((await query<{status:string}>('SELECT status FROM business_claim_challenges WHERE claim_id=$1', [configClaim.id]))[0].status, 'failed');
  assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [configClaim.id]))[0].status, 'needs_review');
  assert.ok((await getAdminClaimDetail(configClaim.id))?.audit.some((event) => event.eventType === 'challenge_delivery_failed'));

  const failureClaim = await createBusinessClaim('provider-failure-owner', 'provider-failure-listing');
  await saveResearchDecision(failureClaim.id, research);
  const failureEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [failureClaim.id, 'email']))[0];
  now.setTime(now.getTime() + CLAIM_RESEND_COOLDOWN_MS);
  await expectReject(() => sendClaimChallenge('provider-failure-owner', failureClaim.id, failureEvidence.id, {
    ...context, fetchImpl: async () => response({ message: 'private provider diagnostic public@example.test' }, 503),
  }), 'delivery unavailable', ['public@example.test', 'private provider diagnostic']);
  assert.deepEqual((await query<{status:string;code_hash:string|null}>('SELECT status,code_hash FROM business_claim_challenges WHERE claim_id=$1', [failureClaim.id]))[0],
    { status: 'failed', code_hash: null });
  assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [failureClaim.id]))[0].status, 'needs_review');

  const confirmConfigClaim = await createBusinessClaim('provider-confirm-config', 'provider-confirm-config-listing');
  await saveResearchDecision(confirmConfigClaim.id, emailResearch('confirm-config@example.test'));
  const confirmConfigEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [confirmConfigClaim.id]))[0];
  const confirmConfigChallenge = await sendClaimChallenge('provider-confirm-config', confirmConfigClaim.id, confirmConfigEvidence.id, context);
  const hmacSecret = process.env.CLAIM_CODE_HMAC_SECRET;
  delete process.env.CLAIM_CODE_HMAC_SECRET;
  try {
    assert.equal((await confirmClaimChallenge('provider-confirm-config', confirmConfigClaim.id, confirmConfigChallenge.id, '123456', context)).status, 'failed');
  } finally { process.env.CLAIM_CODE_HMAC_SECRET = hmacSecret; }
  assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [confirmConfigClaim.id]))[0].status, 'needs_review');
  assert.ok((await getAdminClaimDetail(confirmConfigClaim.id))?.audit.some((event) => event.eventType === 'challenge_confirmation_failed'));

  async function lateDeliveryDecision(action: 'approve' | 'reject', accountId: string, listingId: string, email: string) {
    const lateClaim = await createBusinessClaim(accountId, listingId);
    await saveResearchDecision(lateClaim.id, emailResearch(email));
    const lateEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [lateClaim.id]))[0];
    let release!: () => void;
    let entered!: () => void;
    const enteredProvider = new Promise<void>((resolve) => { entered = resolve; });
    const releaseProvider = new Promise<void>((resolve) => { release = resolve; });
    const lateSend = sendClaimChallenge(accountId, lateClaim.id, lateEvidence.id, {
      ...context,
      fetchImpl: async () => { entered(); await releaseProvider; return action === 'approve'
        ? response({ id: 'late-provider-success' })
        : response({ message: 'late provider failure' }, 503); },
    });
    await enteredProvider;
    await adminDecideClaim(lateClaim.id, action, `Administrator ${action} during delivery`);
    release();
    let lateError: unknown;
    try { await lateSend; } catch (error) { lateError = error; }
    assert.equal((lateError as Error)?.message, 'Verification delivery unavailable');
    const lateCause = (lateError as Error & { cause?: unknown }).cause;
    const supersededWasDistinguished = lateCause instanceof AggregateError
      ? lateCause.errors.some((error) => (error as Error)?.constructor.name === 'ChallengeSupersededError')
      : (lateCause as Error)?.constructor.name === 'ChallengeSupersededError';
    assert.ok(supersededWasDistinguished, 'Late terminal decisions must be distinguished internally as supersession');
    assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [lateClaim.id]))[0].status,
      action === 'approve' ? 'verified' : 'rejected');
  }
  await lateDeliveryDecision('reject', 'provider-late-reject', 'provider-late-reject-listing', 'late-reject@example.test');
  await lateDeliveryDecision('approve', 'provider-late-approve', 'provider-late-approve-listing', 'late-approve@example.test');

  const persistenceClaim = await createBusinessClaim('provider-persistence-failure', 'provider-persistence-failure-listing');
  await saveResearchDecision(persistenceClaim.id, emailResearch('persistence-failure@example.test'));
  const persistenceEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [persistenceClaim.id]))[0];
  await query(`CREATE FUNCTION test_reject_delivery_failure_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type = 'challenge_delivery_failed' THEN RAISE EXCEPTION 'test delivery audit unavailable'; END IF; RETURN NEW; END $$`);
  await query('CREATE TRIGGER test_reject_delivery_failure_audit BEFORE INSERT ON business_claim_audit_events FOR EACH ROW EXECUTE FUNCTION test_reject_delivery_failure_audit()');
  let persistenceError: unknown;
  try {
    await sendClaimChallenge('provider-persistence-failure', persistenceClaim.id, persistenceEvidence.id, {
      ...context, fetchImpl: async () => response({ message: 'provider unavailable' }, 503),
    });
  } catch (error) { persistenceError = error; }
  assert.equal((persistenceError as Error)?.message, 'Verification delivery unavailable');
  const persistenceCause = (persistenceError as Error & { cause?: unknown }).cause;
  assert.ok(persistenceCause instanceof AggregateError, 'Internal persistence failure must remain available as the generic error cause');
  assert.ok(persistenceCause.errors.some((error) => String(error).includes('test delivery audit unavailable')),
    'Internal cause must identify the failed persistence boundary');
  assert.deepEqual((await query<{challenge_status:string;claim_status:string}>(`SELECT challenge.status AS challenge_status,claim.status AS claim_status
    FROM business_claim_challenges challenge JOIN business_ownership_claims claim ON claim.id=challenge.claim_id
    WHERE challenge.claim_id=$1`, [persistenceClaim.id]))[0], { challenge_status: 'pending', claim_status: 'challenge_pending' });
  await query('DROP TRIGGER test_reject_delivery_failure_audit ON business_claim_audit_events');
  await query('DROP FUNCTION test_reject_delivery_failure_audit()');
  now.setTime(now.getTime() + CLAIM_RESEND_COOLDOWN_MS);
  assert.equal((await sendClaimChallenge('provider-persistence-failure', persistenceClaim.id, persistenceEvidence.id, context)).status, 'sent',
    'A rolled-back failure transition remains recoverable through a later resend');

  const smsClaim = await createBusinessClaim('provider-sms-owner', 'provider-sms-listing');
  await saveResearchDecision(smsClaim.id, phoneResearch('+19205550123'));
  const smsEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [smsClaim.id, 'phone']))[0];
  delete process.env.CLAIM_CODE_HMAC_SECRET;
  const smsSent = await sendClaimChallenge('provider-sms-owner', smsClaim.id, smsEvidence.id, context);
  process.env.CLAIM_CODE_HMAC_SECRET = hmacSecret;
  assert.equal(smsSent.channel, 'sms');
  assert.equal((await query<{code_hash:string|null}>('SELECT code_hash FROM business_claim_challenges WHERE id=$1', [smsSent.id]))[0].code_hash, null);
  let releaseAccepted!: () => void;
  let enteredAccepted!: () => void;
  const acceptedEntered = new Promise<void>((resolve) => { enteredAccepted = resolve; });
  const acceptedRelease = new Promise<void>((resolve) => { releaseAccepted = resolve; });
  let verifyCalls = 0;
  const firstConfirmation = confirmClaimChallenge('provider-sms-owner', smsClaim.id, smsSent.id, '654321', {
    ...context,
    fetchImpl: async () => { verifyCalls += 1; enteredAccepted(); await acceptedRelease;
      return response({ data: { phone_number: '+19205550123', response_code: 'accepted' } }); },
  });
  await acceptedEntered;
  await expectReject(() => confirmClaimChallenge('provider-sms-owner', smsClaim.id, smsSent.id, '654321', context), 'challenge');
  releaseAccepted();
  assert.equal((await firstConfirmation).status, 'verified');
  assert.equal(verifyCalls, 1, 'Only one overlapping Telnyx confirmation may reach the provider');

  const lateConfirmClaim = await createBusinessClaim('provider-late-confirm', 'provider-late-confirm-listing');
  await saveResearchDecision(lateConfirmClaim.id, phoneResearch('+19205550999'));
  const lateConfirmEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [lateConfirmClaim.id]))[0];
  const lateConfirmChallenge = await sendClaimChallenge('provider-late-confirm', lateConfirmClaim.id, lateConfirmEvidence.id, context);
  let releaseLateConfirm!: () => void;
  let enteredLateConfirm!: () => void;
  const lateConfirmEntered = new Promise<void>((resolve) => { enteredLateConfirm = resolve; });
  const lateConfirmRelease = new Promise<void>((resolve) => { releaseLateConfirm = resolve; });
  const lateConfirmation = confirmClaimChallenge('provider-late-confirm', lateConfirmClaim.id, lateConfirmChallenge.id, '654321', {
    ...context,
    fetchImpl: async () => { enteredLateConfirm(); await lateConfirmRelease;
      return response({ data: { phone_number: '+19205550999', response_code: 'accepted' } }); },
  });
  await lateConfirmEntered;
  await adminDecideClaim(lateConfirmClaim.id, 'reject', 'Administrator rejected during confirmation');
  releaseLateConfirm();
  assert.equal((await lateConfirmation).status, 'superseded');
  assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [lateConfirmClaim.id]))[0].status, 'rejected');

  for (const [index, operation] of ['email-send', 'sms-send', 'sms-check'].entries()) {
    const accountId = `synthetic-timeout-${operation}`;
    await query(`INSERT INTO accounts (id,role,email,password_hash) VALUES ($1,'business',$2,'fixture-only')`, [accountId, `${accountId}@example.test`]);
    await query(`INSERT INTO contractors (id,name,category) VALUES ($1,$2,'roofing')`, [accountId, `Synthetic ${operation} timeout fixture`]);
    const timeoutClaim = await createBusinessClaim(accountId, accountId);
    await saveResearchDecision(timeoutClaim.id, operation === 'email-send' ? emailResearch(`${accountId}@example.test`) : phoneResearch(`+1202555012${index}`));
    const evidenceId = (await query<{ id: string }>('SELECT id FROM business_claim_evidence WHERE claim_id=$1', [timeoutClaim.id]))[0].id;
    const challenge = operation === 'sms-check' ? await sendClaimChallenge(accountId, timeoutClaim.id, evidenceId, context) : null;
    const originalTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (milliseconds) => {
      assert.equal(milliseconds, 15_000);
      const controller = new AbortController();
      queueMicrotask(() => controller.abort(new DOMException('Synthetic private timeout diagnostic', 'TimeoutError')));
      return controller.signal;
    };
    const timeoutContext = { ...context, fetchImpl: (async (_input, init) => {
      assert.ok(init?.signal, 'Provider must supply a cancellation deadline');
      return new Promise<Response>((_resolve, reject) => {
        if (init.signal!.aborted) reject(init.signal!.reason);
        else init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    }) as typeof fetch };
    try {
      if (challenge) assert.equal((await confirmClaimChallenge(accountId, timeoutClaim.id, challenge.id, '123456', timeoutContext)).status, 'failed');
      else await expectReject(() => sendClaimChallenge(accountId, timeoutClaim.id, evidenceId, timeoutContext), 'delivery unavailable', ['Synthetic private timeout diagnostic']);
    } finally { AbortSignal.timeout = originalTimeout; }
    const detail = (await getAdminClaimDetail(timeoutClaim.id))!;
    assert.equal(detail.claim.status, 'needs_review', `${operation} timeout must become actionable review`);
    assert.ok(detail.challenges.every((item) => item.status === 'failed'));
    assert.ok(detail.audit.some((event) => event.eventType === (challenge ? 'challenge_confirmation_failed' : 'challenge_delivery_failed')));
    assert.equal((await query('SELECT listing_id FROM accounts WHERE id=$1', [accountId]))[0].listing_id, null);
    assert.ok(!JSON.stringify(detail).includes('Synthetic private timeout diagnostic'));
  }
  console.log('PASS bounded Resend/Telnyx send/check cancellation reaches audited review without activation');

  console.log('PASS claim ownership, eligible server destination, cooldown, attempts, replay, HMAC, expiry, and SMS activation');
}

async function run() {
  await providerContracts();
  process.env.CLAIM_CONTACT_HASH_SECRET = 'disposable-contact-hash-secret';
  process.env.CLAIM_CODE_HMAC_SECRET = 'disposable-code-hmac-secret';
  process.env.RESEND_API_KEY = 'disposable-resend-key';
  process.env.RESEND_FROM_EMAIL = 'Fox Cities Recovery <verify@example.test>';
  process.env.TELNYX_API_KEY = 'disposable-telnyx-key';
  process.env.TELNYX_VERIFY_PROFILE_ID = 'disposable-profile-id';
  const database = 'fcr_task5_claim_providers_20260908';
  const admin = new Pool({ connectionString: 'postgresql://127.0.0.1:55439/postgres', max: 1 });
  let created = false;
  try {
    const location = String((await admin.query('SHOW data_directory')).rows[0].data_directory);
    assert.ok(location.startsWith('/Volumes/Backup drive/Chatgpt/'), 'Test PostgreSQL must use external-drive storage');
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0, 'Refusing to reuse existing database');
    await admin.query(`CREATE DATABASE ${database}`);
    created = true;
    process.env.DATABASE_URL = `postgresql://127.0.0.1:55439/${database}`;
    process.env.CLAIM_CONTACT_HASH_SECRET = 'fixture-contact-secret';
    process.env.CLAIM_CODE_HMAC_SECRET = 'fixture-code-secret';
    process.env.RESEND_API_KEY = 'fixture-resend-key';
    process.env.RESEND_FROM_EMAIL = 'Fox Cities Recovery <verify@example.test>';
    process.env.TELNYX_API_KEY = 'fixture-telnyx-key';
    process.env.TELNYX_VERIFY_PROFILE_ID = 'fixture-profile-id';
    execFileSync(process.execPath, ['scripts/migrate.mjs'], { env: process.env, stdio: 'pipe' });
    await orchestrationContracts();
  } finally {
    if (created) {
      await getPool().end();
      await admin.query(`DROP DATABASE ${database}`);
      assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0);
      console.log('PASS exact disposable database removed');
    }
    await admin.end();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
