import assert from 'node:assert/strict';
import { estimateHub } from '../src/lib/specialty-estimator-client';

const originalFetch = global.fetch;
const originalOrigin = process.env.SPECIALTY_ESTIMATOR_ORIGIN;
const originalKey = process.env.SPECIALTY_ESTIMATOR_SERVICE_KEY;
const originalHub = process.env.BUSINESS_HUB_ORIGIN;
const originalHubKey = process.env.SPECIALTY_HUB_SERVICE_KEY;
async function main() {
try {
  process.env.SPECIALTY_ESTIMATOR_ORIGIN = 'https://estimator.example.com';
  process.env.SPECIALTY_ESTIMATOR_SERVICE_KEY = 'e'.repeat(40);
  process.env.BUSINESS_HUB_ORIGIN = 'https://hub.example.com';
  process.env.SPECIALTY_HUB_SERVICE_KEY = 'h'.repeat(40);
  let requested = '';
  global.fetch = async (input, init) => {
    requested = String(input);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + 'e'.repeat(40));
    return Response.json({ revision: 'catalog-test', items: [] });
  };
  const result = await estimateHub('catalog');
  assert.equal(requested, 'https://estimator.example.com/api/specialty/catalog');
  assert.deepEqual(result, { revision: 'catalog-test', items: [] });
  console.log('Separate estimator routing passed');
} finally {
  global.fetch = originalFetch;
  for (const [name, value] of ([
    ['SPECIALTY_ESTIMATOR_ORIGIN', originalOrigin],
    ['SPECIALTY_ESTIMATOR_SERVICE_KEY', originalKey],
    ['BUSINESS_HUB_ORIGIN', originalHub],
    ['SPECIALTY_HUB_SERVICE_KEY', originalHubKey],
  ] as [string, string | undefined][])) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
}
main().catch(error => { console.error(error); process.exitCode = 1; });
