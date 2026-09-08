import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export type ClaimContactType = 'email' | 'phone';
export type ClaimResearchConfidence = 'high' | 'medium' | 'low';

export interface ClaimResearchContact {
  type: ClaimContactType;
  value: string;
  sourceType: string;
  sourceUrl: string;
  sourceTitle?: string;
  official: boolean;
  active?: boolean;
}

export interface ClaimResearchResult {
  confidence: ClaimResearchConfidence;
  conflicts: string[];
  contacts: ClaimResearchContact[];
}

export interface GroundingCitation {
  url: string;
}

export interface ClaimResearchDecision {
  status: 'challenge_pending' | 'needs_review';
  confidence: ClaimResearchConfidence;
  summary: string;
  model: string;
  questions: string[];
  conflicts: string[];
  citations: { url: string; title: string }[];
  contacts: ClaimResearchCandidate[];
}

/** Private research output for persistence; never a claimant-facing projection. */
export interface ClaimResearchCandidate extends ClaimResearchContact {
  sourceTitle: string;
  active: boolean;
  isEligible: boolean;
  eligibilityReason: string;
}

export function normalizeClaimContact(type: ClaimContactType, value: string): string {
  const trimmed = value.trim();
  if (type === 'email') return trimmed.toLowerCase();

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits ? `+${digits}` : '';
}

export function maskClaimContact(type: ClaimContactType, value: string): string {
  if (type === 'phone') {
    const lastFour = normalizeClaimContact(type, value).replace(/\D/g, '').slice(-4).padStart(4, '*');
    return `(***) ***-${lastFour}`;
  }

  const normalized = normalizeClaimContact(type, value);
  const at = normalized.lastIndexOf('@');
  if (at <= 0 || at === normalized.length - 1) return '***';

  const localPart = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  const lastCharacter = localPart.length > 1 ? localPart.at(-1) : '';
  return `${localPart[0]}***${lastCharacter}@${domain}`;
}

export function hashClaimContact(value: string, secret: string): string {
  if (!secret) throw new Error('Claim contact hash secret is required');
  return createHmac('sha256', secret).update(value).digest('hex');
}

function safeHttpsHostname(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const ipAddress = hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1)
      : hostname;
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !hostname ||
      hostname === 'localhost' ||
      isIP(ipAddress) !== 0
    ) {
      return null;
    }
    return hostname;
  } catch {
    return null;
  }
}

export function matchesClaimGroundingSource(left: string, right: string): boolean {
  const leftHostname = safeHttpsHostname(left);
  const rightHostname = safeHttpsHostname(right);
  return leftHostname !== null && leftHostname === rightHostname;
}

export function decideClaimResearch(
  result: ClaimResearchResult,
  groundingCitations: GroundingCitation[],
): Pick<ClaimResearchDecision, 'status'> {
  const eligible =
    result.confidence === 'high' &&
    result.conflicts.length === 0 &&
    result.contacts.some((contact) =>
      contact.official === true &&
      ['website', 'facebook', 'instagram'].includes(contact.sourceType) &&
      (contact.sourceType === 'website' || contact.active === true) &&
      groundingCitations.some((citation) => matchesClaimGroundingSource(citation.url, contact.sourceUrl)),
    );

  return { status: eligible ? 'challenge_pending' : 'needs_review' };
}
