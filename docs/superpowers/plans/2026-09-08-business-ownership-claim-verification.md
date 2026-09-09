# Business Ownership Claim Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a fail-closed business-listing claim flow in which Gemini gathers grounded ownership/contact evidence, Resend or Telnyx sends a code to an independently discovered public business contact, clear claims activate automatically, and every uncertain case reaches an administrator queue.

**Architecture:** Add a PostgreSQL-backed claim state machine with private evidence, challenge, and audit records. Keep research and delivery behind injected interfaces so deterministic tests never call Gemini, Resend, or Telnyx; route handlers authorize every transition, and one database transaction performs final account-to-listing activation.

**Tech Stack:** Next.js 16.3.3 App Router, React 19.2.4, TypeScript 5, PostgreSQL via `pg`, Gemini grounded Google Search, Resend REST API, Telnyx Verify v2 REST API.

**Spec:** `docs/superpowers/specs/2026-09-04-business-ownership-claim-verification-design.md`

## Global Constraints

- Work only on `staging`; do not push or promote to `main` without separate authorization.
- Public registration must continue to ignore client-provided `listingId` values.
- AI output alone never activates a claim; automatic activation requires high-confidence eligible evidence plus a successful provider challenge.
- Challenge destinations come only from server-stored eligible evidence tied to the current claim, never from request bodies.
- Missing citations, configuration, or provider availability fails closed to `needs_review` or a retryable `failed` state.
- Claimant responses contain masked contacts only. Full contacts, codes, secrets, and raw provider errors never appear in public responses or logs.
- One business account may control one listing, and one listing may have only one verified controlling account.
- Read the relevant files in `node_modules/next/dist/docs/` before changing App Router route handlers, authentication, cookies, or forms.
- All provider tests use deterministic injected fakes; never send real verification messages from automated tests.

---

## File Map

**Create**

- `scripts/migrations/0013_business_ownership_claims.sql` — claim, evidence, challenge, audit tables and uniqueness constraints.
- `src/lib/business-claim-policy.ts` — pure normalization, masking, source eligibility, and state-decision functions.
- `src/lib/business-claim-research.ts` — Gemini prompt, structured-output parsing, citation validation, and research decision.
- `src/lib/business-claims.ts` — authorized persistence, state transitions, queue reads, and transactional activation.
- `src/lib/resend-verification.ts` — Resend email-code sender.
- `src/lib/telnyx-verification.ts` — Telnyx Verify SMS start/check client.
- `src/lib/verification-delivery.ts` — channel-neutral challenge orchestration.
- `src/app/api/business-claims/route.ts` — submit a claim.
- `src/app/api/business-claims/current/route.ts` — claimant-safe current claim.
- `src/app/api/business-claims/current/research/route.ts` — start/retry grounded research.
- `src/app/api/business-claims/current/challenge/route.ts` — send to selected evidence.
- `src/app/api/business-claims/current/confirm/route.ts` — validate code and activate.
- `src/app/api/admin/business-claims/route.ts` — admin queue.
- `src/app/api/admin/business-claims/[id]/route.ts` — admin detail/decision.
- `src/app/api/admin/business-claims/[id]/research/route.ts` — admin rescan.
- `src/components/BusinessClaimPanel.tsx` — claimant flow.
- `src/app/admin/(protected)/business-claims/page.tsx` — administrator review queue.
- `scripts/test-business-claim-policy.ts` — pure decision/security tests.
- `scripts/test-business-claim-providers.ts` — provider contract tests with fake fetch.
- `scripts/test-business-claims.ts` — disposable-database integration tests.
- `scripts/test-business-claim-ui.ts` — pure claimant/admin UI-state tests.

**Modify**

- `src/lib/types.ts` — claim/evidence/challenge public and private types.
- `src/lib/llm.ts` — expose JSON text plus grounding citations without dropping metadata.
- `src/app/account/page.tsx` — render the business claim panel and avoid loading quotes before verification.
- `src/app/admin/(protected)/page.tsx` — add ownership-claims navigation.
- `src/app/privacy/page.tsx` — disclose public-source research and Resend/Telnyx verification processing.
- `.env.example` — document provider and claim-security variables.
- `package.json` — add focused test scripts.
- `scripts/test-security-boundaries.ts` — retain the arbitrary-listing-claim regression and add claim-policy assertions.

