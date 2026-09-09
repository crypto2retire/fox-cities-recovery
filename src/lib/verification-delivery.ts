import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  activateVerifiedClaim, createPendingClaimChallenge, finishClaimConfirmation,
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

export async function sendClaimChallenge(
  accountId: string, claimId: string, evidenceId: string, context: DeliveryContext = {},
) {
  const now = context.now?.() ?? new Date();
  const expiresAt = new Date(now.getTime() + CLAIM_CODE_TTL_MS);
  const challengeId = randomUUID();
  const code = context.randomCode?.() ?? String(randomInt(100000, 1000000));
  if (!/^\d{6}$/.test(code)) throw new Error('Verification delivery is not configured');

  const pending = await createPendingClaimChallenge({
    id: challengeId, accountId, claimId, evidenceId, emailCodeHash: hmac(challengeId, code, expiresAt),
    now, expiresAt, cooldownMs: CLAIM_RESEND_COOLDOWN_MS,
  });
  try {
    const delivered = pending.channel === 'email'
      ? await sendEmailVerification({
        to: pending.destination, code, apiKey: configuration('RESEND_API_KEY'),
        from: configuration('RESEND_FROM_EMAIL'),
      }, context.fetchImpl)
      : await startSmsVerification({
        phoneNumber: pending.destination, apiKey: configuration('TELNYX_API_KEY'),
        verifyProfileId: configuration('TELNYX_VERIFY_PROFILE_ID'),
      }, context.fetchImpl);
    await markClaimChallengeDelivery({ accountId, claimId, challengeId, now,
      outcome: 'sent', providerReference: delivered.providerReference });
    return { id: challengeId, status: 'sent' as const, channel: pending.channel,
      destinationMasked: pending.destinationMasked, expiresAt: expiresAt.toISOString() };
  } catch {
    await markClaimChallengeDelivery({ accountId, claimId, challengeId, now, outcome: 'failed' }).catch(() => undefined);
    throw new Error('Verification delivery unavailable');
  }
}

export async function confirmClaimChallenge(
  accountId: string, claimId: string, challengeId: string, code: string, context: DeliveryContext = {},
) {
  const now = context.now?.() ?? new Date();
  const reserved = await reserveClaimConfirmation({ accountId, claimId, challengeId, now, maxAttempts: CLAIM_MAX_CODE_ATTEMPTS });
  if ('status' in reserved) return reserved;
  let result: 'verified' | 'rejected' | 'expired' | 'attempts_exceeded' | 'failed';
  if (reserved.channel === 'email') {
    const actual = hmac(challengeId, /^\d{6}$/.test(code) ? code : 'invalid', reserved.expiresAt);
    result = matchesHmac(reserved.codeHash, actual) ? 'verified' : 'rejected';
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
  const completed = await finishClaimConfirmation({ accountId, claimId, challengeId, now: completedAt,
    attemptCount: reserved.attemptCount, result, maxAttempts: CLAIM_MAX_CODE_ATTEMPTS });
  if (completed.status !== 'verified') return completed;
  return activateVerifiedClaim(claimId, accountId, challengeId, completedAt);
}
