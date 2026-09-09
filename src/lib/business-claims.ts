import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool, query } from './db';
import {
  decideClaimResearch, hashClaimContact, maskClaimContact, normalizeClaimContact,
  type ClaimResearchDecision,
} from './business-claim-policy';
import type { BusinessClaim, BusinessClaimEvidence, BusinessClaimChallenge, ClaimantSafeClaim } from './types';

// Server-side data access only. Routes must derive accountId from the signed
// account session and authorize admin-only operations before calling this module.
export interface SafeClaimAuditInput {
  actorType: 'account' | 'automatic' | 'admin' | 'system';
  actorId?: string | null;
  eventType: string;
  safeDetails?: Record<string, string | number | boolean | null>;
}

interface ClaimRow {
  id: string; account_id: string; contractor_id: string; status: BusinessClaim['status'];
  ai_confidence: BusinessClaim['aiConfidence']; ai_summary: string | null; ai_model: string | null;
  ai_questions: string[]; ai_conflicts: string[]; grounding_citations: ClaimResearchDecision['citations'];
  selected_evidence_id: string | null; decision_actor: BusinessClaim['decisionActor'];
  decision_note: string | null; reviewed_by: string | null;
  research_started_at: Date | null; research_completed_at: Date | null;
  verified_at: Date | null; rejected_at: Date | null; created_at: Date; updated_at: Date;
}
interface AccountRow { id: string; role: string; listing_id: string | null; verification_status: string }
interface EvidenceRow {
  id: string; claim_id: string; source_type: BusinessClaimEvidence['sourceType'];
  source_url: string; source_title: string; contact_type: BusinessClaimEvidence['contactType'];
  contact_masked: string | null; is_eligible: boolean; eligibility_reason: string; observed_at: Date;
}
interface ChallengeRow {
  id: string; claim_id: string; evidence_id: string; channel: BusinessClaimChallenge['channel'];
  provider: BusinessClaimChallenge['provider']; provider_reference: string | null;
  code_hash: string | null; status: BusinessClaimChallenge['status']; attempt_count: number; expires_at: Date;
  sent_at: Date | null; verified_at: Date | null; created_at: Date;
}
export interface ClaimActivationResult { status: 'verified' | 'needs_review' | 'superseded'; claimId: string }
export interface PendingClaimChallenge {
  id: string;
  claimId: string;
  evidenceId: string;
  channel: 'email' | 'sms';
  provider: 'resend' | 'telnyx';
  destination: string;
  destinationMasked: string;
  codeHash: string | null;
  expiresAt: Date;
}
export interface ReservedClaimConfirmation extends PendingClaimChallenge {
  providerReference: string | null;
  attemptCount: number;
}

