import assert from 'node:assert/strict';
import { claimPanelState, canLoadAccountQuotes } from '../src/components/BusinessClaimPanel';
import type { BusinessClaimStatus, ClaimantSafeClaim } from '../src/lib/types';
import { claimQueueLabel } from '../src/app/admin/(protected)/business-claims/page';

assert.equal(claimQueueLabel('needs_review'), 'Administrator review needed');
assert.equal(claimQueueLabel('failed'), 'Research or delivery failed');
assert.equal(claimQueueLabel('challenge_pending'), 'Waiting for contact verification');
assert.equal(claimQueueLabel('verified'), 'Verified');
assert.equal(claimQueueLabel('rejected'), 'Rejected');

// Synthetic state fixtures only; no provider requests or persisted records.
function claim(status: BusinessClaimStatus): ClaimantSafeClaim {
  return { id: 'test-claim', contractorId: 'test-listing', contractorName: 'Test listing',
    status, evidence: [], safeMessage: null, createdAt: '', updatedAt: '' };
}

assert.equal(claimPanelState(null).canSelectListing, true);
assert.equal(claimPanelState(null).canResearch, false);
assert.match(claimPanelState(null).title, /claim your business/i);
for (const status of ['pending_research', 'researching', 'challenge_pending', 'needs_review', 'verified', 'rejected', 'failed'] as const) {
  const state = claimPanelState(claim(status));
  assert.equal(state.canSelectListing, false, `${status} must not start a duplicate claim`);
  assert.equal(state.canResearch, status === 'pending_research', `${status} respects claimant research permissions`);
  assert.equal(state.canSendCode, false, `${status} without eligible contacts cannot send a code`);
  assert.equal(state.verified, status === 'verified', `${status} does not imply activation`);
}
assert.match(claimPanelState(claim('researching')).message, /research/i);
assert.match(claimPanelState(claim('needs_review')).message, /administrator/i);
assert.match(claimPanelState(claim('failed')).message, /administrator/i);
assert.match(claimPanelState(claim('rejected')).title, /rejected/i);
assert.match(claimPanelState(claim('verified')).title, /verified/i);

const challenge = claim('challenge_pending');
challenge.evidence = [
  { id: 'eligible', claimId: challenge.id, sourceType: 'website', sourceUrl: 'https://example.test', sourceTitle: 'Test source',
    contactType: 'email', contactMasked: 't***@e***.test', isEligible: true, eligibilityReason: '', observedAt: '' },
  { id: 'ineligible', claimId: challenge.id, sourceType: 'website', sourceUrl: 'https://example.test', sourceTitle: 'Test source',
    contactType: 'phone', contactMasked: '***1234', isEligible: false, eligibilityReason: '', observedAt: '' },
  { id: 'missing-mask', claimId: challenge.id, sourceType: 'website', sourceUrl: 'https://example.test', sourceTitle: 'Test source',
    contactType: 'phone', contactMasked: null, isEligible: true, eligibilityReason: '', observedAt: '' },
];
assert.equal(claimPanelState(challenge).canSendCode, true);
assert.deepEqual(claimPanelState(challenge).contacts.map((contact) => contact.id), ['eligible']);
assert.deepEqual(claimPanelState({ ...challenge, status: 'needs_review' }).contacts, []);

assert.equal(canLoadAccountQuotes(null), false);
assert.equal(canLoadAccountQuotes({ role: 'consumer', listingId: null, verificationStatus: 'unverified' }), true);
assert.equal(canLoadAccountQuotes({ role: 'business', listingId: 'test-listing', verificationStatus: 'unverified' }), false);
assert.equal(canLoadAccountQuotes({ role: 'business', listingId: null, verificationStatus: 'verified' }), false);
assert.equal(canLoadAccountQuotes({ role: 'business', listingId: 'test-listing', verificationStatus: 'verified' }), true);
console.log('Admin queue labels, claimant state, eligible contact filtering, and account quote gating tests passed.');
