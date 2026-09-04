# Business Ownership Claim Verification Design

**Date:** 2026-09-04  
**Status:** Approved design; implementation not started  
**Target branch:** `staging`

## Objective

Allow a signed-in business account to claim one contractor listing without trusting claimant-supplied ownership assertions. Gemini performs the first research pass using grounded web search. A claim is activated automatically only when the research result is high confidence and the claimant completes a code challenge sent to an independently discovered, public business contact. Anything uncertain or conflicting is sent to an administrator queue.

This workflow verifies control of a public business contact associated with a listing. It does not claim to establish legal beneficial ownership beyond the available evidence.

## Existing behavior and constraints

- Public registration deliberately ignores a client-provided `listingId`; new business accounts have no linked listing and remain unverified.
- Contractor verification currently establishes that a listing is real, local, and predates the storm. It does not verify that an account controls the listing.
- Business quote access requires both a linked listing and a verified account.
- The application uses Next.js 16 App Router route handlers, PostgreSQL, signed account-session cookies, and a provider-neutral LLM client with Gemini grounded search.
- There is no current email or SMS delivery integration.
- Development and testing happen on `staging`. Promotion to `main` requires separate authorization after verification.

## Trust model

Automatic activation requires two independent gates:

1. **Association gate:** grounded research establishes with high confidence that an eligible public email address or phone number belongs to the claimed business listing.
2. **Control gate:** the signed-in claimant receives and correctly returns a code sent to that independently discovered destination.

AI output alone never activates a claim. A code sent to claimant-supplied contact information never activates a claim. If either gate is incomplete, contradictory, or unavailable, the claim fails closed into administrator review.

Successful verification means “this account demonstrated control of a public contact associated with this business.” The user interface and audit records must not describe it as government-certified legal ownership.

## Eligibility of evidence and contacts

### Eligible sources

- The business’s official website.
- An active official Facebook or Instagram business profile.
- Applicable government registration or professional-license records.
- Other authoritative records may support identity, but may not provide a challenge destination unless the contact is clearly public and business-controlled.

### Source rules

- Every fact used for automatic approval must include a source URL returned by Gemini grounding metadata, not merely a URL written in model-generated JSON.
- The source must match the listing’s name, service area or address, and other available identifiers.
- Website contacts are eligible when the contact appears on the official business domain or a page that the official domain identifies as its contact destination.
- Social contacts are eligible only when the profile is specific to the business, shows current activity, and matches the listing through consistent identifying details. Ambiguous, abandoned, generic, fan, directory, or impersonation-prone pages require administrator review.
- Search-result snippets, scraped directories, lead-generation sites, review sites, and claimant-entered destinations are not sufficient challenge sources.
- A contact mismatch across credible sources is a conflict and requires administrator review.

### Contact handling

- Normalize email addresses and US phone numbers before comparison, deduplication, and delivery.
- Store the exact destination only in private claim evidence. Never return it from a public or claimant-facing API.
- Show claimants masked destinations only, such as a partially hidden mailbox or final phone digits.
- Store a keyed hash of the normalized destination for duplicate and conflict checks.
- Do not log verification codes, raw provider credentials, or full destinations.

## Claim lifecycle

The canonical claim states are:

- `pending_research`: claim created and awaiting AI research.
- `researching`: grounded research is in progress.
- `challenge_pending`: high-confidence research found at least one eligible contact.
- `needs_review`: a human decision or correction is required.
- `verified`: both gates passed and the account-to-listing link was activated.
- `rejected`: an administrator rejected the claim.
- `failed`: a retryable system or provider failure occurred.

State transitions are server-controlled. Clients cannot set status, confidence, evidence, listing linkage, or account verification fields.

### Submission

1. A signed-in business account searches existing contractor listings and submits one listing ID.
2. The server verifies the account is a business account, has no verified listing, and has no other active claim.
3. If the listing already has a verified owner account or an active competing claim, create or move the claim to `needs_review` without exposing the other account’s identity.
4. Otherwise create a `pending_research` claim and start the grounded research pass.

### AI research

Gemini receives the listing’s stored name, location, website, phone, email, and official social URLs. It searches for:

- The official website and active official social profiles.
- Public business email addresses and phone numbers on eligible sources.
- Public owner, officer, or business identity evidence.
- Conflicting names, locations, ownership structures, parent companies, or contact details.

The structured result contains a confidence classification, factual summary, eligible contact candidates, conflicts, questions for an administrator, the model identifier, and grounding citations. Application code validates shapes, contact formats, URLs, and citations before using the result.

Only `high` confidence with at least one eligible, source-linked contact proceeds to `challenge_pending`. All other completed research moves to `needs_review`. LLM errors, timeouts, invalid JSON, missing grounding metadata, or unavailable configuration move to `failed` with a safe retryable reason.

### Challenge delivery

- The claimant chooses one masked eligible destination.
- Email codes are generated by the application and delivered through Resend.
- SMS codes are created and checked through Telnyx Verify.
- A challenge has a short expiration, bounded attempts, resend throttling, and per-account, per-claim, per-destination, and per-IP rate limits.
- Provider responses are mapped to internal delivery states; raw provider errors and credentials are not returned to the browser.
- Missing Resend or Telnyx configuration disables that channel and sends a channel-dependent claim to `needs_review` rather than bypassing verification.