const timestamp = (date: Date | null) => date?.toISOString() ?? null;
function projectClaim(row: ClaimRow): BusinessClaim {
  return {
    id: row.id, accountId: row.account_id, contractorId: row.contractor_id, status: row.status,
    aiConfidence: row.ai_confidence, aiSummary: row.ai_summary, aiModel: row.ai_model, aiQuestions: row.ai_questions,
    selectedEvidenceId: row.selected_evidence_id, decisionActor: row.decision_actor,
    decisionNote: row.decision_note, reviewedBy: row.reviewed_by,
    researchStartedAt: timestamp(row.research_started_at), researchCompletedAt: timestamp(row.research_completed_at),
    verifiedAt: timestamp(row.verified_at), rejectedAt: timestamp(row.rejected_at),
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}
function projectEvidence(row: EvidenceRow): BusinessClaimEvidence {
  return {
    id: row.id, claimId: row.claim_id, sourceType: row.source_type, sourceUrl: row.source_url,
    sourceTitle: row.source_title, contactType: row.contact_type, contactMasked: row.contact_masked,
    isEligible: row.is_eligible, eligibilityReason: row.eligibility_reason, observedAt: row.observed_at.toISOString(),
  };
}
function projectChallenge(row: ChallengeRow): BusinessClaimChallenge {
  return {
    id: row.id, claimId: row.claim_id, evidenceId: row.evidence_id, channel: row.channel,
    provider: row.provider, providerReference: row.provider_reference, status: row.status,
    attemptCount: row.attempt_count, expiresAt: row.expires_at.toISOString(),
    sentAt: timestamp(row.sent_at), verifiedAt: timestamp(row.verified_at), createdAt: row.created_at.toISOString(),
  };
}
async function transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
function isUnique(error: unknown, constraint: string) {
  const pgError = error as { code?: string; constraint?: string };
  return pgError?.code === '23505' && pgError.constraint === constraint;
}
const terminal = (status: string) => status === 'verified' || status === 'rejected';
function noteValue(note: string) {
  if (typeof note !== 'string' || !note.trim() || note.trim().length > 2000) {
    throw new Error('A decision note of 1–2000 characters is required');
  }
  return note.trim();
}

// Audit values use a small vocabulary: free-form text belongs in private claim
// metadata, never in the immutable safe audit payload.
function validateAudit(event: SafeClaimAuditInput) {
  if (!['account', 'automatic', 'admin', 'system'].includes(event.actorType) ||
    !/^[a-z][a-z0-9_]{0,79}$/.test(event.eventType) ||
    (event.actorId != null && !/^[a-zA-Z0-9_-]{1,128}$/.test(event.actorId))) {
    throw new Error('Invalid safe audit event');
  }
  for (const [key, value] of Object.entries(event.safeDetails ?? {})) {
    const valid =
      (['count', 'evidenceCount', 'eligibleCount', 'attemptCount'].includes(key) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
      (key === 'noteProvided' && typeof value === 'boolean') ||
      (['challengeId', 'evidenceId'].includes(key) && typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) ||
      (key === 'status' && ['pending_research', 'researching', 'challenge_pending', 'needs_review', 'pending', 'sent', 'verified', 'rejected', 'expired', 'failed', 'attempts_exceeded'].includes(String(value))) ||
      (key === 'action' && ['approve', 'reject', 'redact'].includes(String(value))) ||
      (key === 'channel' && ['email', 'sms'].includes(String(value))) ||
      (key === 'reason' && ['listing_owned', 'competing_claim', 'ownership_race', 'account_changed'].includes(String(value)));
    if (!valid) throw new Error('Invalid safe audit details');
  }
}
async function audit(client: PoolClient, claimId: string, event: SafeClaimAuditInput) {
  validateAudit(event);
  await client.query(`INSERT INTO business_claim_audit_events (id,claim_id,actor_type,actor_id,event_type,safe_details)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
  [randomUUID(), claimId, event.actorType, event.actorId ?? null, event.eventType, JSON.stringify(event.safeDetails ?? {})]);
}
export async function appendClaimAudit(claimId: string, event: SafeClaimAuditInput) {
  await transaction(async (client) => { await audit(client, claimId, event); });
}

export async function createPendingClaimChallenge(input: {
  id: string; accountId: string; claimId: string; evidenceId: string;
  now: Date; expiresAt: Date; cooldownMs: number;
}): Promise<PendingClaimChallenge> {
  return transaction(async (client) => {
    const claim = (await client.query<ClaimRow>(
      'SELECT * FROM business_ownership_claims WHERE id=$1 AND account_id=$2 FOR UPDATE',
      [input.claimId, input.accountId],
    )).rows[0];
    if (!claim) throw new Error('Claim not found');
    if (claim.status !== 'challenge_pending') throw new Error('Claim state cannot accept a challenge');
    const evidence = (await client.query<EvidenceRow & { contact_value: string | null; contact_hash: string | null }>(
      'SELECT * FROM business_claim_evidence WHERE id=$1 AND claim_id=$2 FOR UPDATE',
      [input.evidenceId, input.claimId],
    )).rows[0];
    if (!evidence?.is_eligible || !evidence.contact_type || !evidence.contact_value || !evidence.contact_hash || !evidence.contact_masked) {
      throw new Error('Eligible claim evidence is required');
    }
    // Serialize the cooldown check and insert across claims that resolve to the
    // same normalized contact hash.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [evidence.contact_hash]);
    const last = (await client.query<{ created_at: Date }>(`SELECT challenge.created_at
      FROM business_claim_challenges challenge
      JOIN business_claim_evidence challenge_evidence ON challenge_evidence.id=challenge.evidence_id
      WHERE challenge.claim_id=$1 OR challenge_evidence.contact_hash=$2
      ORDER BY challenge.created_at DESC,challenge.id DESC LIMIT 1`,
      [input.claimId, evidence.contact_hash],
    )).rows[0];
    if (last && input.now.getTime() - last.created_at.getTime() < input.cooldownMs) {
      throw new Error('Please wait before requesting another verification code');
    }
    const channel = evidence.contact_type === 'email' ? 'email' : 'sms';
    const provider = channel === 'email' ? 'resend' : 'telnyx';
    if (input.expiresAt.getTime() <= input.now.getTime()) {
      throw new Error('Invalid challenge configuration');
    }
    await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE claim_id=$1 AND status IN ('pending','sent')", [input.claimId]);
    await client.query('UPDATE business_ownership_claims SET selected_evidence_id=$2,updated_at=$3 WHERE id=$1',
      [input.claimId, input.evidenceId, input.now]);
    await client.query(`INSERT INTO business_claim_challenges
      (id,claim_id,evidence_id,channel,provider,code_hash,status,expires_at,created_at)
      VALUES ($1,$2,$3,$4,$5,NULL,'pending',$6,$7)`,
    [input.id, input.claimId, input.evidenceId, channel, provider, input.expiresAt, input.now]);
    return { id: input.id, claimId: input.claimId, evidenceId: input.evidenceId, channel, provider,
      destination: evidence.contact_value, destinationMasked: evidence.contact_masked,
      codeHash: null, expiresAt: input.expiresAt };
  });
}

export async function configurePendingEmailClaimChallenge(input: {
  accountId: string; claimId: string; challengeId: string; codeHash: string;
}): Promise<{ status: 'updated' | 'superseded' }> {
  if (!/^[a-f0-9]{64}$/.test(input.codeHash)) throw new Error('Invalid challenge configuration');
  return transaction(async (client) => {
    const row = (await client.query<{ claim_status: BusinessClaim['status']; challenge_status: BusinessClaimChallenge['status']; channel: string }>(`SELECT
      claim.status AS claim_status,challenge.status AS challenge_status,challenge.channel
      FROM business_claim_challenges challenge JOIN business_ownership_claims claim ON claim.id=challenge.claim_id
      WHERE challenge.id=$1 AND challenge.claim_id=$2 AND claim.account_id=$3 FOR UPDATE OF claim,challenge`,
    [input.challengeId, input.claimId, input.accountId])).rows[0];
    if (!row) throw new Error('Challenge not found');
    if (row.claim_status !== 'challenge_pending' || row.challenge_status !== 'pending') return { status: 'superseded' };
    if (row.channel !== 'email') throw new Error('Email challenge required');
    await client.query('UPDATE business_claim_challenges SET code_hash=$2 WHERE id=$1', [input.challengeId, input.codeHash]);
    return { status: 'updated' };
  });
}

export async function markClaimChallengeDelivery(input: {
  accountId: string; claimId: string; challengeId: string; now: Date;
  outcome: 'sent' | 'failed'; providerReference?: string;
}) {
  return transaction(async (client): Promise<{ status: 'updated' | 'superseded' }> => {
    const row = (await client.query<{ claim_status: BusinessClaim['status']; challenge_status: BusinessClaimChallenge['status']; evidence_id: string; channel: 'email' | 'sms' }>(`SELECT
      claim.status AS claim_status,challenge.status AS challenge_status,challenge.evidence_id,challenge.channel
      FROM business_claim_challenges challenge JOIN business_ownership_claims claim ON claim.id=challenge.claim_id
      WHERE challenge.id=$1 AND challenge.claim_id=$2 AND claim.account_id=$3 FOR UPDATE OF claim,challenge`,
    [input.challengeId, input.claimId, input.accountId])).rows[0];
    if (!row) throw new Error('Challenge not found');
    if (row.claim_status !== 'challenge_pending' || row.challenge_status !== 'pending') {
      if (row.challenge_status === 'pending') {
        await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE id=$1", [input.challengeId]);
        await audit(client, input.claimId, { actorType: 'system', eventType: 'challenge_superseded',
          safeDetails: { challengeId: input.challengeId, status: 'expired' } });
      }
      return { status: 'superseded' };
    }
    if (input.outcome === 'sent' && (!input.providerReference || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.providerReference))) {
      throw new Error('Invalid provider reference');
    }
    await client.query(`UPDATE business_claim_challenges SET status=$2,provider_reference=$3,
      sent_at=CASE WHEN $2='sent' THEN $4::timestamptz ELSE NULL END,
      code_hash=CASE WHEN $2='failed' THEN NULL ELSE code_hash END WHERE id=$1`,
    [input.challengeId, input.outcome, input.outcome === 'sent' ? input.providerReference : null, input.now]);
    if (input.outcome === 'failed') {
      await client.query("UPDATE business_ownership_claims SET status='needs_review',updated_at=$2 WHERE id=$1", [input.claimId, input.now]);
    }
    await audit(client, input.claimId, { actorType: 'account', actorId: input.accountId,
      eventType: input.outcome === 'sent' ? 'challenge_sent' : 'challenge_delivery_failed',
      safeDetails: { challengeId: input.challengeId, evidenceId: row.evidence_id,
        channel: row.channel, status: input.outcome } });
    return { status: 'updated' };
  });
}

export async function reserveClaimConfirmation(input: {
  accountId: string; claimId: string; challengeId: string; now: Date; maxAttempts: number;
}): Promise<ReservedClaimConfirmation | { status: 'expired' | 'attempts_exceeded' }> {
  return transaction(async (client) => {
    const row = (await client.query<ChallengeRow & { account_id: string; claim_status: BusinessClaim['status']; contact_value: string; contact_masked: string }>(`SELECT
      challenge.*,claim.account_id,claim.status AS claim_status,evidence.contact_value,evidence.contact_masked
      FROM business_claim_challenges challenge
      JOIN business_ownership_claims claim ON claim.id=challenge.claim_id
      JOIN business_claim_evidence evidence ON evidence.id=challenge.evidence_id AND evidence.claim_id=challenge.claim_id
      WHERE challenge.id=$1 AND challenge.claim_id=$2 AND claim.account_id=$3 FOR UPDATE OF challenge,claim,evidence`,
    [input.challengeId, input.claimId, input.accountId])).rows[0];
    if (!row || row.status !== 'sent' || row.claim_status !== 'challenge_pending') throw new Error('Challenge not found or unavailable');
    if (row.expires_at.getTime() <= input.now.getTime()) {
      await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE id=$1", [row.id]);
      await audit(client, input.claimId, { actorType: 'account', actorId: input.accountId,
        eventType: 'challenge_expired', safeDetails: { challengeId: row.id, status: 'expired', attemptCount: row.attempt_count } });
      return { status: 'expired' };
    }
    if (row.attempt_count >= input.maxAttempts) {
      await client.query("UPDATE business_claim_challenges SET status='attempts_exceeded',code_hash=NULL WHERE id=$1", [row.id]);
      await audit(client, input.claimId, { actorType: 'account', actorId: input.accountId,
        eventType: 'challenge_attempts_exceeded', safeDetails: { challengeId: row.id, status: 'attempts_exceeded', attemptCount: row.attempt_count } });
      return { status: 'attempts_exceeded' };
    }
    const attemptCount = row.attempt_count + 1;
    // The challenge ID is not exposed while initial delivery is pending, so
    // pending can safely serve as the single in-flight confirmation state.
    await client.query("UPDATE business_claim_challenges SET status='pending',attempt_count=$2 WHERE id=$1", [row.id, attemptCount]);
    return { id: row.id, claimId: row.claim_id, evidenceId: row.evidence_id, channel: row.channel,
      provider: row.provider, destination: row.contact_value, destinationMasked: row.contact_masked,
      codeHash: row.code_hash, expiresAt: row.expires_at, providerReference: row.provider_reference, attemptCount };
  });
}

export async function finishClaimConfirmation(input: {
  accountId: string; claimId: string; challengeId: string; now: Date; attemptCount: number;
  result: 'verified' | 'rejected' | 'expired' | 'attempts_exceeded' | 'failed'; maxAttempts: number;
}) {
  return transaction(async (client) => {
    const challenge = (await client.query<ChallengeRow & { claim_status: BusinessClaim['status'] }>(`SELECT challenge.*,claim.status AS claim_status FROM business_claim_challenges challenge
      JOIN business_ownership_claims claim ON claim.id=challenge.claim_id
      WHERE challenge.id=$1 AND challenge.claim_id=$2 AND claim.account_id=$3 FOR UPDATE OF claim,challenge`,
    [input.challengeId, input.claimId, input.accountId])).rows[0];
    if (!challenge) throw new Error('Challenge not found or unavailable');
    if (challenge.claim_status !== 'challenge_pending' || challenge.status !== 'pending') {
      if (challenge.status === 'pending') {
        await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE id=$1", [challenge.id]);
        await audit(client, input.claimId, { actorType: 'system', eventType: 'challenge_superseded',
          safeDetails: { challengeId: challenge.id, status: 'expired' } });
      }
      return { status: 'superseded' as const };
    }
    if (challenge.attempt_count !== input.attemptCount) {
      throw new Error('Challenge not found or unavailable');
    }
    const requestedResult = input.result === 'verified' && challenge.expires_at.getTime() <= input.now.getTime()
      ? 'expired' : input.result;
    const terminalStatus = requestedResult === 'rejected' && input.attemptCount >= input.maxAttempts
      ? 'attempts_exceeded' : requestedResult;
    const status = terminalStatus === 'rejected' ? 'sent' : terminalStatus;
    await client.query(`UPDATE business_claim_challenges SET status=$2,
      verified_at=CASE WHEN $2='verified' THEN $3::timestamptz ELSE verified_at END,
      code_hash=CASE WHEN $2 IN ('verified','expired','attempts_exceeded','failed') THEN NULL ELSE code_hash END
      WHERE id=$1`, [input.challengeId, status, input.now]);
    if (status === 'failed') {
      await client.query("UPDATE business_ownership_claims SET status='needs_review',updated_at=$2 WHERE id=$1", [input.claimId, input.now]);
    }
    const eventType = status === 'verified' ? 'challenge_verified'
      : status === 'expired' ? 'challenge_expired'
        : status === 'attempts_exceeded' ? 'challenge_attempts_exceeded'
          : status === 'failed' ? 'challenge_confirmation_failed' : 'challenge_rejected';
    await audit(client, input.claimId, { actorType: 'account', actorId: input.accountId,
      eventType, safeDetails: { challengeId: input.challengeId, attemptCount: input.attemptCount,
        ...(status === 'sent' ? {} : { status }) } });
    return { status: terminalStatus };
  });
}

export async function createBusinessClaim(accountId: string, contractorId: string): Promise<ClaimantSafeClaim> {
  try {
    await transaction(async (client) => {
      const account = (await client.query<AccountRow>('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
      if (!account || account.role !== 'business') throw new Error('A business account is required');
      if (account.verification_status === 'verified' && account.listing_id) throw new Error('Account already has a verified listing');
      const active = await client.query(`SELECT id FROM business_ownership_claims WHERE account_id=$1
        AND status IN ('pending_research','researching','challenge_pending','needs_review','failed')`, [accountId]);
      if (active.rowCount) throw new Error('Account already has an active claim');
      // Serialize submissions with other submissions and final activation on
      // this listing, so only the first uncontested claim can start research.
      if (!(await client.query('SELECT id FROM contractors WHERE id=$1 FOR UPDATE', [contractorId])).rowCount) throw new Error('Listing not found');
      const owned = (await client.query(`SELECT 1 FROM accounts WHERE listing_id=$1 AND role='business'
        AND verification_status='verified' AND id<>$2`, [contractorId, accountId])).rowCount;
      const competing = (await client.query(`SELECT 1 FROM business_ownership_claims WHERE contractor_id=$1 AND account_id<>$2
        AND status IN ('pending_research','researching','challenge_pending','needs_review','failed')`, [contractorId, accountId])).rowCount;
      const status = owned || competing ? 'needs_review' : 'pending_research';
      const id = randomUUID();
      await client.query('INSERT INTO business_ownership_claims (id,account_id,contractor_id,status) VALUES ($1,$2,$3,$4)', [id, accountId, contractorId, status]);
      await audit(client, id, { actorType: 'account', actorId: accountId, eventType: 'claim_created', safeDetails: { status,
        ...(owned ? { reason: 'listing_owned' } : competing ? { reason: 'competing_claim' } : {}) } });
    });
  } catch (error) {
    if (isUnique(error, 'uq_active_claim_per_account')) throw new Error('Account already has an active claim');
    throw error;
  }
  return (await getCurrentClaimForAccount(accountId))!;
}

export async function getCurrentClaimForAccount(accountId: string): Promise<ClaimantSafeClaim | null> {
  // Both queries scope by account. No private claim/research/challenge columns
  // are selected, and all text shown to a claimant uses a controlled message.
  const claim = (await query<{ id: string; contractor_id: string; contractor_name: string; status: BusinessClaim['status']; created_at: Date; updated_at: Date }>(
    `SELECT c.id,c.contractor_id,t.name AS contractor_name,c.status,c.created_at,c.updated_at
     FROM business_ownership_claims c JOIN contractors t ON t.id=c.contractor_id
     WHERE c.account_id=$1 ORDER BY (c.status NOT IN ('verified','rejected')) DESC,c.created_at DESC,c.id DESC LIMIT 1`, [accountId]))[0];
  if (!claim) return null;
  const evidence = await query<EvidenceRow>(`SELECT e.id,e.claim_id,e.source_type,e.source_url,e.source_title,
    e.contact_type,e.contact_masked,e.is_eligible,e.eligibility_reason,e.observed_at
    FROM business_claim_evidence e JOIN business_ownership_claims c ON c.id=e.claim_id
    WHERE c.account_id=$1 AND c.id=$2 AND e.is_eligible=true ORDER BY e.created_at,e.id`, [accountId, claim.id]);
  return {
    id: claim.id, contractorId: claim.contractor_id, contractorName: claim.contractor_name, status: claim.status,
    evidence: evidence.map((row) => ({ ...projectEvidence(row),
      sourceUrl: new URL(row.source_url).origin, sourceTitle: 'Official business source',
      eligibilityReason: 'Official business contact' })),
    safeMessage: claim.status === 'needs_review' ? 'Your claim needs administrator review.' :
      claim.status === 'failed' ? 'Verification could not be completed. Please try again.' : null,
    createdAt: claim.created_at.toISOString(), updatedAt: claim.updated_at.toISOString(),
  };
}

/** Reserve a permitted rescan and its administrator audit in one transaction. */
export async function beginAdminClaimResearch(claimId: string): Promise<boolean> {
  return transaction(async (client) => {
    const changed = await client.query(`UPDATE business_ownership_claims
      SET status='researching',research_started_at=now(),updated_at=now()
      WHERE id=$1 AND status IN ('pending_research','needs_review','failed') RETURNING id`, [claimId]);
    if (!changed.rowCount) return false;
    await audit(client, claimId, { actorType: 'admin', eventType: 'research_started',
      safeDetails: { status: 'researching' } });
    return true;
  });
}

/** Recover only this account's in-flight research; never replace an admin decision. */
export async function markClaimResearchFailed(claimId: string, accountId: string): Promise<{ status: 'needs_review' | 'superseded' }> {
  return transaction(async (client) => {
    // The conditional update acquires the row lock and rechecks the predicates
    // after any competing decision commits. Audit and state commit together.
    const changed = await client.query(`UPDATE business_ownership_claims
      SET status='needs_review',research_completed_at=now(),updated_at=now()
      WHERE id=$1 AND account_id=$2 AND status='researching' RETURNING id`, [claimId, accountId]);
    if (!changed.rowCount) return { status: 'superseded' };
    await audit(client, claimId, { actorType: 'system', eventType: 'research_failed',
      safeDetails: { status: 'needs_review' } });
    return { status: 'needs_review' };
  });
}

export async function saveResearchDecision(claimId: string, decision: ClaimResearchDecision) {
  await transaction(async (client) => {
    const claim = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 FOR UPDATE', [claimId])).rows[0];
    if (!claim) throw new Error('Claim not found');
    if (!['pending_research', 'researching', 'needs_review', 'failed'].includes(claim.status)) throw new Error('Claim state cannot accept research');
    const contacts = decision.contacts.map((contact) => ({
      ...contact,
      isEligible: contact.isEligible && decideClaimResearch({ confidence: decision.confidence,
        conflicts: [...decision.conflicts, ...decision.questions], contacts: [contact] }, decision.citations).status === 'challenge_pending',
    }));
    const status = decision.status === 'challenge_pending' && decision.confidence === 'high' &&
      !decision.questions.length && !decision.conflicts.length && contacts.some((contact) => contact.isEligible)
      ? 'challenge_pending' : 'needs_review';
    // Rescans keep previous source rows for the audit trail, but invalidate all
    // prior destinations and challenges before saving the new snapshot.
    await client.query('UPDATE business_ownership_claims SET selected_evidence_id=NULL WHERE id=$1', [claimId]);
    await client.query('UPDATE business_claim_evidence SET is_eligible=false WHERE claim_id=$1', [claimId]);
    await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE claim_id=$1 AND status IN ('pending','sent','verified')", [claimId]);
    for (const contact of contacts) {
      const normalized = normalizeClaimContact(contact.type, contact.value);
      const hash = hashClaimContact(normalized, process.env.CLAIM_CONTACT_HASH_SECRET ?? '');
      await client.query(`INSERT INTO business_claim_evidence
        (id,claim_id,source_type,source_url,source_title,contact_type,contact_value,contact_hash,contact_masked,is_eligible,eligibility_reason)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [randomUUID(), claimId, contact.sourceType,
        contact.sourceUrl, contact.sourceTitle, contact.type, normalized, hash,
        maskClaimContact(contact.type, normalized), contact.isEligible, contact.eligibilityReason]);
    }
    await client.query(`UPDATE business_ownership_claims SET status=$2,ai_confidence=$3,ai_summary=$4,ai_model=$5,
      ai_questions=$6::jsonb,ai_conflicts=$7::jsonb,grounding_citations=$8::jsonb,
      research_started_at=COALESCE(research_started_at,now()),research_completed_at=now(),updated_at=now() WHERE id=$1`,
    [claimId, status, decision.confidence, decision.summary, decision.model,
      JSON.stringify(decision.questions), JSON.stringify(decision.conflicts), JSON.stringify(decision.citations)]);
    await audit(client, claimId, { actorType: 'automatic', eventType: 'research_completed',
      safeDetails: { status, evidenceCount: contacts.length, eligibleCount: contacts.filter((contact) => contact.isEligible).length } });
  });
}

