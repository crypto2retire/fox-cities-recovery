import {generalContext,type DirectoryContext} from './directory-context';
// AI verification pipeline for scan-added contractors.
//
// Every listing in the directory must have had a physical presence in the area
// BEFORE the storm (no storm chasers, no post-storm startups). For contractors
// discovered by market scans we don't know that yet — this module asks Gemini
// (with Google Search grounding) to check each one: does it exist, is it
// local, and is there evidence it predates the storm. Results:
//   - 'verified'    → solid evidence found; listing gets the verified badge.
//   - 'needs_review'→ AI could NOT confirm; flagged for a human (Kevin).
//   - 'failed'      → the verification call itself errored (retryable).
// NEVER fabricates: the LLM must cite evidence; anything uncertain is flagged.
import { getPool, query } from './db';
import { chatJson } from './llm';
import { rowToContractor } from './data-store';
import type { Contractor } from './types';

export type VerificationStatus = 'unverified' | 'verified' | 'needs_review' | 'failed' | 'rejected';

export interface VerificationLLMResult {
  exists: boolean;
  city_confirmed: boolean;
  established_year: number | null;
  pre_storm_presence: boolean | null;
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
  facebook_url?: string | null;
  instagram_url?: string | null;
}

export type VerifyFn = (c: Contractor) => Promise<VerificationLLMResult>;

export interface VerificationOutcome {
  contractorId: string;
  name: string;
  status: VerificationStatus;
  yearEstablished: number | null;
  note: string;
  facebookUrl?: string | null;
  instagramUrl?: string | null;
}

const VERIFY_MODEL = process.env.GEMINI_SCAN_MODEL || 'gemini-3.5-flash-lite';

export function verificationSystem(context:DirectoryContext):string {
 const dateRule=context.kind==='recovery'?`Require evidence of presence in ${context.city}, ${context.state} before ${context.occurredAt}. Set pre_storm_presence to true only with dated evidence; otherwise false or null.`:'Verify a general local-services listing. New businesses are eligible. Do not impose any disaster or establishment-date cutoff. Set pre_storm_presence to null.';
 return `Use grounded web sources to verify business existence and its stated location. ${dateRule}
 Return ONLY JSON: {"exists":boolean,"city_confirmed":boolean,"established_year":number|null,"pre_storm_presence":boolean|null,"evidence":"factual summary with source URLs","confidence":"high"|"medium"|"low","facebook_url":string|null,"instagram_url":string|null}.
 Never invent facts or treat a business claim as proof. Unknown location or missing evidence means low confidence. Only include the business's official social pages. An establishment year requires a source.`;
}
function promptFor(c:Contractor,context:DirectoryContext):string {
 return JSON.stringify({business:c.name,city:context.kind==='recovery'?context.city:c.city,state:context.kind==='recovery'?context.state:c.state||'unknown; do not assume',website:c.website||'unknown',category:c.category});
}

/** One grounded verification call, bounded so a hung LLM can't stall the queue. */
async function verifyOne(c: Contractor, verifyFn: VerifyFn = defaultVerifyFn, context:DirectoryContext=generalContext): Promise<VerificationLLMResult> {
  if (verifyFn === defaultVerifyFn) {
    return withTimeout(60_000, defaultVerifyFn(c,context));
  }
  return verifyFn(c);
}

async function defaultVerifyFn(c: Contractor,context:DirectoryContext=generalContext): Promise<VerificationLLMResult> {
  return chatJson<VerificationLLMResult>({
    system: verificationSystem(context),
    messages: [{ role: 'user', content: promptFor(c,context) }],
    useSearch: true,
    model: VERIFY_MODEL,
    temperature: 0,
  });
}

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Verification timed out after ${ms / 1000}s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }).catch((e) => { clearTimeout(t); reject(e); });
  });
}

/** Keep only specific social page URLs (reject generic facebook.com / instagram.com roots). */
function cleanSocialUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const u = url.trim();
  if (!u || u.length > 200) return null;
  if (/^(https?:\/\/)?(www\.)?(facebook|instagram)\.com\/?$/i.test(u)) return null;
  return u;
}

/** Decide the outcome from the LLM result. Conservative: any uncertainty → needs_review. */
export function decideVerification(r: VerificationLLMResult, c: Contractor, context:DirectoryContext=generalContext): VerificationOutcome {
  const name = c.name;
  const confirmed =
    r.exists === true &&
    r.city_confirmed === true &&
    (context.kind==='general'||r.pre_storm_presence === true) &&
    typeof r.evidence==='string' && r.evidence.trim().length>0 &&
    r.confidence !== 'low';

  const facebookUrl = cleanSocialUrl(r.facebook_url);
  const instagramUrl = cleanSocialUrl(r.instagram_url);

  if (confirmed) {
    return {
      contractorId: c.id,
      name,
      status: 'verified',
      yearEstablished: typeof r.established_year === 'number' && r.established_year > 1900 && r.established_year <= 2026 ? r.established_year : null,
      note: `AI verified (${r.confidence}): ${r.evidence}`,
      facebookUrl,
      instagramUrl,
    };
  }

  const why: string[] = [];
  if (r.exists === false) why.push('could not confirm the business exists');
  if (r.city_confirmed === false) why.push('not confirmed in the listed city');
  if (context.kind==='recovery' && r.pre_storm_presence === false) why.push('evidence suggests it started AFTER the storm');
  if (context.kind==='recovery' && r.pre_storm_presence === null) why.push('no evidence of pre-storm presence found');
  if (r.confidence === 'low') why.push('low confidence');
  const detail = why.length ? why.join('; ') : 'could not fully confirm';

  return {
    contractorId: c.id,
    name,
    status: 'needs_review',
    yearEstablished: null,
    note: `AI could not confirm (${r.confidence}): ${detail}. Evidence: ${r.evidence}`,
    facebookUrl,
    instagramUrl,
  };
}