### Automatic activation

After a valid code, one database transaction must:

1. Lock the account, claim, and listing-ownership target.
2. Reconfirm the claim is still `challenge_pending`, the account still owns the claim, and no other account has verified control of the listing.
3. Set the account’s `listing_id` to the claimed contractor.
4. Set the account’s `verification_status` to `verified`.
5. Set the claim to `verified`, recording the verification time, method, evidence snapshot, and `decision_actor = 'automatic'`.
6. Write an immutable audit event.

Any race or changed precondition rolls back activation and moves the claim to `needs_review`.

## Data model

### `business_ownership_claims`

- `id`
- `account_id` foreign key to `accounts`
- `contractor_id` foreign key to `contractors`
- `status`
- `ai_confidence`
- `ai_summary`
- `ai_model`
- `ai_questions` JSON
- `selected_evidence_id`
- `decision_actor` (`automatic` or `admin`)
- `decision_note`
- `reviewed_by`
- `research_started_at`, `research_completed_at`
- `verified_at`, `rejected_at`
- `created_at`, `updated_at`

### `business_claim_evidence`

- `id`
- `claim_id` foreign key
- `source_type` (`website`, `facebook`, `instagram`, `government`, `other_authoritative`)
- `source_url`
- `source_title`
- `contact_type` (`email` or `phone`), nullable for non-contact evidence
- `contact_value`, private
- `contact_hash`, keyed
- `contact_masked`
- `is_eligible`
- `eligibility_reason`
- `observed_at`
- `created_at`

### `business_claim_challenges`

- `id`
- `claim_id` and `evidence_id` foreign keys
- `channel` (`email` or `sms`)
- `provider` (`resend` or `telnyx`)
- `provider_reference`, nullable
- `code_hash`, nullable and used only for application-generated email codes
- `status` (`pending`, `sent`, `verified`, `expired`, `failed`, `attempts_exceeded`)
- `attempt_count`
- `expires_at`, `sent_at`, `verified_at`, `created_at`

### `business_claim_audit_events`

- `id`
- `claim_id`
- `actor_type` (`account`, `automatic`, `admin`, `system`)
- `actor_id`, nullable
- `event_type`
- `safe_details` JSON without raw contacts, codes, secrets, or unfiltered provider responses
- `created_at`

### Database invariants

- A partial unique index prevents more than one verified account from linking to the same listing.
- A business account cannot have more than one active claim.
- Evidence and challenge rows are deleted with their claim only through an explicit retention/deletion workflow; audit requirements must be considered before destructive deletion.
- Foreign keys and status checks prevent orphaned or invalid state.

## Server modules and provider boundaries

- `src/lib/business-claims.ts`: persistence, state transitions, transactional activation, and authorization-safe projections.
- `src/lib/business-claim-research.ts`: prompt construction, grounded-result validation, citation matching, and conservative decision logic.
- `src/lib/verification-delivery.ts`: channel-neutral send/check interface.
- `src/lib/resend-verification.ts`: application-generated email-code delivery through Resend’s HTTPS API.
- `src/lib/telnyx-verification.ts`: Telnyx Verify SMS start/check calls.

Provider clients accept dependency injection for deterministic tests. Production calls use bounded timeouts and redact sensitive values from errors.

Required environment variables:

