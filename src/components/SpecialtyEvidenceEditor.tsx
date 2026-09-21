'use client';
import { useEffect, useState } from 'react';
import type { ProviderEvidence } from '@/lib/provider-eligibility';

export default function SpecialtyEvidenceEditor({id}:{id:string}) {
  const [e,setE]=useState<ProviderEvidence>({id,ownership:'unknown',ownershipEvidenceUrl:null,ownershipCheckedAt:null,zips:[],coverageCheckedAt:null,rating:null,reviewCount:null,reviewCheckedAt:null,reviewSource:null,reviewSourceUrl:null});
  const [loaded,setLoaded]=useState(false);
  const [state,setState]=useState('');
  const [status,setStatus]=useState('Loading evidence…');
  const [policy,setPolicy]=useState({enabled:false,minimumRating:'',minimumCount:'',freshnessDays:''});
  useEffect(()=>{ fetch(`/api/admin/specialty?id=${encodeURIComponent(id)}`).then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
    const p=data.policy;
    if(p)setPolicy({enabled:p.enabled,minimumRating:p.minimum_rating??'',minimumCount:String(p.minimum_count??''),freshnessDays:String(p.freshness_days??'')});
    const v=data.evidence; const r=data.reviews[0];
    if(v){setState(v.state);setE({id,ownership:v.ownership,ownershipEvidenceUrl:v.ownership_url,ownershipCheckedAt:v.ownership_checked_at?.slice(0,10)??null,
      zips:data.zips.map((z:{zip:string})=>z.zip),coverageCheckedAt:v.coverage_checked_at?.slice(0,10)??null,
      rating:r?Number(r.rating):null,reviewCount:r?.review_count??null,reviewCheckedAt:r?.checked_at?.slice(0,10)??null,reviewSource:r?.source??null,reviewSourceUrl:r?.source_url??null});}
    setLoaded(true);setStatus('');
  }).catch(()=>setStatus('Evidence could not be loaded. Refresh before editing.'));},[id]);
  async function save(body:unknown){setStatus('Saving…');try{const r=await fetch('/api/admin/specialty',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});setStatus(r.ok?'Saved.':(await r.json()).error);}catch{setStatus('Save could not be confirmed. Reload to check.');}}
  function field(key:keyof ProviderEvidence,label:string,type='text') {return <label className="block text-sm">{label}<input className="block border rounded p-2 w-full" type={type} value={String(e[key]??'')} onChange={v=>setE({...e,[key]:type==='number'?(v.target.value===''?null:Number(v.target.value)):(v.target.value||null)})}/></label>;}
  return <section className="mt-8 border rounded-xl p-6 space-y-4"><h2 className="text-xl font-bold">Junk removal recommendations</h2>
    <p>Evidence here is separate from account ownership and blended directory ratings. Recommendations remain off until the platform policy is configured.</p>
    <label className="block">Ownership<select value={e.ownership} onChange={v=>setE({...e,ownership:v.target.value as ProviderEvidence['ownership']})} className="block border p-2"><option value="unknown">Unknown</option><option value="locally-owned">Locally owned</option><option value="family-owned">Family owned</option><option value="corporate">Corporate</option></select></label>
    {field('ownershipEvidenceUrl','Ownership evidence URL','url')}{field('ownershipCheckedAt','Ownership reviewed on','date')}
    <label className="block">State (two letters)<input value={state} maxLength={2} onChange={v=>setState(v.target.value.toUpperCase())} className="block border p-2"/></label>
    <label className="block">Service ZIPs (comma separated)<input value={e.zips.join(',')} onChange={v=>setE({...e,zips:v.target.value.split(',').map(x=>x.trim())})} className="block border p-2 w-full"/></label>
    {field('coverageCheckedAt','Service area reviewed on','date')}{field('reviewSource','Review source')}{field('reviewSourceUrl','Review source URL','url')}{field('rating','Source rating','number')}{field('reviewCount','Source review count','number')}{field('reviewCheckedAt','Reviews checked on','date')}
    <button type="button" className="btn-primary" disabled={!loaded} onClick={()=>save({id,state,evidence:e})}>Save evidence</button>
    <details><summary>Platform recommendation policy</summary><p>Applies to every provider. Enter approved thresholds before enabling.</p>
      {(['minimumRating','minimumCount','freshnessDays'] as const).map(k=><label className="block" key={k}>{({minimumRating:'Minimum rating',minimumCount:'Minimum review count',freshnessDays:'Evidence freshness (days)'})[k]}<input type="number" value={policy[k]} onChange={v=>setPolicy({...policy,[k]:v.target.value})} className="block border p-2"/></label>)}
      <label><input type="checkbox" checked={policy.enabled} onChange={v=>setPolicy({...policy,enabled:v.target.checked})}/> Enable recommendations</label>
      <button type="button" className="btn-primary block mt-3" disabled={!loaded} onClick={()=>save({policy:{enabled:policy.enabled,minimumRating:Number(policy.minimumRating),minimumCount:Number(policy.minimumCount),freshnessDays:Number(policy.freshnessDays)}})}>Save policy</button>
    </details><p role="status">{status}</p>
  </section>;
}
