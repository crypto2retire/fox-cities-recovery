import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eligibleProvider, parsePolicy, parseProviderEvidence, type ProviderEvidence } from '../src/lib/provider-eligibility';

const now = new Date('2026-09-20T12:00:00Z');
const policy = {enabled:true, minimumRating:4.5, minimumCount:10, freshnessDays:180};
const local: ProviderEvidence = {
  id:'synthetic-local', ownership:'locally-owned', zips:['54911'],
  ownershipEvidenceUrl:'https://example.com/about', ownershipCheckedAt:'2026-09-01',
  coverageCheckedAt:'2026-09-01', rating:4.8, reviewCount:25,
  reviewCheckedAt:'2026-09-01', reviewSource:'synthetic', reviewSourceUrl:'https://example.com/reviews',
};
test('only independently owned businesses with current coverage and sourced reviews qualify', () => {
  assert.equal(eligibleProvider(local,'54911',now,policy).eligible,true);
  for (const patch of [
    {ownership:'unknown'}, {ownership:'corporate'}, {zips:['10001']},
    {reviewCheckedAt:'2020-01-01'}, {ownershipCheckedAt:null}, {coverageCheckedAt:null},
    {reviewSourceUrl:null}, {reviewSource:null}, {rating:4.4}, {reviewCount:9},
    {reviewCheckedAt:'2027-01-01'}, {ownershipEvidenceUrl:'javascript:alert(1)'},
  ]) assert.equal(eligibleProvider({...local,...patch} as ProviderEvidence,'54911',now,policy).eligible,false,JSON.stringify(patch));
  assert.equal(eligibleProvider(local,'54911',now,{...policy,enabled:false}).eligible,false);
});
test('policy refuses invalid thresholds rather than promoting a provider', () => {
  for (const patch of [{minimumRating:6},{minimumCount:0},{freshnessDays:731},{enabled:'yes'}]) {
    assert.throws(() => parsePolicy({...policy,...patch}));
  }
  assert.deepEqual(parsePolicy(policy),policy);
});
test('admin evidence rejects unsafe URLs, duplicate ZIPs and impossible review values', () => {
  assert.deepEqual(parseProviderEvidence(local),local);
  for (const patch of [{zips:['54911','54911']},{zips:['5491']},{rating:5.1},
    {reviewSourceUrl:'http://example.com'}, {ownershipEvidenceUrl:'https://user:pass@example.com'},
    {reviewCheckedAt:'not-a-date'}, {reviewCount:1.5}]) {
    assert.throws(() => parseProviderEvidence({...local,...patch}));
  }
});