---

### Task 1: Claim schema and shared types

**Files:**
- Create: `scripts/migrations/0013_business_ownership_claims.sql`
- Modify: `src/lib/types.ts`
- Create: `scripts/test-business-claims.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `BusinessClaimStatus`, `BusinessClaim`, `BusinessClaimEvidence`, `BusinessClaimChallenge`, `ClaimantSafeClaim`.
- Produces database tables consumed by every later task.

- [ ] **Step 1: Add the migration test first**

Create `scripts/test-business-claims.ts` with a database preflight and schema assertions:

```ts
import { query, getPool } from '../src/lib/db';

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
}

main().finally(() => getPool().end());
```

Add `"test:claims": "tsx scripts/test-business-claims.ts"` to `package.json`.

- [ ] **Step 2: Run the migration test and verify RED**

Run: `npm run test:claims` against a disposable PostgreSQL database after existing migrations.
Expected: FAIL with `Expected 4 claim tables, found 0`.

- [ ] **Step 3: Add exact shared types**

Append to `src/lib/types.ts`:

```ts
export type BusinessClaimStatus =
  | 'pending_research' | 'researching' | 'challenge_pending'
  | 'needs_review' | 'verified' | 'rejected' | 'failed';
export type ClaimEvidenceSource = 'website' | 'facebook' | 'instagram' | 'government' | 'other_authoritative';
export type ClaimContactType = 'email' | 'phone';

export interface BusinessClaimEvidence {
  id: string;
  claimId: string;
  sourceType: ClaimEvidenceSource;
  sourceUrl: string;
  sourceTitle: string;
  contactType: ClaimContactType | null;
  contactMasked: string | null;
  isEligible: boolean;
  eligibilityReason: string;
  observedAt: string;
}

