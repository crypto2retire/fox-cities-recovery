// Run with tsx against a migrated, disposable local database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getPool } from '../src/lib/db';
import { addContractor } from '../src/lib/data-store';
import { scanAndIngestMarket } from '../src/lib/market-scan';
import type { Contractor } from '../src/lib/types';
import { duplicateReason } from '../src/lib/listing-identity.mjs';
import { NextRequest } from 'next/server';

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  assert(['127.0.0.1', 'localhost'].includes(url.hostname), 'Local test database required');
  const key = randomUUID();
  const pool = getPool();
  const base: Contractor = {
    id: key, name: 'C.R. Fochs ' + key + ' Electrical Contractors LLC',
    phone: '(920) 555-0198', website: 'https://www.' + key + '.example/services',
    category: 'electrician', city: 'Neenah', address: '2770 Towne Ct',
    verified: true, insuranceVerified: true, description: '', yearEstablished: 2016,
    ownershipType: 'locally-owned', services: [], rating: 4.9, reviewCount: 37,
  };
  const city = 'Fox Crossing ' + key;
  try {
    await addContractor(base);
    process.env.SESSION_SECRET = randomUUID();
    const { createSessionToken } = await import('../src/lib/auth');
    const { POST } = await import('../src/app/api/contractors/route');
    const response = await POST(new NextRequest('http://localhost/api/contractors', {
      method: 'POST',
      headers: { cookie: 'admin_session=' + createSessionToken() },
      body: JSON.stringify({ ...base, id: key + '-new', phone: '', website: '', city }),
    }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).existing.id, key);
    assert.equal(duplicateReason(base, { ...base, id: 'branch', city: 'Madison',
      address: '121 State Street', phone: '608-555-0109' }), null);
    assert.equal(duplicateReason({ name: 'A & B, Inc.' }, { name: 'A and B LLC' }), 'business name');
    assert.equal(duplicateReason({ name: 'Bell Electric' }, { name: 'VG Electrical' }), null);
    const scan = () => scanAndIngestMarket(city, 'WI', base.category, async () => [
      { name: 'CR Fochs ' + key + ' Electrical Contractors', rating: 2 },
      { name: 'Alternate ' + key, website: key + '.example/' },
      { name: 'New ' + key },
      { name: 'New ' + key + ' Inc.' },
    ]);
    assert.equal((await scan()).count, 1);
    assert.equal((await scan()).count, 1);
    const other = { ...base, id: key + '-other', name: 'Independent ' + key, website: '', address: '' };
    await assert.rejects(addContractor({ ...other, phone: '+1 920 555 0198' }), { name: 'DuplicateListingError' });
    const race = await Promise.allSettled(['a','b'].map(suffix =>
      addContractor({ ...other, id: key + suffix, phone: '' })));
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
    const saved = await pool.query('SELECT verified, review_count FROM contractors WHERE id=$1', [key]);
    assert.deepEqual(saved.rows, [{ verified: true, review_count: 37 }]);
    console.log('Duplicate scan, cache, contact, concurrency and preservation checks passed');
  } finally {
    await pool.query('DELETE FROM contractors WHERE id LIKE $1', ['%' + key + '%']);
    await pool.query('DELETE FROM market_scans WHERE city=$1', [city]);
    await pool.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
