import assert from 'node:assert/strict';
import test from 'node:test';
import * as access from '../src/lib/access-control';

test('online booking is limited to the customer or verified hired business with released details', () => {
  const canBook = Reflect.get(access, 'canBookQuote') as ((account: unknown, quote: unknown) => boolean) | undefined;
  assert.equal(typeof canBook, 'function', 'a booking authorization policy must exist');
  const quote = { consumerId: 'customer', businessIds: ['chosen', 'other'], hiredContractorId: 'chosen', releasedTo: ['chosen'], status: 'hired' };
  const customer = { accountId: 'customer', role: 'consumer', listingId: null, verificationStatus: 'unverified' };
  const business = { accountId: 'owner', role: 'business', listingId: 'chosen', verificationStatus: 'verified' };
  assert.equal(canBook!(customer, quote), true);
  assert.equal(canBook!(business, quote), true);
  assert.equal(canBook!({ ...customer, accountId: 'stranger' }, quote), false);
  assert.equal(canBook!({ ...business, listingId: 'other' }, quote), false);
  assert.equal(canBook!({ ...business, verificationStatus: 'unverified' }, quote), false);
  assert.equal(canBook!(business, { ...quote, releasedTo: [] }), false);
  assert.equal(canBook!(customer, { ...quote, hiredContractorId: null }), false);
});