- `GEMINI_API_KEY`
- `GEMINI_CLAIM_MODEL` with a documented default
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`
- `TELNYX_API_KEY`
- `TELNYX_VERIFY_PROFILE_ID`
- `CLAIM_CONTACT_HASH_SECRET`

Missing variables must produce an explicit disabled-channel or retryable configuration result, never automatic approval.

## API surface

All account routes derive the actor from the signed `account_session` cookie and require the business role.

- `POST /api/business-claims`: submit a listing claim.
- `GET /api/business-claims/current`: return the claimant-safe current state, masked contacts, and next allowed actions.
- `POST /api/business-claims/current/research`: start or retry research when permitted.
- `POST /api/business-claims/current/challenge`: send a challenge to an eligible evidence record owned by the current claim.
- `POST /api/business-claims/current/confirm`: validate the code and attempt transactional activation.

Administrator routes require the existing administrator session:

- `GET /api/admin/business-claims`: list/filter review claims with evidence and audit summaries.
- `GET /api/admin/business-claims/[id]`: return one complete private review record.
- `POST /api/admin/business-claims/[id]/research`: rescan.
- `PATCH /api/admin/business-claims/[id]`: approve or reject with a required decision note.

Mutating routes are non-cacheable and rate-limited. Route handlers validate bodies server-side and return generic authorization/provider errors to claimant clients.

## User interface

### Business account

The business account page adds a “Claim your business” flow:

1. Search and select a listing.
2. Review the selected listing and submit the claim.
3. Show research progress without inventing completion estimates.
4. Display eligible contacts in masked form.
5. Send and enter a verification code.
6. Show `Verified`, `Administrator review needed`, or a safe retry state.

The claimant never sees research about another claimant, raw contacts not selected for display, internal risk signals, or administrator-only notes.

### Administrator

The protected administrator area adds an “Ownership claims” queue. Each claim shows:

- Claimant account and requested listing.
- AI confidence, summary, model, and timestamps.
- Clickable cited sources and evidence eligibility decisions.
- Masked delivery destination and provider delivery state.
- Conflicts and concrete questions raised by the research pass.
- Audit timeline.
- Rescan, approve, and reject actions.

Administrator approval runs the same transactional uniqueness checks as automatic activation. A required note records why the evidence was sufficient or why the claim was rejected.

## Security and abuse controls

- Fail closed on missing citations, uncertain source ownership, invalid contact formats, provider failures, and concurrent claims.
- Never accept a destination from the challenge request; it must reference an eligible evidence row belonging to the current claim.
- Prevent IDOR by checking claim ownership on every claimant route and administrator authentication on every review route.
- Apply rate limits before AI and provider calls to control cost and abuse.
- Use constant-time comparison for application-generated email code hashes.
- Invalidate older open challenges when a new challenge is sent.
- Do not expose whether a listing is controlled by a particular person or email address.
- Escape all evidence text and treat AI/provider output as untrusted data.
- Keep marketing consent separate; verification delivery cannot enroll recipients in marketing.

## Privacy and retention

- Update the privacy page to describe ownership-claim research, public-source evidence, Resend/Telnyx delivery, retention, and administrator review.
- Public-source contacts remain private within the claim workflow except where the listing already displays them publicly.
- Initial release behavior is explicit: do not automatically purge claim or audit records. The privacy page must disclose that records are retained for verification security and dispute handling until an administrator processes an authorized deletion request or a later written retention policy replaces this rule.
- Provide an administrator-supported deletion path that preserves only records required for security, dispute, or legal purposes.

## Testing strategy

Implementation follows red-green-refactor with deterministic fake research and provider adapters.

### Decision tests

- High-confidence, cited official-source contact becomes challenge-eligible.
- Medium/low confidence goes to `needs_review`.
- Missing grounding citations, mismatched citations, directory-only evidence, invalid contacts, or conflicts cannot become challenge-eligible.
- Website and active official social sources are accepted; ambiguous social profiles are escalated.

### Authorization and state tests

- Consumers cannot create claims.
- A business cannot access or mutate another account’s claim.
- Clients cannot inject listing links, verification status, evidence, destinations, or approval decisions.
- Only eligible state transitions succeed.
- Duplicate and racing claims cannot create two verified owners.

### Delivery tests

- Resend and Telnyx receive only the server-selected destination.
- Correct, incorrect, expired, replayed, and attempts-exceeded codes behave safely.
- Missing configuration, timeout, rejection, and malformed provider responses fail closed.
- Masking never reveals the full destination.

### Integration and UI tests

- A high-confidence research result plus a valid email or SMS code activates the account and listing atomically.
- Every uncertain path appears in the administrator queue with evidence and questions.
- Administrator approval and rejection enforce authorization, uniqueness, notes, and audit events.
- Existing registration, quote authorization, PII release, and verified-review security tests remain green.
- Full lint, TypeScript/build, migration, and relevant browser-flow checks pass on `staging` before promotion is considered.

## Deployment and operational prerequisites

Before staging runtime verification:

1. Verify a sending domain in Resend and configure a reply-capable `RESEND_FROM_EMAIL`.
2. Create a Telnyx Verify profile for the application and configure permitted destinations and message template.
3. Configure Gemini, Resend, Telnyx, and contact-hash secrets in the staging environment.
4. Apply the database migration to staging.
5. Exercise email and SMS using authorized test destinations and verify logs redact private values.
6. Review provider delivery/failure metrics and AI/provider cost before enabling production.

No provider credentials, real verification destinations, or fabricated research evidence belong in source control or fixtures.

## Acceptance criteria

The feature is ready for promotion review when:

- A business can claim a listing and see only its own claimant-safe state.
- AI research records grounded citations and never auto-approves by itself.
- An eligible website or active official-social contact can receive a Resend email or Telnyx SMS code.
- A valid challenge plus high-confidence evidence activates exactly one account for exactly one listing.
- Every uncertainty or conflict reaches the administrator queue with sources and actionable questions.
- Provider and configuration failures fail closed without losing the claim.
- Audit history identifies the decision path without storing codes or exposing full destinations in logs/UI.
- Existing security boundaries and the new ownership-claim test suite pass on `staging`.

## External references used for this design

- Resend REST API: `https://resend.com/docs/api-reference/introduction`
- Resend sending-domain requirements: `https://resend.com/docs/knowledge-base/how-do-I-create-an-email-address-or-sender-in-resend`
- Telnyx Verify quickstart: `https://developers.telnyx.com/docs/identity/verify/quickstart`
- Gemini grounding with Google Search: `https://ai.google.dev/gemini-api/docs/google-search`
- Next.js 16 route handlers and authentication guidance from the repository’s installed `node_modules/next/dist/docs/` documentation.
