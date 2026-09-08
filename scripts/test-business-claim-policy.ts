import {
  decideClaimResearch,
  hashClaimContact,
  maskClaimContact,
  normalizeClaimContact,
  type ClaimResearchResult,
} from '../src/lib/business-claim-policy';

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

const highCited: ClaimResearchResult = {
  confidence: 'high',
  conflicts: [],
  contacts: [{
    type: 'email',
    value: 'office@example.com',
    sourceType: 'website',
    sourceUrl: 'https://example.com/contact',
    official: true,
    active: true,
  }],
};
const mediumCited: ClaimResearchResult = { ...highCited, confidence: 'medium' };
const directoryOnly: ClaimResearchResult = {
  ...highCited,
  contacts: [{ ...highCited.contacts[0], sourceType: 'directory' }],
};
const inactiveSocial: ClaimResearchResult = {
  ...highCited,
  contacts: [{ ...highCited.contacts[0], sourceType: 'facebook', active: false }],
};
const conflicting: ClaimResearchResult = { ...highCited, conflicts: ['Conflicting phone numbers'] };
const citations = [{ url: 'https://example.com/about' }];

check(maskClaimContact('email', 'office@example.com') === 'o***e@example.com', 'masks email');
check(maskClaimContact('phone', '+19205551234') === '(***) ***-1234', 'masks phone');
check(normalizeClaimContact('phone', '(920) 555-1234') === '+19205551234', 'normalizes US phone');
check(normalizeClaimContact('email', ' Office@Example.COM ') === 'office@example.com', 'normalizes email');
check(
  hashClaimContact('office@example.com', 'claim-secret') === '49e51e2bcda73199220210d825efe824aea75d841798e83a300358e604bdf751',
  'hashes contact with SHA-256 HMAC',
);
try {
  hashClaimContact('office@example.com', '');
  check(false, 'rejects an empty hash secret');
} catch {
  check(true, 'rejects an empty hash secret');
}
check(decideClaimResearch(highCited, citations).status === 'challenge_pending', 'high cited official contact is eligible');
check(decideClaimResearch(mediumCited, citations).status === 'needs_review', 'medium confidence escalates');
check(decideClaimResearch(highCited, []).status === 'needs_review', 'missing grounding citations escalates');
check(decideClaimResearch(directoryOnly, citations).status === 'needs_review', 'directory contact escalates');
check(decideClaimResearch(inactiveSocial, citations).status === 'needs_review', 'inactive social contact escalates');
check(decideClaimResearch(conflicting, citations).status === 'needs_review', 'conflicting contacts escalate');
check(
  decideClaimResearch(highCited, [{ url: 'http://example.com/about' }]).status === 'needs_review',
  'non-HTTPS grounding citation escalates',
);
check(
  decideClaimResearch(highCited, [{ url: 'https://user:password@example.com/about' }]).status === 'needs_review',
  'credentialed grounding citation escalates',
);
check(
  decideClaimResearch(
    { ...highCited, contacts: [{ ...highCited.contacts[0], sourceUrl: 'https://127.0.0.1/contact' }] },
    [{ url: 'https://127.0.0.1/about' }],
  ).status === 'needs_review',
  'IP-literal evidence source escalates',
);
check(
  decideClaimResearch(
    { ...highCited, contacts: [{ ...highCited.contacts[0], sourceUrl: 'https://[::1]/contact' }] },
    [{ url: 'https://[::1]/about' }],
  ).status === 'needs_review',
  'IPv6-literal evidence source escalates',
);

console.log(`\n=== CLAIM POLICY: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
