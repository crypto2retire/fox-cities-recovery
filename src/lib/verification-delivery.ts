import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  activateVerifiedClaim, configurePendingEmailClaimChallenge, createPendingClaimChallenge, finishClaimConfirmation,
  markClaimChallengeDelivery, reserveClaimConfirmation,
} from './business-claims';
import { sendEmailVerification } from './resend-verification';
import { checkSmsVerification, startSmsVerification } from './telnyx-verification';

export const CLAIM_CODE_TTL_MS = 10 * 60 * 1000;
export const CLAIM_MAX_CODE_ATTEMPTS = 5;
export const CLAIM_RESEND_COOLDOWN_MS = 60 * 1000;

export interface DeliveryContext {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  randomCode?: () => string;
}

function hmac(challengeId: string, code: string, expiresAt: Date) {
  const secret = process.env.CLAIM_CODE_HMAC_SECRET;
  if (!secret) throw new Error('Verification delivery is not configured');
  return createHmac('sha256', secret).update(`${challengeId}:${code}:${expiresAt.getTime()}`).digest('hex');
}

function matchesHmac(expected: string | null, actual: string) {
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(actual)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

function configuration(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('Verification delivery is not configured');
  return value;
}

class ChallengeSupersededError extends Error {
  constructor() { super('Challenge transition was superseded'); }
}

class VerificationUnavailableError extends Error {}

function unavailable(message: string, cause: unknown) {
  return new VerificationUnavailableError(message, { cause });
}

function expectedPolicyError(error: unknown) {
  return error instanceof Error && [
    'Claim not found', 'Claim state cannot accept a challenge', 'Eligible claim evidence is required',
    'Please wait before requesting another verification code', 'Challenge not found or unavailable',
  ].some((message) => error.message.includes(message));
}

export async function sendClaimChallenge(
  accountId: string, claimId: string, evidenceId: string, context: DeliveryContext = {},
) {
  const now = context.now?.() ?? new Date();
  const expiresAt = new Date(now.getTime() + CLAIM_CODE_TTL_MS);
  const challengeId = randomUUID();

  let pending: Awaited<ReturnType<typeof createPendingClaimChallenge>>;
  try {
    pending = await createPendingClaimChallenge({
      id: challengeId, accountId, claimId, evidenceId, now, expiresAt, cooldownMs: CLAIM_RESEND_COOLDOWN_MS,
    });
  } catch (cause) {
    if (expectedPolicyError(cause)) throw cause;
    throw unavailable('Verification delivery unavailable', cause);
  }
  try {
    let delivered: { providerReference: string };
    if (pending.channel === 'email') {
      const code = context.randomCode?.() ?? String(randomInt(100000, 1000000));
      if (!/^\d{6}$/.test(code)) throw new Error('Verification delivery is not configured');
      const configured = await configurePendingEmailClaimChallenge({ accountId, claimId, challengeId,
        codeHash: hmac(challengeId, code, expiresAt) });
      if (configured.status === 'superseded') throw new ChallengeSupersededError();
      delivered = await sendEmailVerification({
        to: pending.destination, code, apiKey: configuration('RESEND_API_KEY'),
        from: configuration('RESEND_FROM_EMAIL'),
      }, context.fetchImpl);
    } else {
      delivered = await startSmsVerification({
        phoneNumber: pending.destination, apiKey: configuration('TELNYX_API_KEY'),
        verifyProfileId: configuration('TELNYX_VERIFY_PROFILE_ID'),
      }, context.fetchImpl);
    }
    const marked = await markClaimChallengeDelivery({ accountId, claimId, challengeId, now,
      outcome: 'sent', providerReference: delivered.providerReference });
    if (marked.status === 'superseded') throw new ChallengeSupersededError();
    return { id: challengeId, status: 'sent' as const, channel: pending.channel,
      destinationMasked: pending.destinationMasked, expiresAt: expiresAt.toISOString() };
  } catch (cause) {
    if (cause instanceof ChallengeSupersededError) throw unavailable('Verification delivery unavailable', cause);
    try {
      const failed = await markClaimChallengeDelivery({ accountId, claimId, challengeId, now, outcome: 'failed' });
      if (failed.status === 'superseded') {
        throw unavailable('Verification delivery unavailable', new AggregateError([cause, new ChallengeSupersededError()]));
      }
    } catch (persistenceError) {
      if (persistenceError instanceof VerificationUnavailableError) throw persistenceError;
      throw unavailable('Verification delivery unavailable', new AggregateError([cause, persistenceError], 'Challenge failure persistence failed'));
    }
    throw unavailable('Verification delivery unavailable', cause);
  }
}

export async function confirmClaimChallenge(
  accountId: string, claimId: string, challengeId: string, code: string, context: DeliveryContext = {},
) {
  const now = context.now?.() ?? new Date();
  let reserved: Awaited<ReturnType<typeof reserveClaimConfirmation>>;
  try {
    reserved = await reserveClaimConfirmation({ accountId, claimId, challengeId, now, maxAttempts: CLAIM_MAX_CODE_ATTEMPTS });
  } catch (cause) {
    if (expectedPolicyError(cause)) throw cause;
    throw unavailable('Verification confirmation unavailable', cause);
  }
  if ('status' in reserved) return reserved;
  let result: 'verified' | 'rejected' | 'expired' | 'attempts_exceeded' | 'failed';
  if (reserved.channel === 'email') {
    try {
      const actual = hmac(challengeId, /^\d{6}$/.test(code) ? code : 'invalid', reserved.expiresAt);
      result = matchesHmac(reserved.codeHash, actual) ? 'verified' : 'rejected';
    } catch {
      result = 'failed';
    }
  } else {
    try {
      const checked = await checkSmsVerification({
        phoneNumber: reserved.destination, code, apiKey: configuration('TELNYX_API_KEY'),
        verifyProfileId: configuration('TELNYX_VERIFY_PROFILE_ID'),
      }, context.fetchImpl);
      result = checked.status === 'accepted' ? 'verified' : checked.status;
    } catch {
      result = 'failed';
    }
  }
  const completedAt = context.now?.() ?? new Date();
  let completed: Awaited<ReturnType<typeof finishClaimConfirmation>>;
  try {
    completed = await finishClaimConfirmation({ accountId, claimId, challengeId, now: completedAt,
      attemptCount: reserved.attemptCount, result, maxAttempts: CLAIM_MAX_CODE_ATTEMPTS });
  } catch (cause) {
    throw unavailable('Verification confirmation unavailable', cause);
  }
  if (completed.status !== 'verified') return completed;
  try {
    return await activateVerifiedClaim(claimId, accountId, challengeId, completedAt);
  } catch (cause) {
    throw unavailable('Verification confirmation unavailable', cause);
  }
}