export async function getAdminClaimQueue(): Promise<BusinessClaim[]> {
  const rows = await query<ClaimRow>(`SELECT * FROM business_ownership_claims
    WHERE status IN ('pending_research','researching','challenge_pending','needs_review','failed') ORDER BY updated_at DESC,id`);
  return rows.map(projectClaim);
}
export async function getAdminClaimDetail(claimId: string) {
  return transaction(async (client) => {
    const row = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 FOR SHARE', [claimId])).rows[0];
    if (!row) return null;
    const evidence = await client.query<EvidenceRow>(`SELECT id,claim_id,source_type,source_url,source_title,contact_type,
      contact_masked,is_eligible,eligibility_reason,observed_at FROM business_claim_evidence WHERE claim_id=$1 ORDER BY created_at,id`, [claimId]);
    const challenges = await client.query<ChallengeRow>(`SELECT id,claim_id,evidence_id,channel,provider,provider_reference,status,
      attempt_count,expires_at,sent_at,verified_at,created_at FROM business_claim_challenges WHERE claim_id=$1 ORDER BY created_at,id`, [claimId]);
    const events = await client.query<{ id: string; actor_type: SafeClaimAuditInput['actorType']; actor_id: string | null;
      event_type: string; safe_details: SafeClaimAuditInput['safeDetails']; created_at: Date }>(
      'SELECT * FROM business_claim_audit_events WHERE claim_id=$1 ORDER BY created_at,id', [claimId]);
    return { claim: projectClaim(row), conflicts: row.ai_conflicts, citations: row.grounding_citations,
      evidence: evidence.rows.map(projectEvidence), challenges: challenges.rows.map(projectChallenge),
      audit: events.rows.map((event) => ({ id: event.id, actorType: event.actor_type, actorId: event.actor_id,
        eventType: event.event_type, safeDetails: event.safe_details, createdAt: event.created_at.toISOString() })) };
  });
}

