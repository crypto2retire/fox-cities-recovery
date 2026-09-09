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
  await expectReject(() => sendEmailVerification({
    to: privateValues[0], code: '123456', apiKey: 'resend-test-key', from: 'verify@example.test',
  }, async () => response({ message: `${privateValues[2]} ${privateValues[0]}` }, 422)), 'delivery unavailable', privateValues);
  await expectReject(() => startSmsVerification({
    phoneNumber: privateValues[1], apiKey: 'telnyx-test-key', verifyProfileId: 'profile-test-id',
  }, async () => response({ errors: [{ detail: `${privateValues[2]} ${privateValues[1]}` }] }, 400)), 'delivery unavailable', privateValues);
  console.log('PASS provider endpoints, headers, accepted-only semantics, and redacted failures');
}

async function orchestrationContracts() {
  const { createBusinessClaim, saveResearchDecision } = await import('../src/lib/business-claims');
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
    ('provider-destination-owner','business','destination-owner@example.test','fixture')`);
  await query(`INSERT INTO contractors (id,name,category) VALUES
    ('provider-listing','Provider listing','roofing'),
    ('provider-sms-listing','Provider SMS listing','roofing'),
    ('provider-expired-listing','Provider expired listing','roofing'),
    ('provider-config-listing','Provider config listing','roofing'),
    ('provider-failure-listing','Provider failure listing','roofing'),
    ('provider-destination-listing','Provider destination listing','roofing')`);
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

  const configClaim = await createBusinessClaim('provider-config-owner', 'provider-config-listing');
  await saveResearchDecision(configClaim.id, research);
  const configEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [configClaim.id, 'email']))[0];
  const resendKey = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  try {
    await expectReject(() => sendClaimChallenge('provider-config-owner', configClaim.id, configEvidence.id, context), 'delivery unavailable');
  } finally { process.env.RESEND_API_KEY = resendKey; }
  assert.equal((await query<{status:string}>('SELECT status FROM business_claim_challenges WHERE claim_id=$1', [configClaim.id]))[0].status, 'failed');
  assert.equal((await query<{status:string}>('SELECT status FROM business_ownership_claims WHERE id=$1', [configClaim.id]))[0].status, 'needs_review');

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

  const smsClaim = await createBusinessClaim('provider-sms-owner', 'provider-sms-listing');
  await saveResearchDecision(smsClaim.id, research);
  const smsEvidence = (await query<{id:string}>('SELECT id FROM business_claim_evidence WHERE claim_id=$1 AND contact_type=$2', [smsClaim.id, 'phone']))[0];
  const smsSent = await sendClaimChallenge('provider-sms-owner', smsClaim.id, smsEvidence.id, context);
  assert.equal(smsSent.channel, 'sms');
  assert.equal((await query<{code_hash:string|null}>('SELECT code_hash FROM business_claim_challenges WHERE id=$1', [smsSent.id]))[0].code_hash, null);
  assert.equal((await confirmClaimChallenge('provider-sms-owner', smsClaim.id, smsSent.id, '654321', context)).status, 'verified');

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
