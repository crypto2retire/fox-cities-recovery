import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { getPool, query } from '../src/lib/db';
import { createQuoteRequest, hireContractor, updateQuoteStatus, confirmQuoteCompleted, getQuoteRequest } from '../src/lib/quotes';
import { bookQuote } from '../src/lib/quote-booking';
import { saveQuotePhoto, validPhotoToken } from '../src/lib/quote-photos';
import type { HubPayload } from '../src/lib/booking-contract';
import { NextRequest } from 'next/server';
import { createAccountToken } from '../src/lib/accounts';
import { PATCH } from '../src/app/api/quotes/[id]/route';
import { bookingAccount } from '../src/app/api/quotes/_access';

// Explicit disposable local database only; never load deployment environment files.
const url = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1','localhost'].includes(url.hostname) && url.pathname.endsWith('_test'));
process.env.BUSINESS_HUB_ORIGIN='https://hub.example.com';
process.env.MARKETPLACE_PUBLIC_ORIGIN='https://marketplace.example.com';
process.env.MARKETPLACE_PHOTO_SIGNING_KEY='synthetic-test-signing-key-never-use-in-production';
process.env.SESSION_SECRET='synthetic-session-secret-for-disposable-tests';
const prefix='booking-test-'+randomUUID();
const accountId=prefix+'-customer', contractorId=prefix+'-business';
const account={accountId,role:'consumer' as const,listingId:null,verificationStatus:'unverified' as const};
process.env.BUSINESS_HUB_COMPANIES=JSON.stringify({[contractorId]:'test-company'});
const details={name:'Sample Customer',email:'sample@example.com',phone:'+19205550199',address:'123 Test Street',city:'Appleton',state:'WI',zip:'54911',serviceId:'junk-removal',date:'2026-10-01',time:'09:00',notes:'Use side door',selectedItems:[{id:'sofa',quantity:1}],contactMethod:'email'};
const requests: {url:string,payload:HubPayload}[]=[];
const receipt=(payload:HubPayload)=>({success:true,reference:payload.requestId,jobId:123,date:payload.date,time:payload.time,service:'Junk removal',cancellationPolicy:'Call to cancel',estimate:{cubicYards:3,durationMinutes:60}});
const accepted:typeof fetch=async (url,init)=>{const payload=JSON.parse(String(init?.body)); requests.push({url:String(url),payload}); return Response.json(receipt(payload));};
async function quote() {
  const q=await createQuoteRequest({consumerId:accountId,consumerHandle:'Sample',consumerName:details.name,consumerEmail:details.email,consumerPhone:details.phone,service:'Junk removal',description:'Sofa from basement',businessIds:[contractorId],jobDetails:details});
  await hireContractor(q.id,contractorId); return q.id;
}
async function main() {
  await query('INSERT INTO accounts(id,email,password_hash) VALUES($1,$2,$3)',[accountId,prefix+'@example.com','synthetic']);
  await query('INSERT INTO contractors(id,name,category) VALUES($1,$2,$3)',[contractorId,'Test Company','debris-removal']);
  const businessAccount=prefix+'-owner';
  await query("INSERT INTO accounts(id,email,password_hash,role,listing_id,verification_status) VALUES($1,$2,'synthetic','business',$3,'verified')",[businessAccount,prefix+'-owner@example.com',contractorId]);
  try {
    const cookie='account_session='+createAccountToken(accountId,'consumer');
    await bookingAccount(new NextRequest('http://localhost:4330/api/quotes',{headers:{host:'127.0.0.1:4330',origin:'http://127.0.0.1:4330',cookie}}),true);
    await assert.rejects(bookingAccount(new NextRequest('http://localhost:4330/api/quotes',{headers:{host:'127.0.0.1:4330',origin:'https://evil.example',cookie}}),true));
    await assert.rejects(bookingAccount(new NextRequest('http://localhost:4330/api/quotes',{headers:{host:'127.0.0.1:4330',cookie}}),true));
    const privateQuote=await createQuoteRequest({consumerId:accountId,consumerHandle:'Sample',consumerName:details.name,consumerEmail:details.email,consumerPhone:details.phone,service:'Junk removal',description:'Private request',businessIds:[contractorId],jobDetails:details});
    const statusResponse=await PATCH(new NextRequest('https://marketplace.example.com/api/quotes/'+privateQuote.id,{method:'PATCH',headers:{'content-type':'application/json',cookie:'account_session='+createAccountToken(businessAccount,'business')},body:JSON.stringify({status:'quoted'})}),{params:Promise.resolve({id:privateQuote.id})});
    assert.equal(statusResponse.status,200);
    assert.deepEqual(await statusResponse.json(),{id:privateQuote.id,status:'quoted'},'business status responses must not leak unreleased contacts or address');
    const id=await quote();
    await assert.rejects(updateQuoteStatus(id,'quoted'));
    await assert.rejects(updateQuoteStatus(id,'scheduled'));
    const bytes=await sharp({create:{width:4,height:4,channels:3,background:'red'}}).png().toBuffer();
    const file=new File([new Uint8Array(bytes)],'sofa.png',{type:'image/png'});
    const photos=await saveQuotePhoto(id,accountId,file);
    assert.equal((await saveQuotePhoto(id,accountId,file)).length,1);
    const photoUrl=new URL(photos[0].url);
    assert.ok(validPhotoToken(photos[0].id,photoUrl.searchParams.get('token')!));
    assert.equal(validPhotoToken(photos[0].id,'0'.repeat(64)),false);
    await assert.rejects(bookQuote({...account,accountId:'stranger'},id,details,false,accepted));
    const result=await bookQuote(account,id,details,false,accepted);
    assert.equal(result.state,'confirmed');
    assert.equal((await getQuoteRequest(id))?.status,'scheduled');
    assert.equal(requests[0].payload.address,details.address);
    assert.equal(requests[0].payload.photos[0],photos[0].url);
    assert.match(requests[0].payload.notes,/Sofa from basement/);
    assert.equal(requests[0].payload.email,details.email);
    await bookQuote(account,id,details,false,accepted);
    assert.equal(requests.length,1,'confirmed retry must not create another job');
    await assert.rejects(saveQuotePhoto(id,accountId,file));
    await confirmQuoteCompleted(id,contractorId);
    assert.equal((await getQuoteRequest(id))?.status,'done');

    const uncertain=await quote();
    let sent:HubPayload|undefined;
    const lost:typeof fetch=async (_url,init)=>{sent=JSON.parse(String(init?.body));throw new Error('lost response after commit');};
    assert.equal((await bookQuote(account,uncertain,details,false,lost)).state,'pending');
    await assert.rejects(confirmQuoteCompleted(uncertain,contractorId));
    await assert.rejects(updateQuoteStatus(uncertain,'quoted'));
    await assert.rejects(bookQuote(account,uncertain,{...details,time:'10:00'},false,accepted));
    process.env.BUSINESS_HUB_ORIGIN='https://changed.example.com';
    assert.equal((await bookQuote(account,uncertain,null,true,accepted)).state,'confirmed');
    assert.deepEqual(requests.at(-1)?.payload,sent,'uncertain retry preserves all details and request identity');
    assert.equal(requests.at(-1)?.url,'https://hub.example.com/api/booking','uncertain retry preserves destination');

    const conflict=await quote();
    assert.equal((await bookQuote(account,conflict,details,false,async()=>Response.json({error:'That time is no longer available. Please choose another slot.'},{status:409}))).state,'rejected');
    assert.equal((await getQuoteRequest(conflict))?.status,'hired');
    assert.equal((await bookQuote(account,conflict,{...details,time:'10:00'},false,accepted)).state,'confirmed');

    const concurrent=await quote(); let calls=0;
    const slow:typeof fetch=async (_url,init)=>{calls++;await new Promise(resolve=>setTimeout(resolve,100));return Response.json(receipt(JSON.parse(String(init?.body))));};
    await Promise.all(Array.from({length:6},()=>bookQuote(account,concurrent,details,false,slow)));
    assert.equal(calls,1,'concurrent submissions share one attempt');
    assert.equal((await getQuoteRequest(concurrent))?.status,'scheduled');
    console.log('PASS: PostgreSQL booking, photos, authorization, status guards, completion, slot rejection, frozen retry and concurrent submission');
  } finally {
    await query('DELETE FROM quote_requests WHERE consumer_id=$1',[accountId]);
    await query('DELETE FROM accounts WHERE id=$1',[accountId]);
    await query('DELETE FROM accounts WHERE id=$1',[businessAccount]);
    await query('DELETE FROM contractors WHERE id=$1',[contractorId]);
    await getPool().end();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
