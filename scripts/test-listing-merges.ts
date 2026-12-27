// Run with tsx on a migrated local test DB. Set TEST_PROFILE_ORIGIN for HTTP checks.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getPool } from '../src/lib/db';
import { addContractor } from '../src/lib/data-store';
import { upsertContractorsFromScan } from '../src/lib/market-scan';
import { duplicateReport, decidePair, ReviewConflict } from '../src/lib/listing-merges';
import type { ReviewAction } from '../src/lib/listing-merges';

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL || '').hostname, '127.0.0.1');
  process.env.SESSION_SECRET = randomUUID();
  const { GET, POST } = await import('../src/app/api/admin/duplicates/route');
  const { createSessionToken } = await import('../src/lib/auth');
  const api = 'http://localhost/api/admin/duplicates';
  assert.equal((await GET(new Request(api))).status,401);
  assert.equal((await POST(new Request(api))).status,401);
  const headers = {cookie:'admin_session=' + createSessionToken(), 'Content-Type':'application/json'};
  const pool = getPool();
  const prefix = randomUUID();
  const ids = ['old','keep','last'].map(id => prefix + '-' + id);
  const [old,keep,last] = ids;
  async function decision(a:string,b:string): Promise<ReviewAction> {
    const {listings} = await duplicateReport();
    const version = (id:string) => listings.find(x => x.id === id)!.version;
    return {action:'merge',keep:a,retire:b,keepVersion:version(a),retireVersion:version(b)};
  }
  try {
    await pool.query(`INSERT INTO contractors(id,name,category,phone,website,rating,review_count,services)
      VALUES ($1,'Demo Roofing LLC','roofing','920-555-0185','https://example.org',4,31,'["Roofing","Gutters"]'),
             ($2,'Demo Roofing','roofing','','',5,12,'["Roofing"]'),
             ($3,'Demo Roof','roofing','','',null,null,'[]')`,ids);
    await pool.query("INSERT INTO reviews(id,contractor_id,author_name,rating) VALUES ($1,$1,'Sample',5)",[old]);
    await pool.query("INSERT INTO business_locations(id,contractor_id,city,state) VALUES ($1,$1,'Neenah','WI')",[old]);
    const suggested = async () => (await duplicateReport()).pairs.some(p => [p.first,p.second].includes(old) && [p.first,p.second].includes(keep));
    assert(await suggested());
    const first = await decision(keep,old);
    await decidePair({...first,action:'distinct'});
    assert(!await suggested());
    await pool.query("UPDATE contractors SET city='Neenah' WHERE id=$1",[old]);
    assert(await suggested());
    await assert.rejects(decidePair(first), ReviewConflict);
    await pool.query("INSERT INTO specialty_provider_evidence(contractor_id,ownership,state) VALUES ($1,'unknown','WI')",[old]);
    await assert.rejects(decidePair(await decision(keep,old)), /linked accounts/);
    await pool.query('DELETE FROM specialty_provider_evidence WHERE contractor_id=$1',[old]);
    const body = JSON.stringify(await decision(keep,old));
    const send = () => POST(new Request(api,{method:'POST',headers,body}));
    assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status).sort(),[200,409]);
    const kept = (await duplicateReport()).listings.find(c=>c.id === keep)!;
    assert.equal(kept.phone,'920-555-0185');
    assert.equal(kept.reviewCount,12);
    assert.equal(kept.rating,5);
    assert.deepEqual(kept.services,['Roofing','Gutters']);
    await assert.rejects(addContractor({...kept,id:old,name:'Different',phone:'',website:''}),/retired listing URL/);
    assert.equal(await upsertContractorsFromScan('Fox Crossing','WI','roofing',[{name:'Demo Roofing LLC'}]),0);
    await decidePair(await decision(last,keep));
    const links = await pool.query('SELECT * FROM listing_redirects WHERE target_id=$1',[last]);
    assert.equal(links.rowCount,2);
    assert.equal(links.rows.find(x=>x.old_id===old).retired.review_count,31);
    for (const table of ['reviews','business_locations']) {
      assert.equal((await pool.query('SELECT 1 FROM '+table+' WHERE id=$1 AND contractor_id=$2',[old,last])).rowCount,1);
    }
    const origin = process.env.TEST_PROFILE_ORIGIN;
    if (origin) {
      for (const id of [old,keep]) {
        const res: Response = await fetch(origin+'/contractors/'+id+'?ref=check',{redirect:'manual'});
        assert.equal(res.status,308);
        assert.equal(new URL(res.headers.get('location')!,origin).href,origin+'/contractors/'+last+'?ref=check');
      }
      assert.equal((await fetch(origin+'/contractors/'+last,{redirect:'manual'})).status,200);
    }
    const history = async () => (await duplicateReport()).history.filter(h => ids.includes(h.old_id));
    const undo = (id:string) => POST(new Request(api,{method:'POST',headers,body:JSON.stringify({action:'undo',id})}));
    const [latest,earlier] = await history();
    assert.equal(latest.old_id,keep);
    assert(earlier.blocked);
    assert.equal((await undo(earlier.id)).status,409);
    assert.equal((await undo(latest.id)).status,200);
    assert.equal((await history())[1].target_id,keep);
    assert.equal((await history())[1].blocked,null);
    await pool.query("UPDATE contractors SET phone='920-555-0195' WHERE id=$1",[keep]);
    await pool.query("INSERT INTO reviews(id,contractor_id,author_name,rating) VALUES ($1,$1,'Later',4)",[keep]);
    await pool.query("UPDATE business_locations SET contractor_id=$1 WHERE id=$2",[last,old]);
    assert.equal((await undo(earlier.id)).status,409);
    assert.equal((await pool.query('SELECT FROM contractors WHERE id=$1',[old])).rowCount,0);
    await pool.query("UPDATE business_locations SET contractor_id=$1 WHERE id=$2",[keep,old]);
    const concurrent = await Promise.all([undo(earlier.id),undo(earlier.id)]);
    assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
    assert((await history()).every(h=>h.undone_at));
    const profiles = (await duplicateReport()).listings;
    assert.equal(profiles.find(c=>c.id===keep)?.phone,'920-555-0195');
    assert.equal(profiles.find(c=>c.id===keep)?.website,'');
    assert.deepEqual(profiles.find(c=>c.id===keep)?.services,['Roofing']);
    assert.equal(profiles.find(c=>c.id===old)?.reviewCount,31);
    assert.equal((await pool.query('SELECT FROM reviews WHERE id=$1 AND contractor_id=$1',[keep])).rowCount,1);
    for (const table of ['reviews','business_locations']) {
      assert.equal((await pool.query('SELECT FROM '+table+' WHERE id=$1 AND contractor_id=$1',[old])).rowCount,1);
    }
    if (origin) {
      for (const id of ids) assert.equal((await fetch(origin+'/contractors/'+id,{redirect:'manual'})).status,200);
    }
    await decidePair(await decision(keep,old));
    assert.equal((await undo(earlier.id)).status,409);
    assert.equal((await undo((await history())[0].id)).status,200);
    console.log('Merge, undo and re-merge checks passed. HTTP redirect checks:', Boolean(origin));
  } finally {
    await pool.query('DELETE FROM listing_merge_history WHERE old_id=ANY($1)',[ids]);
    await pool.query('DELETE FROM listing_redirects WHERE old_id=ANY($1)',[ids]);
    await pool.query('DELETE FROM contractors WHERE id=ANY($1)',[ids]);
    await pool.end();
  }
}

main().catch(e=>{ console.error(e); process.exitCode=1; });
