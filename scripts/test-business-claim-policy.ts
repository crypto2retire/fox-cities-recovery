import {
  decideClaimResearch,
  hashClaimContact,
  maskClaimContact,
  normalizeClaimContact,
  type ClaimResearchResult,
} from '../src/lib/business-claim-policy';
import { mock } from 'node:test';
import { researchBusinessClaim } from '../src/lib/business-claim-research';
import { chat, chatJson, parseChatJson, type ChatOptions, type ChatResult } from '../src/lib/llm';
import type { Contractor } from '../src/lib/types';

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

async function testGroundedResearch() {
  // Fictional fixtures: no provider calls or real business evidence.
  const contractor: Contractor = {
    id: 'claim-research-fixture', name: 'Example Roofing', category: 'roofing',
    phone: '', address: '', city: 'Testville', website: 'https://example.com',
    yearEstablished: null, verified: false, description: '', services: [],
    insuranceVerified: false, rating: null, reviewCount: null, ownershipType: 'unknown',
  };
  const highCitedResearch = { ...highCited, questions: [] };
  const grounded = (value: unknown): ChatResult => ({
    text: JSON.stringify(value),
    citations: [{ url: 'https://example.com/contact', title: 'Contact' }],
    toolCalls: [],
  });
  let request: ChatOptions | undefined;
  const decision = await researchBusinessClaim(contractor, async (options) => {
    request = options;
    return grounded(highCitedResearch);
  });
  check(decision.status === 'challenge_pending', 'grounded high-confidence result advances');
  check(request?.useSearch === true && request.json === true && request.temperature === 0,
    'research requests deterministic JSON with Google Search grounding');
  check(request?.model === (process.env.GEMINI_CLAIM_MODEL || process.env.GEMINI_SCAN_MODEL || 'gemini-3.5-flash-lite'),
    'research uses the claim or scan model override');

  const parsed = parseChatJson<{ confidence: string }>({
    ...grounded(highCitedResearch), text: 'Answer:\n```json\n' + JSON.stringify(highCitedResearch) + '\n```',
  });
  check(parsed.value.confidence === 'high' && parsed.citations[0]?.url === 'https://example.com/contact',
    'JSON parsing preserves provider grounding metadata');
  check(parseChatJson({ text: '{}', toolCalls: [] }).citations.length === 0,
    'JSON parsing defaults absent grounding metadata to empty');

  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalKey = process.env.GEMINI_API_KEY;
  try {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'fake-test-key';
    globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{
      content: { parts: [{ text: '```json\n{"exists":true}\n```' }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.com/contact', title: 'Contact' } }] },
    }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    const options: ChatOptions = { messages: [{ role: 'user', content: 'Fictional fixture' }], useSearch: true };
    check((await chatJson<{ exists: boolean }>(options)).exists === true,
      'existing chatJson callers still receive only the parsed value');
    check(parseChatJson(await chat(options)).citations[0]?.url === 'https://example.com/contact',
      'provider grounding chunks survive chat and JSON parsing');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }

  const malformedResults: [string, unknown][] = [
    ['null result', null], ['array result', []],
    ['missing confidence', { ...highCitedResearch, confidence: undefined }],
    ['unsupported confidence', { ...highCitedResearch, confidence: 'certain' }],
    ['missing conflicts', { ...highCitedResearch, conflicts: undefined }],
    ['non-string conflict', { ...highCitedResearch, conflicts: [false] }],
    ['missing questions', { ...highCitedResearch, questions: undefined }],
    ['non-string question', { ...highCitedResearch, questions: [5] }],
    ['missing contacts', { ...highCitedResearch, contacts: undefined }],
    ['null contact', { ...highCitedResearch, contacts: [null] }],
  ];
  for (const [field, value] of Object.entries({
    type: 'fax', value: 'not-an-email', sourceType: 'directory', sourceUrl: 'not a URL',
    official: 'true', active: 'true',
  })) {
    malformedResults.push([`invalid contact ${field}`, {
      ...highCitedResearch, contacts: [{ ...highCited.contacts[0], [field]: value }],
    }]);
  }
  for (const [label, result] of malformedResults) {
    check((await researchBusinessClaim(contractor, async () => grounded(result))).status === 'needs_review',
      `${label} maps to review`);
  }
  for (const [label, result] of [
    ['low confidence', { ...highCitedResearch, confidence: 'low' }],
    ['conflicting evidence', { ...highCitedResearch, conflicts: ['Business identity differs'] }],
    ['unresolved question', { ...highCitedResearch, questions: ['Which location owns this page?'] }],
    ['empty contacts', { ...highCitedResearch, contacts: [] }],
  ] as const) {
    check((await researchBusinessClaim(contractor, async () => grounded(result))).status === 'needs_review',
      `${label} maps to review`);
  }
  const invalidEnvelopes: [string, ChatResult][] = [
    ['invalid JSON', { ...grounded(highCitedResearch), text: '{invalid}' }],
    ['missing citations', { ...grounded(highCitedResearch), citations: undefined }],
    ['empty citations', { ...grounded(highCitedResearch), citations: [] }],
    ['uncited source', { ...grounded(highCitedResearch), citations: [{ url: 'https://other.example/contact', title: 'Other' }] }],
    ['malformed citation', { ...grounded(highCitedResearch), citations: [{ url: 'invalid', title: 'Contact' }] }],
    ['forged JSON citations', { text: JSON.stringify({ ...highCitedResearch, citations: grounded(highCitedResearch).citations }), toolCalls: [] }],
  ];
  for (const [label, envelope] of invalidEnvelopes) {
    check((await researchBusinessClaim(contractor, async () => envelope)).status === 'needs_review',
      `${label} maps to review`);
  }
  check((await researchBusinessClaim(contractor, async () => { throw new Error('Provider unavailable'); })).status === 'needs_review',
    'provider error maps to review');
  check((await researchBusinessClaim(contractor, async () => { throw new DOMException('Timed out', 'TimeoutError'); })).status === 'needs_review',
    'provider timeout maps to review');

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let finished = false;
    const pending = researchBusinessClaim(contractor, async () => new Promise<ChatResult>(() => {}))
      .then((result) => { finished = true; return result; });
    mock.timers.tick(59_999);
    await Promise.resolve();
    check(!finished, 'pending research remains open before the deadline');
    mock.timers.tick(1);
    check((await pending).status === 'needs_review', 'hung research maps to review at the 60-second deadline');
  } finally {
    mock.timers.reset();
  }
}

testGroundedResearch().then(() => {
  console.log(`\n=== CLAIM POLICY: ${pass} passed, ${fail} failed ===`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
