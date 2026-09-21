import assert from 'node:assert/strict';
import { getPool, query } from '../src/lib/db';
import { saveProviderEvidence, findEligibleProviders } from '../src/lib/provider-coverage';
import { randomUUID } from 'node:crypto';
const target=new URL(process.env.DATABASE_URL??'');
if (!['localhost','127.0.0.1'].includes(target.hostname)||!target.pathname.endsWith('_test')) throw Error('Local test database required');
async function main(){
 const id='specialty-'+randomUUID();
 try {
  await query("INSERT INTO contractors(id,name,category,city,rating,review_count) VALUES($1,'Synthetic provider','junk-removal','Test City',5,900)",[id]);
  await query('UPDATE specialty_recommendation_policy SET enabled=false');
  assert.deepEqual(await findEligibleProviders('54911'),[]);
  await query('UPDATE specialty_recommendation_policy SET enabled=true,minimum_rating=4.5,minimum_count=10,freshness_days=180');
  const now=new Date().toISOString();
  const evidence={id,ownership:'locally-owned',ownershipEvidenceUrl:'https://example.com/about',ownershipCheckedAt:now,zips:['54911'],coverageCheckedAt:now,rating:4.8,reviewCount:25,reviewCheckedAt:now,reviewSource:'Synthetic source',reviewSourceUrl:'https://example.com/reviews'};
  await saveProviderEvidence(id,evidence,'WI');
  const card=(await findEligibleProviders('54911')).find(p=>p.id===id)!;
  assert.equal(card.reviews[0].rating,4.8); assert.equal(card.reviews[0].count,25);
  assert.equal(card.claimed,false); assert.equal(card.bookingAvailable,false);
  assert.equal((await findEligibleProviders('10001')).some(p=>p.id===id),false);
  await query("UPDATE contractors SET verification_status='rejected' WHERE id=$1",[id]);
  assert.equal((await findEligibleProviders('54911')).some(p=>p.id===id),false);
  await query("UPDATE contractors SET verification_status='unverified' WHERE id=$1",[id]);
  await saveProviderEvidence(id,{...evidence,coverageCheckedAt:'2020-01-01'},'WI');
  assert.equal((await findEligibleProviders('54911')).some(p=>p.id===id),false);
  console.log('PASS: real PostgreSQL provider source, coverage, disabled policy and claim boundaries');
 } finally {await query('DELETE FROM contractors WHERE id=$1',[id]);await query('UPDATE specialty_recommendation_policy SET enabled=false');await getPool().end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
