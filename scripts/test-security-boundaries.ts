// Regression checks for identity, quote, PII, and review trust boundaries.
import * as policy from '../src/lib/access-control';
import { sanitizeReview } from '../src/lib/fraud-detection';
import { decideClaimResearch, type ClaimResearchResult } from '../src/lib/business-claim-policy';

let pass = 0;
let fail = 0;

function check(condition: boolean, message: string) {
  if (condition) {
    pass++;
    console.log(`  PASS  ${message}`);
  } else {
    fail++;
    console.log(`  FAIL  ${message}`);
  }
}

const consumer = { accountId: 'acct_consumer', role: 'consumer' as const, listingId: null, verificationStatus: 'verified' as const };
const selectedBusiness = { accountId: 'acct_business', role: 'business' as const, listingId: 'contractor_a', verificationStatus: 'verified' as const };
const unverifiedBusiness = { ...selectedBusiness, accountId: 'acct_unverified', verificationStatus: 'unverified' as const };
const unrelatedBusiness = { accountId: 'acct_intruder', role: 'business' as const, listingId: 'contractor_z', verificationStatus: 'verified' as const };
const quote = {
  consumerId: consumer.accountId,
  businessIds: ['contractor_a', 'contractor_b'],
  hiredContractorId: 'contractor_a',
  businessCompletedAt: '2026-08-29T12:00:00.000Z',
};

check(
  policy.publicRegistrationListingId('business', 'contractor_a') === null,
  'public registration cannot attach a business listing',
);
const syntheticResearch: ClaimResearchResult = {
  confidence: 'high', conflicts: [], contacts: [{ type: 'email', value: 'fixture@example.test',
    sourceType: 'website', sourceUrl: 'https://official.example.test/contact', official: true }],
};
check(decideClaimResearch(syntheticResearch, []).status === 'needs_review', 'ownership claim cannot advance from model-only evidence');
check(decideClaimResearch({ ...syntheticResearch, destination: 'claimant@example.test' } as ClaimResearchResult, []).status === 'needs_review',
  'claimant destination injection cannot replace grounded evidence');
check(decideClaimResearch({ ...syntheticResearch, confidence: 'medium' }, [{ url: 'https://official.example.test/contact' }]).status === 'needs_review',
  'grounded but uncertain ownership remains under review');
check(policy.quoteActor(consumer, quote)?.kind === 'consumer', 'quote owner can access the thread');
check(
  policy.quoteActor(selectedBusiness, quote)?.contractorId === 'contractor_a',
  'selected linked business can access the thread',
);
check(policy.quoteActor(unverifiedBusiness, quote) === null, 'unverified listing claim cannot access the thread');
check(policy.quoteActor({ ...selectedBusiness, listingId: null }, quote) === null, 'verified status without listing linkage grants no quote access');
check(policy.quoteActor(unrelatedBusiness, quote) === null, 'unrelated business cannot access the thread');
check(policy.canReleasePiiTo(quote, 'contractor_a'), 'PII can be released to a selected business');
check(!policy.canReleasePiiTo(quote, 'contractor_z'), 'PII cannot be released to an unselected business');
check(
  policy.canSubmitVerifiedReview(consumer, quote, 'contractor_a'),
  'consumer can review the hired business after business completion confirmation',
);
check(
  !policy.canSubmitVerifiedReview(consumer, { ...quote, businessCompletedAt: null }, 'contractor_a'),
  'review is blocked until the business confirms completion',
);
check(
  !policy.canSubmitVerifiedReview(consumer, quote, 'contractor_b'),
  'consumer cannot review a selected but unhired business',
);
check(
  !policy.canSubmitVerifiedReview(unrelatedBusiness, quote, 'contractor_a'),
  'business accounts cannot submit customer reviews',
);
const publicReview = sanitizeReview({
  id: 'review_1',
  quoteRequestId: 'quote_private',
  contractorId: 'contractor_a',
  authorName: 'Customer',
  rating: 5,
  comment: 'Completed work',
  date: '2026-08-29',
  source: 'in-app',
});
check(!('quoteRequestId' in publicReview), 'public reviews do not expose transaction identifiers');

console.log(`\n=== SECURITY BOUNDARIES: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