async function escalate(client: PoolClient, claim: ClaimRow, reason: 'listing_owned' | 'ownership_race' | 'account_changed'): Promise<ClaimActivationResult> {
  if (terminal(claim.status)) throw new Error('Claim state is terminal');
  await client.query("UPDATE business_ownership_claims SET status='needs_review',updated_at=now() WHERE id=$1", [claim.id]);
  await audit(client, claim.id, { actorType: 'system', eventType: 'activation_escalated', safeDetails: { status: 'needs_review', reason } });
  return { status: 'needs_review', claimId: claim.id };
}
async function recoverOwnershipRace(claimId: string, accountId?: string, adminNote?: string): Promise<ClaimActivationResult> {
  return transaction(async (client) => {
    const claim = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 FOR UPDATE', [claimId])).rows[0];
    if (!claim || (accountId && claim.account_id !== accountId)) throw new Error('Claim not found');
    if (adminNote !== undefined && !terminal(claim.status)) {
      await client.query('UPDATE business_ownership_claims SET decision_note=$2 WHERE id=$1', [claimId, adminNote]);
      await audit(client, claimId, { actorType: 'admin', eventType: 'admin_decision', safeDetails: { action: 'approve', noteProvided: true } });
    }
    return escalate(client, claim, 'ownership_race');
  });
}
async function listingOwner(client: PoolClient, contractorId: string, accountId: string) {
  // All application activations lock the same listing row; the unique index is
  // the final guard against concurrent writers outside this module.
  await client.query('SELECT id FROM contractors WHERE id=$1 FOR UPDATE', [contractorId]);
  return (await client.query(`SELECT id FROM accounts WHERE listing_id=$1 AND role='business'
    AND verification_status='verified' AND id<>$2`, [contractorId, accountId])).rowCount !== 0;
}
async function linkAccount(client: PoolClient, claim: ClaimRow, actor: 'automatic' | 'admin', note: string | null) {
  await client.query("UPDATE accounts SET listing_id=$2,verification_status='verified',updated_at=now() WHERE id=$1", [claim.account_id, claim.contractor_id]);
  await client.query(`UPDATE business_ownership_claims SET status='verified',decision_actor=$2,decision_note=$3,
    verified_at=now(),updated_at=now() WHERE id=$1`, [claim.id, actor, note]);
  await audit(client, claim.id, { actorType: actor, eventType: 'claim_verified', safeDetails: { status: 'verified' } });
  return { status: 'verified' as const, claimId: claim.id };
}
export async function activateVerifiedClaim(claimId: string, accountId: string, challengeId: string, now = new Date()): Promise<ClaimActivationResult> {
  try {
    return await transaction(async (client) => {
      const claim = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 AND account_id=$2 FOR UPDATE', [claimId, accountId])).rows[0];
      if (!claim) throw new Error('Claim not found');
      if (terminal(claim.status)) {
        const superseded = await client.query("UPDATE business_claim_challenges SET status='expired',code_hash=NULL WHERE id=$1 AND claim_id=$2 AND status='verified'", [challengeId, claimId]);
        if (superseded.rowCount) await audit(client, claimId, { actorType: 'system', eventType: 'challenge_superseded',
          safeDetails: { challengeId, status: 'expired' } });
        return { status: 'superseded', claimId };
      }
      const account = (await client.query<AccountRow>('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
      if (!account || account.role !== 'business') throw new Error('A business account is required');
      const challenge = (await client.query<ChallengeRow>(`SELECT * FROM business_claim_challenges
        WHERE id=$1 AND claim_id=$2 FOR UPDATE`, [challengeId, claimId])).rows[0];
      if (!challenge || challenge.status !== 'verified' || !challenge.verified_at ||
        challenge.expires_at.getTime() <= now.getTime() || challenge.verified_at > challenge.expires_at) throw new Error('A verified, unexpired challenge is required');
      if (claim.status !== 'challenge_pending') throw new Error('Claim state cannot activate');
      if (claim.ai_confidence !== 'high' ||
        !Array.isArray(claim.ai_questions) || claim.ai_questions.length !== 0 ||
        !Array.isArray(claim.ai_conflicts) || claim.ai_conflicts.length !== 0) {
        throw new Error('High confidence without unresolved questions is required');
      }
      const evidence = (await client.query<EvidenceRow>(`SELECT * FROM business_claim_evidence WHERE id=$1 AND claim_id=$2 FOR UPDATE`,
        [challenge.evidence_id, claimId])).rows[0];
      if (!evidence?.is_eligible || claim.selected_evidence_id !== evidence.id ||
        !['website', 'facebook', 'instagram'].includes(evidence.source_type) ||
        evidence.contact_type !== (challenge.channel === 'email' ? 'email' : 'phone')) throw new Error('Eligible selected evidence is required');
      if (account.verification_status === 'verified' && account.listing_id && account.listing_id !== claim.contractor_id) return escalate(client, claim, 'account_changed');
      if (await listingOwner(client, claim.contractor_id, accountId)) return escalate(client, claim, 'listing_owned');
      return linkAccount(client, claim, 'automatic', null);
    });
  } catch (error) {
    if (isUnique(error, 'uq_verified_account_per_listing')) return recoverOwnershipRace(claimId, accountId);
    throw error;
  }
}

export async function adminDecideClaim(claimId: string, action: 'approve' | 'reject', note: string): Promise<ClaimActivationResult | {status: 'rejected'; claimId: string}> {
  const decisionNote = noteValue(note);
  if (action !== 'approve' && action !== 'reject') throw new Error('Invalid claim decision');
  try {
    return await transaction(async (client) => {
      const claim = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 FOR UPDATE', [claimId])).rows[0];
      if (!claim) throw new Error('Claim not found');
      if (terminal(claim.status)) throw new Error('Claim state is terminal');
      const account = (await client.query<AccountRow>('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [claim.account_id])).rows[0];
      if (!account || account.role !== 'business') throw new Error('A business account is required');
      await client.query('UPDATE business_ownership_claims SET decision_note=$2 WHERE id=$1', [claimId, decisionNote]);
      await audit(client, claimId, { actorType: 'admin', eventType: 'admin_decision', safeDetails: { action, noteProvided: true } });
      if (action === 'reject') {
        await client.query(`UPDATE business_ownership_claims SET status='rejected',decision_actor='admin',decision_note=$2,
          rejected_at=now(),updated_at=now() WHERE id=$1`, [claimId, decisionNote]);
        await audit(client, claimId, { actorType: 'admin', eventType: 'claim_rejected', safeDetails: { status: 'rejected', noteProvided: true } });
        return { status: 'rejected', claimId };
      }
      if (account.verification_status === 'verified' && account.listing_id && account.listing_id !== claim.contractor_id) return escalate(client, claim, 'account_changed');
      if (await listingOwner(client, claim.contractor_id, claim.account_id)) return escalate(client, claim, 'listing_owned');
      return linkAccount(client, claim, 'admin', decisionNote);
    });
  } catch (error) {
    if (isUnique(error, 'uq_verified_account_per_listing')) return recoverOwnershipRace(claimId, undefined, decisionNote);
    throw error;
  }
}

export async function redactBusinessClaim(claimId: string, note: string) {
  noteValue(note);
  await transaction(async (client) => {
    const claim = (await client.query<ClaimRow>('SELECT * FROM business_ownership_claims WHERE id=$1 FOR UPDATE', [claimId])).rows[0];
    if (!claim) throw new Error('Claim not found');
    if (!terminal(claim.status)) throw new Error('Only terminal verified or rejected claims can be redacted');
    await audit(client, claimId, { actorType: 'admin', eventType: 'claim_redacted', safeDetails: { action: 'redact', noteProvided: true } });
    const sources = await client.query<{id: string; source_url: string; is_eligible: boolean}>(
      'SELECT id,source_url,is_eligible FROM business_claim_evidence WHERE claim_id=$1 FOR UPDATE', [claimId]);
    for (const source of sources.rows) {
      // Research-generated titles, reasons, paths, and query strings can echo
      // contacts too. Retain the attributable source origin and eligibility fact.
      let origin: string;
      try { origin = new URL(source.source_url).origin; }
      catch { origin = '[source URL redacted]'; }
      await client.query(`UPDATE business_claim_evidence SET source_url=$2,source_title=$3,eligibility_reason=$4 WHERE id=$1 AND claim_id=$5`,
        [source.id, origin, 'Business evidence (private text redacted)',
          source.is_eligible ? 'Eligible source at decision' : 'Not eligible at decision', claimId]);
    }
    // The existing all-or-none contact constraint requires clearing the contact
    // type/mask/hash together. Source, eligibility, and decision facts remain.
    await client.query(`UPDATE business_claim_evidence SET contact_type=NULL,contact_value=NULL,contact_hash=NULL,contact_masked=NULL
      WHERE claim_id=$1`, [claimId]);
    await client.query('UPDATE business_claim_challenges SET provider_reference=NULL,code_hash=NULL WHERE claim_id=$1', [claimId]);
    await client.query(`UPDATE business_ownership_claims SET ai_summary=NULL,ai_questions='[]'::jsonb,ai_conflicts='[]'::jsonb,
      grounding_citations='[]'::jsonb,updated_at=now() WHERE id=$1`, [claimId]);
  });
}