async function applyOutcome(o: VerificationOutcome): Promise<void> {
  const pool = getPool();
  await pool.query(
    `UPDATE contractors
        SET verification_status = $2,
            verification_note = $3,
            verification_checked_at = now(),
            facebook_url = COALESCE(NULLIF($4, ''), facebook_url),
            instagram_url = COALESCE(NULLIF($5, ''), instagram_url),
            verified = CASE WHEN $2 = 'verified' THEN TRUE ELSE verified END,
            year_established = CASE WHEN $2 = 'verified' THEN COALESCE($6::int, year_established) ELSE year_established END
      WHERE id = $1`,
    [o.contractorId, o.status, o.note, o.facebookUrl ?? '', o.instagramUrl ?? '', o.yearEstablished]
  );
}

export async function getUnverifiedContractors(): Promise<Contractor[]> {
  const rows = await query<never>(
    "SELECT * FROM contractors WHERE verified = FALSE AND verification_status <> 'rejected' ORDER BY created_at DESC"
  );
  return rows.map(rowToContractor);
}

export async function getNeedsReviewContractors(): Promise<Contractor[]> {
  const rows = await query<never>(
    "SELECT * FROM contractors WHERE verification_status = 'needs_review' ORDER BY verification_checked_at DESC NULLS LAST"
  );
  return rows.map(rowToContractor);
}

/** Run AI verification over unverified contractors (or a specific set of ids). */
export async function verifyContractorsWithAI(
  ids?: string[],
  verifyFn?: VerifyFn,
  context:DirectoryContext=generalContext
): Promise<VerificationOutcome[]> {
  // Hygiene: bare facebook.com / instagram.com roots (from early scans) are
  // not useful pages — drop them whenever verification runs.
  await getPool().query(
    `UPDATE contractors SET facebook_url = NULL WHERE facebook_url ~ '^(https?://)?(www\\.)?facebook\\.com/?$'`
  );
  await getPool().query(
    `UPDATE contractors SET instagram_url = NULL WHERE instagram_url ~ '^(https?://)?(www\\.)?instagram\\.com/?$'`
  );

  const contractors: Contractor[] = ids?.length
    ? (await query<never>('SELECT * FROM contractors WHERE id = ANY($1::text[])', [ids])).map(rowToContractor)
    : await getUnverifiedContractors();

  const outcomes: VerificationOutcome[] = [];
  // Small concurrency (2) to bound latency + stay polite to the API.
  const queue = [...contractors];
  const workers = Array.from({ length: Math.min(2, Math.max(1, queue.length)) }, async () => {
    while (queue.length) {
      const c = queue.shift()!;
      try {
        const r = await verifyOne(c, verifyFn,context);
        const outcome = decideVerification(r, c,context);
        await applyOutcome(outcome);
        outcomes.push(outcome);
      } catch (err) {
        const outcome: VerificationOutcome = {
          contractorId: c.id,
          name: c.name,
          status: 'failed',
          yearEstablished: null,
          note: `AI verification errored: ${err instanceof Error ? err.message : 'unknown error'}`,
        };
        await applyOutcome(outcome);
        outcomes.push(outcome);
      }
    }
  });
  await Promise.all(workers);
  return outcomes;
}

/** Manual admin review actions for the queue. */
export async function manualReview(
  contractorId: string,
  action: 'verify' | 'reject' | 'unflag',
  note?: string
): Promise<void> {
  const pool = getPool();
  if (action === 'verify') {
    await pool.query(
      `UPDATE contractors
          SET verified = TRUE,
              verification_status = 'verified',
              verification_note = $2,
              verification_checked_at = now()
        WHERE id = $1`,
      [contractorId, note ? `Manually verified: ${note}` : 'Manually verified by admin']
    );
  } else if (action === 'reject') {
    await pool.query(
      `UPDATE contractors
          SET verified = FALSE,
              verification_status = 'rejected',
              verification_note = $2,
              verification_checked_at = now()
        WHERE id = $1`,
      [contractorId, note ? `Rejected: ${note}` : 'Rejected by admin (not a qualifying local pre-storm business)']
    );
  } else if (action === 'unflag') {
    await pool.query(
      `UPDATE contractors
          SET verification_status = 'unverified',
              verification_note = NULL,
              verification_checked_at = NULL
        WHERE id = $1`,
      [contractorId]
    );
  }
}
