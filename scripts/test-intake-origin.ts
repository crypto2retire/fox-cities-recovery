import assert from 'node:assert/strict';
import { POST } from '../src/app/api/intake/confirm/route';

async function main() {
process.env.MARKETPLACE_PUBLIC_ORIGIN = 'https://marketplace.example';
// Railway exposes HTTPS while Next sees its internal HTTP bind address.
const same = await POST(new Request('http://0.0.0.0:3000/api/intake/confirm', {
  method: 'POST', headers: { origin: 'https://marketplace.example' }, body: '{}',
}));
assert.equal(same.status, 401, 'same-site request reaches authentication without a session');
for (const origin of ['https://evil.example', 'http://0.0.0.0:3000', 'null', '']) {
  const response = await POST(new Request('http://0.0.0.0:3000/api/intake/confirm', {
    method: 'POST', headers: { origin, host: 'evil.example' }, body: '{}',
  }));
  assert.equal(response.status, 403);
}
console.log('PASS: intake confirmation accepts configured public origin and rejects foreign origins');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