export interface ClaimantSafeClaim {
  id: string;
  contractorId: string;
  contractorName: string;
  status: BusinessClaimStatus;
  evidence: BusinessClaimEvidence[];
  safeMessage: string | null;
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 4: Add the idempotent migration**

Create `0013_business_ownership_claims.sql` with checked status columns, foreign keys, timestamps, private `contact_value`, HMAC `contact_hash`, masked contact, provider reference, nullable email `code_hash`, and JSON audit details. Include these invariants:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_verified_account_per_listing
  ON accounts (listing_id)
  WHERE role = 'business' AND verification_status = 'verified' AND listing_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_claim_per_account
  ON business_ownership_claims (account_id)
  WHERE status IN ('pending_research','researching','challenge_pending','needs_review','failed');

CREATE INDEX IF NOT EXISTS idx_business_claims_admin_queue
  ON business_ownership_claims (status, updated_at DESC);
```

Create tables in dependency order and use `ON DELETE CASCADE` only from a claim to evidence/challenges; audit events use `ON DELETE RESTRICT` so deletion must be deliberate.

Before applying the unique index outside a disposable database, run:

```sql
SELECT listing_id, count(*)
FROM accounts
WHERE role = 'business' AND verification_status = 'verified' AND listing_id IS NOT NULL
GROUP BY listing_id
HAVING count(*) > 1;
```

Expected: zero rows. If real duplicates exist, stop and ask the user how those accounts should be reconciled; do not delete, unlink, or select a winner automatically.

- [ ] **Step 5: Apply migrations to a disposable database and verify GREEN**

Run: `npm run db:migrate && npm run test:claims` with the disposable `DATABASE_URL`.
Expected: migration `0013` applies and `PASS claim schema exists`.

- [ ] **Step 6: Commit the schema slice**

```bash
git add scripts/migrations/0013_business_ownership_claims.sql src/lib/types.ts scripts/test-business-claims.ts package.json
git commit -m "Add business ownership claim schema"
```

---

### Task 2: Pure claim evidence and decision policy

**Files:**
- Create: `src/lib/business-claim-policy.ts`
- Create: `scripts/test-business-claim-policy.ts`
- Modify: `package.json`
- Modify: `scripts/test-security-boundaries.ts`

**Interfaces:**
- Produces: `normalizeClaimContact(type, value)`, `maskClaimContact(type, value)`, `hashClaimContact(value, secret)`, `decideClaimResearch(result, groundingCitations)`.
- Consumes no database or network state.

- [ ] **Step 1: Write failing policy tests**

Test these exact cases in `scripts/test-business-claim-policy.ts`:

```ts
check(maskClaimContact('email', 'office@example.com') === 'o***e@example.com', 'masks email');
check(maskClaimContact('phone', '+19205551234') === '(***) ***-1234', 'masks phone');
check(normalizeClaimContact('phone', '(920) 555-1234') === '+19205551234', 'normalizes US phone');
check(decideClaimResearch(highCited, citations).status === 'challenge_pending', 'high cited official contact is eligible');
check(decideClaimResearch(mediumCited, citations).status === 'needs_review', 'medium confidence escalates');
check(decideClaimResearch(highCited, []).status === 'needs_review', 'missing grounding citations escalates');
check(decideClaimResearch(directoryOnly, citations).status === 'needs_review', 'directory contact escalates');
check(decideClaimResearch(inactiveSocial, citations).status === 'needs_review', 'inactive social contact escalates');
check(decideClaimResearch(conflicting, citations).status === 'needs_review', 'conflicting contacts escalate');
```

Add `"test:claim-policy": "tsx scripts/test-business-claim-policy.ts"`.

- [ ] **Step 2: Run policy tests and verify RED**

Run: `npm run test:claim-policy`
Expected: FAIL because `business-claim-policy.ts` does not exist.

- [ ] **Step 3: Implement the pure policy**

Define input/output types and pure functions. `decideClaimResearch` must require:

```ts
const eligible =
  result.confidence === 'high' &&
  result.conflicts.length === 0 &&
  result.contacts.some((contact) =>
    contact.official === true &&
    ['website', 'facebook', 'instagram'].includes(contact.sourceType) &&
    (contact.sourceType === 'website' || contact.active === true) &&
    groundingCitations.some((citation) => sameSource(citation.url, contact.sourceUrl))
  );
```

`sameSource` parses URLs, requires HTTPS, compares normalized hostnames, and rejects URL credentials, localhost, IP literals, and non-HTTP schemes. `hashClaimContact` uses `crypto.createHmac('sha256', secret)` and throws when the secret is empty.

- [ ] **Step 4: Add the registration-boundary assertion**

Keep this assertion in `scripts/test-security-boundaries.ts` and add a check that a claimant-provided destination is not an input to the eligibility function:

```ts
check(publicRegistrationListingId('business', 'contractor_a') === null, 'registration cannot attach listing');
const challengeRequest = { evidenceId: 'evidence_1' };
check(!('destination' in challengeRequest), 'challenge request accepts evidence id, not destination');
```

- [ ] **Step 5: Verify GREEN**

Run: `npm run test:claim-policy && npm run test:security`
Expected: all claim-policy and security-boundary checks pass.

- [ ] **Step 6: Commit the policy slice**

```bash
git add src/lib/business-claim-policy.ts scripts/test-business-claim-policy.ts scripts/test-security-boundaries.ts package.json
git commit -m "Add fail-closed ownership claim policy"
```

---

### Task 3: Grounded Gemini research adapter

**Files:**
- Modify: `src/lib/llm.ts`
- Create: `src/lib/business-claim-research.ts`
- Modify: `scripts/test-business-claim-policy.ts`

**Interfaces:**
- Consumes: `chat(options): Promise<ChatResult>` and Task 2 decision functions.
- Produces: `researchBusinessClaim(contractor, researchFn?): Promise<ClaimResearchDecision>`.

- [ ] **Step 1: Write failing grounded-research tests**

Add injected fake `ChatResult` tests proving:

```ts
const fake = async () => ({
  text: JSON.stringify(highCitedResearch),
  citations: [{ url: 'https://example-roofing.com/contact', title: 'Contact' }],
  toolCalls: [],
});
const decision = await researchBusinessClaim(contractor, fake);
check(decision.status === 'challenge_pending', 'grounded high-confidence result advances');
```

Also test invalid JSON, missing citations, unsupported source type, malformed URL, low confidence, and timeout/error mapping.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claim-policy`
Expected: FAIL because `researchBusinessClaim` is missing.

- [ ] **Step 3: Preserve grounding metadata while parsing JSON**

Add to `src/lib/llm.ts`:

```ts
export function parseChatJson<T>(result: ChatResult): { value: T; citations: NonNullable<ChatResult['citations']> } {
  const cleaned = result.text.replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('LLM did not return a JSON object.');
  return { value: JSON.parse(cleaned.slice(start, end + 1)) as T, citations: result.citations ?? [] };
}
```

Refactor `chatJson` to call `parseChatJson(await chat(opts)).value` without changing existing callers.

- [ ] **Step 4: Implement the research adapter**

Use `chat` with `useSearch: true`, `json: true`, temperature `0`, a bounded timeout, and `GEMINI_CLAIM_MODEL || GEMINI_SCAN_MODEL || 'gemini-3.5-flash-lite'`. The system prompt must explicitly prohibit directory/lead-site contacts and require `questions`/`conflicts` arrays. Validate every field before passing it to Task 2 policy.

- [ ] **Step 5: Verify GREEN and compatibility**

Run: `npm run test:claim-policy && npm run test:verify && npm run test:market`
Expected: grounded claim tests and existing Gemini consumers pass.

- [ ] **Step 6: Commit the research slice**

```bash
git add src/lib/llm.ts src/lib/business-claim-research.ts scripts/test-business-claim-policy.ts
git commit -m "Add grounded ownership claim research"
```

---

### Task 4: Claim persistence and transactional activation

**Files:**
- Create: `src/lib/business-claims.ts`
- Expand: `scripts/test-business-claims.ts`

**Interfaces:**
- Consumes: Task 1 tables/types and Task 2 normalized/hash helpers.
- Produces: `createBusinessClaim(accountId: string, contractorId: string)`, `getCurrentClaimForAccount(accountId: string)`, `saveResearchDecision(claimId: string, decision: ClaimResearchDecision)`, `getAdminClaimQueue()`, `getAdminClaimDetail(claimId: string)`, `activateVerifiedClaim(claimId: string, accountId: string, challengeId: string)`, `adminDecideClaim(claimId: string, action: 'approve' | 'reject', note: string)`, `redactBusinessClaim(claimId: string, note: string)`, `appendClaimAudit(claimId: string, event: SafeClaimAuditInput)`.

Define the audit input used by those functions:

```ts
export interface SafeClaimAuditInput {
  actorType: 'account' | 'automatic' | 'admin' | 'system';
  actorId?: string | null;
  eventType: string;
  safeDetails?: Record<string, string | number | boolean | null>;
}
```

- [ ] **Step 1: Write failing integration tests**

Seed disposable accounts/contractors and assert:

```ts
async function expectReject(run: () => Promise<unknown>, fragment: string) {
  try {
    await run();
    throw new Error(`Expected rejection containing ${fragment}`);
  } catch (error) {
    if (!String(error).toLowerCase().includes(fragment.toLowerCase())) throw error;
  }
}

await expectReject(() => createBusinessClaim(consumerId, contractorId), 'business account');
const claim = await createBusinessClaim(businessId, contractorId);
check(claim.status === 'pending_research', 'business creates pending claim');
await expectReject(() => createBusinessClaim(businessId, otherContractorId), 'active claim');
await expectReject(() => activateVerifiedClaim(claim.id, businessId, 'missing_challenge'), 'challenge');
```

Add concurrent activation coverage with `Promise.allSettled` and assert exactly one verified account owns the listing.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claims`
Expected: FAIL because persistence functions are missing.

- [ ] **Step 3: Implement authorized persistence**

Use parameterized SQL only. Claimant getters accept `accountId` and include it in the query predicate. Claimant-safe projections omit `contact_value`, `contact_hash`, raw AI questions/conflicts, other account IDs, administrator notes, and raw provider fields.

`redactBusinessClaim` is allowed only for terminal `verified`/`rejected` claims. In one transaction it records a redaction audit event, nulls private contact values and provider references, clears email code hashes, and preserves the minimum claim/evidence/audit facts needed to explain the decision. It must not unlink a verified business account; account deletion or unlinking remains a separate explicit operation.

- [ ] **Step 4: Implement atomic activation**

`activateVerifiedClaim(claimId, accountId, challengeId)` must `BEGIN`, select claim/account/challenge `FOR UPDATE`, verify high confidence + eligible evidence + verified challenge, detect an existing verified listing owner, update `accounts`, update the claim, insert audit, and `COMMIT`. On a uniqueness race, `ROLLBACK`, set `needs_review` in a fresh transaction, and return an escalation result.

- [ ] **Step 5: Verify GREEN and inspect DB integrity**

Run: `npm run test:claims`
Expected: all claim lifecycle, authorization, safe projection, audit, and race tests pass with cleanup in `finally`.

- [ ] **Step 6: Commit the persistence slice**

```bash
git add src/lib/business-claims.ts scripts/test-business-claims.ts
git commit -m "Add ownership claim state machine"
```

---

### Task 5: Resend and Telnyx delivery adapters

**Files:**
- Create: `src/lib/resend-verification.ts`
- Create: `src/lib/telnyx-verification.ts`
- Create: `src/lib/verification-delivery.ts`
- Create: `scripts/test-business-claim-providers.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `sendEmailVerification(input, fetchImpl?)`, `startSmsVerification(input, fetchImpl?)`, `checkSmsVerification(input, fetchImpl?)`.
- Produces: `sendClaimChallenge(accountId: string, claimId: string, evidenceId: string, context?: DeliveryContext)` and `confirmClaimChallenge(accountId: string, claimId: string, challengeId: string, code: string, context?: DeliveryContext)` where `DeliveryContext` may inject `fetchImpl`, `now`, and `randomCode` for tests.
- Consumes Task 4 claim/evidence/challenge persistence.

- [ ] **Step 1: Write failing provider contract tests**

Fake `fetch` and assert exact endpoints, authorization headers, redacted errors, and parsed references:

```ts
check(resendCall.url === 'https://api.resend.com/emails', 'uses Resend email endpoint');
check(telnyxStart.url === 'https://api.telnyx.com/v2/verifications/sms', 'uses Telnyx SMS endpoint');
check(telnyxCheck.url.includes('/actions/verify'), 'uses Telnyx verification endpoint');
check(!safeError.includes(destination), 'provider error redacts destination');
```

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claim-providers`
Expected: FAIL because provider modules are missing.

- [ ] **Step 3: Implement Resend email-code delivery**

Generate a six-digit code with `crypto.randomInt(100000, 1000000)`, store only an HMAC containing challenge ID + code + expiration, and send through `POST https://api.resend.com/emails`. Include `Authorization: Bearer`, `Content-Type`, and `User-Agent` headers. The email states that the code verifies control of a public business contact and that staff will never ask for it.

- [ ] **Step 4: Implement Telnyx Verify SMS**

Start through `POST https://api.telnyx.com/v2/verifications/sms` with `phone_number` and `verify_profile_id`. Check through `POST /v2/verifications/by_phone_number/{encodedPhone}/actions/verify` with code and profile ID. Accept only Telnyx `response_code === 'accepted'`; map rejected, expired, max-attempt, timeout, and malformed responses to internal safe states.

- [ ] **Step 5: Implement delivery orchestration**

Use these initial security constants, documented as application policy rather than provider facts:

```ts
export const CLAIM_CODE_TTL_MS = 10 * 60 * 1000;
export const CLAIM_MAX_CODE_ATTEMPTS = 5;
export const CLAIM_RESEND_COOLDOWN_MS = 60 * 1000;
```

Invalidate older pending challenges when sending a new one. Select the destination exclusively by `evidenceId` after verifying claim ownership and `is_eligible = TRUE`. Use timing-safe HMAC comparison for email confirmation.

- [ ] **Step 6: Verify GREEN**

Run: `npm run test:claim-providers && npm run test:claims`
Expected: provider contracts, expiration, replay, attempts, configuration failure, and server-selected-destination tests pass with zero network calls.

- [ ] **Step 7: Commit the provider slice**

```bash
git add src/lib/resend-verification.ts src/lib/telnyx-verification.ts src/lib/verification-delivery.ts scripts/test-business-claim-providers.ts package.json
git commit -m "Add Resend and Telnyx claim verification"
```

---

### Task 6: Authenticated claimant APIs

**Files:**
- Create the five `src/app/api/business-claims/**/route.ts` files from the File Map.
- Expand: `scripts/test-business-claims.ts`

**Interfaces:**
- Consumes Tasks 3–5.
- Produces claimant JSON contracts used by `BusinessClaimPanel`.

- [ ] **Step 1: Read installed Next.js guidance**

Read:

```bash
sed -n '1,260p' node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md
sed -n '1,260p' node_modules/next/dist/docs/01-app/02-guides/authentication.md
```

- [ ] **Step 2: Write failing route authorization/state tests**

Call exported handlers with signed/unsigned `NextRequest` instances and verify 401 for anonymous, 403 for consumer, 404 for cross-account claim/evidence IDs, 409 for invalid states, 429 for rate limits, and safe JSON with masked contacts only.

- [ ] **Step 3: Run and verify RED**

Run: `npm run test:claims`
Expected: FAIL because route handlers are absent.

- [ ] **Step 4: Implement a shared account actor helper**

Each route must resolve `account_session`, verify the token, reload the account from PostgreSQL, and require `account.role === 'business'`. Do not authorize from the token role alone.

- [ ] **Step 5: Implement the five routes**

Use body contracts:

```ts
POST /api/business-claims                    { contractorId: string }
POST /api/business-claims/current/research   {}
POST /api/business-claims/current/challenge  { evidenceId: string }
POST /api/business-claims/current/confirm    { challengeId: string, code: string }
```

`GET /current` has no identifiers and always derives the claim from the account. Rate-limit before Gemini/provider calls with keys that combine operation, account ID, IP, and claim ID.

- [ ] **Step 6: Verify GREEN**

Run: `npm run test:claims && npm run test:security`
Expected: claimant route and existing trust-boundary tests pass.

- [ ] **Step 7: Commit the claimant API slice**

```bash
git add src/app/api/business-claims scripts/test-business-claims.ts
git commit -m "Add secure business claim APIs"
```

---

### Task 7: Administrator queue and decisions

**Files:**
- Create the three `src/app/api/admin/business-claims/**/route.ts` files from the File Map.
- Expand: `scripts/test-business-claims.ts`

**Interfaces:**
- Consumes Task 4 queue/detail/decision functions and Task 3 rescan.
- Produces administrator JSON contracts used by the protected queue page.

- [ ] **Step 1: Write failing administrator route tests**

Verify anonymous and account-session callers receive 401, valid `admin_session` can list/detail, approval/rejection/redaction requires a non-empty bounded note, approval rechecks listing uniqueness, redaction works only on terminal claims, and every decision writes an audit event.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claims`
Expected: FAIL because administrator claim routes are absent.

- [ ] **Step 3: Implement administrator routes**

Use `isAdminRequest(request.headers.get('cookie'))` on every handler. `PATCH /[id]` accepts only:

```ts
type AdminClaimDecisionBody =
  | { action: 'approve'; note: string }
  | { action: 'reject'; note: string }
  | { action: 'redact'; note: string };
```

Reject missing/blank/over-500-character notes. Return full evidence only to authenticated administrators; never return code hashes, raw codes, provider credentials, or unfiltered provider bodies.

- [ ] **Step 4: Verify GREEN**

Run: `npm run test:claims && npm run test:security`
Expected: all administrator authorization, decision, uniqueness, and audit checks pass.

- [ ] **Step 5: Commit the administrator API slice**

```bash
git add src/app/api/admin/business-claims scripts/test-business-claims.ts
git commit -m "Add ownership claim admin APIs"
```

---

### Task 8: Business claim user interface

**Files:**
- Create: `src/components/BusinessClaimPanel.tsx`
- Modify: `src/app/account/page.tsx`
- Create: `scripts/test-business-claim-ui.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes Task 6 claimant routes.
- Produces the complete business claimant experience without exposing full contacts.

- [ ] **Step 1: Add a deterministic component seam**

Define the component contract before implementation:

```ts
interface BusinessClaimPanelProps {
  account: { id: string; listingId: string | null; verificationStatus: 'unverified' | 'verified' };
}
```

Export `claimPanelState(claim: ClaimantSafeClaim | null)` from the component module and test it through `tsx` before rendering. Add `"test:claim-ui": "tsx scripts/test-business-claim-ui.ts"` to `package.json`. Assert that null, `pending_research`, `challenge_pending`, `needs_review`, and `verified` map to the intended claimant actions and copy.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claim-ui`
Expected: FAIL because `BusinessClaimPanel`/`claimPanelState` does not exist.

- [ ] **Step 3: Implement the claimant flow**

Render listing search from `/api/contractors`, confirmation before submission, research/retry action, masked eligible contacts, send-code action, code input, and terminal verified/review states. Display no fabricated duration and no internal risk details.

- [ ] **Step 4: Integrate with the account page**

Add `verificationStatus` to the local `Account` type. Render `BusinessClaimPanel` for business accounts without a verified listing. Load business quotes only after both `listingId` exists and `verificationStatus === 'verified'`; show the claim state instead of swallowing the existing API’s 403 response.

- [ ] **Step 5: Verify focused UI and build**

Run: `npm run test:claim-ui && npm run build`.
Expected: the claim-state test passes and `/account` compiles.

- [ ] **Step 6: Commit the claimant UI slice**

```bash
git add src/components/BusinessClaimPanel.tsx src/app/account/page.tsx scripts/test-business-claim-ui.ts package.json
git commit -m "Add business listing claim experience"
```

---

### Task 9: Administrator UI, privacy, and configuration

**Files:**
- Create: `src/app/admin/(protected)/business-claims/page.tsx`
- Modify: `src/app/admin/(protected)/page.tsx`
- Modify: `src/app/privacy/page.tsx`
- Modify: `.env.example`

**Interfaces:**
- Consumes Task 7 admin routes.
- Completes operator review, configuration documentation, and user disclosure.

- [ ] **Step 1: Write a failing admin-state projection test**

Export `claimQueueLabel(status: BusinessClaimStatus): string` from the queue page and add exact assertions for `needs_review`, `failed`, `challenge_pending`, `verified`, and `rejected` to `scripts/test-business-claim-ui.ts` before rendering the page.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:claim-ui`
Expected: FAIL because the mapping/page is absent.

- [ ] **Step 3: Implement the protected queue page**

Show claimant/listing, confidence, summary, model, timestamps, clickable source URLs, masked destination, delivery state, conflicts/questions, and audit timeline. Implement rescan, approve, reject, and terminal-record redaction; require an entered decision note and render server errors without optimistic success. Redaction copy must state that it removes private verification material but does not unlink an activated account.

- [ ] **Step 4: Add dashboard navigation and privacy disclosure**

Add an “Ownership Claims” link to the administrator dashboard. Update privacy copy to disclose public-source research, private evidence storage, Resend/Telnyx delivery, administrator review, no marketing enrollment, and initial retention until authorized administrator deletion or a later written policy.

- [ ] **Step 5: Document exact environment variables**

Add commented variables to `.env.example` without values:

```dotenv
GEMINI_CLAIM_MODEL=
RESEND_API_KEY=
RESEND_FROM_EMAIL=
TELNYX_API_KEY=
TELNYX_VERIFY_PROFILE_ID=
CLAIM_CONTACT_HASH_SECRET=
```

- [ ] **Step 6: Verify focused UI, lint, and build**

Run: `npm run test:claim-ui && npm run lint && npm run build`.
Expected: UI-state test and build pass; lint has zero errors. Existing warnings must be reported, not hidden.

- [ ] **Step 7: Commit the operator/disclosure slice**

```bash
git add 'src/app/admin/(protected)/business-claims/page.tsx' 'src/app/admin/(protected)/page.tsx' src/app/privacy/page.tsx .env.example
git commit -m "Add ownership claim review workflow"
```

---

### Task 10: Integrated security and staging verification

**Files:**
- Modify: `scripts/test-business-claims.ts`
- Modify: `scripts/test-security-boundaries.ts`
- Modify: project documentation only if commands or behavior changed during implementation.

**Interfaces:**
- Verifies the integrated result; introduces no new production behavior.

- [ ] **Step 1: Add final end-to-end database scenarios**

Cover both channels with fake providers:

```ts
const claimA = await createBusinessClaim(businessA, contractorA);
await saveResearchDecision(claimA.id, highConfidenceDecisionWithGrounding);
const challenge = await sendClaimChallenge(businessA, claimA.id, eligibleEmailEvidenceId, fakeDeliveryContext);
await confirmClaimChallenge(businessA, claimA.id, challenge.id, fakeDeliveryContext.expectedCode, fakeDeliveryContext);
check((await getAccountById(businessA)).listingId === contractorA, 'email claim activates exact listing');
```

Repeat for Telnyx, then assert all medium/low/missing-citation/conflict/provider-failure/duplicate paths appear in `getAdminClaimQueue()` with questions or a safe reason.

- [ ] **Step 2: Prove the new tests detect missing enforcement**

Temporarily disable one decisive policy check locally (for example, citation presence), run the focused test and observe the intended failure, then immediately restore the implementation and rerun. Do not commit the temporary mutation.

- [ ] **Step 3: Run the full local verification set**

Run serially to avoid shared database/build-cache races:

```bash
npm run test:claim-policy
npm run test:claim-providers
npm run test:claims
npm run test:claim-ui
npm run test:security
npm run test:verify
npm run test:phase2
npm run lint
npm run build
git diff --check
```

Expected: all tests and build pass, lint reports zero errors, and `git diff --check` has no output.

- [ ] **Step 4: Inspect the complete staging diff**

Run:

```bash
git status --short --branch
git log --oneline origin/staging..staging
git diff --stat origin/staging...staging
git diff origin/staging...staging -- . ':!package-lock.json'
```

Confirm there are no secrets, real contact destinations, provider response bodies, unrelated edits, or routes that trust client IDs/destinations without ownership checks.

- [ ] **Step 5: Run configured staging smoke checks only after credentials are supplied**

Apply every pending migration through `0016` to the staging database after the duplicate-owner preflight; `0013` creates claims, `0014` enforces evidence ownership and SMS hash constraints, `0015` preserves research metadata, and `0016` requires question arrays. Invalid existing records must stop migration for explicit review without automatic repair. Exercise one authorized Resend test destination and one authorized Telnyx test destination, verify both claims activate, verify an uncertain fake/review case reaches the admin queue, and inspect logs for redaction. If any required staging credential or authorized test destination is unavailable, report that layer as unverified rather than using invented data. Provider send/check requests have a 15-second abort deadline; this is application policy, not a delivery guarantee.

- [ ] **Step 6: Commit final test/documentation changes**

```bash
git add scripts/test-business-claims.ts scripts/test-security-boundaries.ts package.json docs
git commit -m "Verify business ownership claim workflow"
```

- [ ] **Step 7: Stop before publication**

Report local `staging` commit SHAs, test evidence, warnings, and any unverified provider/runtime layer. Do not push, deploy, or fast-forward `main` until explicitly requested.
