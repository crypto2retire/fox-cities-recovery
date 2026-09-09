import { NextRequest, NextResponse } from 'next/server';
import { getAccountById, verifyAccountToken } from '@/lib/accounts';
import { createBusinessClaim, getCurrentClaimForAccount, markClaimResearchFailed, saveResearchDecision } from '@/lib/business-claims';
import { researchBusinessClaim } from '@/lib/business-claim-research';
import { sendClaimChallenge, confirmClaimChallenge } from '@/lib/verification-delivery';
import { getContractorById } from '@/lib/data-store';
import { query } from '@/lib/db';
import { rateLimit } from '@/lib/rate-limit';

type Operation = 'create' | 'current' | 'research' | 'challenge' | 'confirm';
class ClaimHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: {
    'Cache-Control': 'no-store', ...(status === 429 ? { 'Retry-After': '60' } : {}),
  } });
}

async function businessActor(request: NextRequest) {
  const token = request.cookies.get('account_session')?.value;
  const session = token ? verifyAccountToken(token) : null;
  if (!session) throw new ClaimHttpError(401, 'Sign in to continue.');
  const account = await getAccountById(session.accountId);
  if (!account) throw new ClaimHttpError(401, 'Sign in to continue.');
  if (account.role !== 'business') throw new ClaimHttpError(403, 'A business account is required.');
  return account;
}

async function bodyFor(request: NextRequest, operation: Operation): Promise<Record<string, string>> {
  let body: unknown;
  try { body = await request.json(); } catch { throw new ClaimHttpError(400, 'Invalid request.'); }
  const fields = operation === 'create' ? ['contractorId'] : operation === 'challenge' ? ['evidenceId']
    : operation === 'confirm' ? ['challengeId', 'code'] : [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ClaimHttpError(400, 'Invalid request.');
  const record = body as Record<string, unknown>;
  if (Object.keys(record).length !== fields.length || Object.keys(record).some((key) => !fields.includes(key)) ||
      fields.some((key) => typeof record[key] !== 'string' || !(record[key] as string).trim() || (record[key] as string).length > 200)) {
    throw new ClaimHttpError(400, 'Invalid request.');
  }
  if (operation === 'confirm' && !/^\d{4,10}$/.test(record.code as string)) throw new ClaimHttpError(400, 'Enter a valid verification code.');
  return record as Record<string, string>;
}

function limit(request: NextRequest, operation: Operation, accountId: string, claimId: string) {
  // The deployment's forwarding proxy supplies this header. Account-only and
  // IP-only buckets also prevent rotation of one component bypassing the limit.
  const ip = (request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown').slice(0, 200);
  const max = operation === 'research' ? 3 : operation === 'create' ? 5 : operation === 'confirm' ? 10 : 5;
  const windowMs = 10 * 60 * 1000;
  if (!rateLimit(`business-claims:${operation}:${accountId}:${ip}:${claimId}`, max, windowMs) ||
      !rateLimit(`business-claims:${operation}:account:${accountId}`, max, windowMs) ||
      !rateLimit(`business-claims:${operation}:ip:${ip}`, max * 10, windowMs)) {
    throw new ClaimHttpError(429, 'Too many requests. Please wait before trying again.');
  }
}

function errorResponse(error: unknown) {
  if (error instanceof ClaimHttpError) return json({ error: error.message }, error.status);
  const message = error instanceof Error ? error.message : '';
  if (['Listing not found', 'Claim not found', 'Eligible claim evidence is required'].includes(message)) {
    return json({ error: 'Not found.' }, 404);
  }
  if (message === 'Please wait before requesting another verification code') {
    return json({ error: 'Please wait before requesting another verification code.' }, 429);
  }
  if (['Account already has a verified listing', 'Account already has an active claim',
    'Claim state cannot accept a challenge', 'Claim state cannot accept research',
    'Challenge not found or unavailable'].includes(message)) {
    return json({ error: 'This action is unavailable in the current verification state.' }, 409);
  }
  // Never serialize database/provider messages, nested causes, or research data.
  return json({ error: 'Verification is temporarily unavailable. Please try again later.' }, 503);
}

export async function handleClaimRequest(request: NextRequest, operation: Operation) {
  try {
    const account = await businessActor(request);
    const body = operation === 'current' ? {} : await bodyFor(request, operation);
    const claim = await getCurrentClaimForAccount(account.id);
    if (operation === 'current') return json({ claim });
    if (operation === 'create') {
      limit(request, operation, account.id, claim?.id ?? 'new');
      return json({ claim: await createBusinessClaim(account.id, body.contractorId) }, 201);
    }
    if (!claim) throw new ClaimHttpError(404, 'Not found.');
    // Scope identifiers before state checks so foreign and unknown IDs have the
    // same response even when the attacker's own claim is in a different state.
    if (operation === 'challenge' && !claim.evidence.some((evidence) => evidence.id === body.evidenceId)) {
      throw new ClaimHttpError(404, 'Not found.');
    }
    if (operation === 'confirm') {
      const found = await query<{ status: string }>(`SELECT ch.status FROM business_claim_challenges ch
        JOIN business_ownership_claims c ON c.id=ch.claim_id
        WHERE ch.id=$1 AND c.id=$2 AND c.account_id=$3`, [body.challengeId, claim.id, account.id]);
      if (!found.length) throw new ClaimHttpError(404, 'Not found.');
      if (found[0].status !== 'sent') throw new ClaimHttpError(409, 'This verification code is no longer available.');
    }
    if (operation === 'research') {
      if (claim.status !== 'pending_research') throw new ClaimHttpError(409, 'Research is unavailable in the current verification state.');
    } else if (claim.status !== 'challenge_pending') {
      throw new ClaimHttpError(409, 'This action is unavailable in the current verification state.');
    }
    limit(request, operation, account.id, claim.id);
    if (operation === 'research') {
      const contractor = await getContractorById(claim.contractorId);
      if (!contractor) throw new ClaimHttpError(404, 'Not found.');
      // Atomic reservation prevents overlapping requests from running research
      // twice. Persistence rechecks state after the provider returns.
      const reserved = await query(`UPDATE business_ownership_claims SET status='researching',
        research_started_at=now(),updated_at=now() WHERE id=$1 AND account_id=$2
        AND status='pending_research' RETURNING id`, [claim.id, account.id]);
      if (!reserved.length) throw new ClaimHttpError(409, 'Research is already underway or the claim changed.');
      try {
        await saveResearchDecision(claim.id, await researchBusinessClaim(contractor));
      } catch (cause) {
        try {
          await markClaimResearchFailed(claim.id, account.id);
        } catch (recoveryError) {
          // Keep both failures available internally without claiming that the
          // recovery was persisted, or exposing either diagnostic to claimants.
          throw new AggregateError([cause, recoveryError], 'Claim research recovery unavailable');
        }
        throw cause;
      }
      return json({ claim: await getCurrentClaimForAccount(account.id) });
    }
    if (operation === 'challenge') {
      const challenge = await sendClaimChallenge(account.id, claim.id, body.evidenceId);
      return json({ claim: await getCurrentClaimForAccount(account.id), challenge });
    }
    const result = await confirmClaimChallenge(account.id, claim.id, body.challengeId, body.code);
    const status = result.status === 'verified' || result.status === 'needs_review' ? 200
      : result.status === 'rejected' ? 400 : result.status === 'attempts_exceeded' ? 429
        : result.status === 'failed' ? 503 : 409;
    return json({ claim: await getCurrentClaimForAccount(account.id), status: result.status }, status);
  } catch (error) { return errorResponse(error); }
}
