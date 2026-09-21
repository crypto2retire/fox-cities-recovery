import {specialtyJson} from '@/lib/specialty-service-auth';
import { isAdminRequest } from '@/lib/auth';
import { query } from '@/lib/db';
import { parsePolicy } from '@/lib/provider-eligibility';
import { saveProviderEvidence } from '@/lib/provider-coverage';
export async function GET(request:Request) {
  if (!await isAdminRequest(request.headers.get('cookie'))) return Response.json({error:'Unauthorized'},{status:401});
  const id=new URL(request.url).searchParams.get('id');
  const policy=await query('SELECT * FROM specialty_recommendation_policy WHERE singleton');
  const evidence=id?await query('SELECT * FROM specialty_provider_evidence WHERE contractor_id=$1',[id]):[];
  const zips=id?await query('SELECT zip FROM specialty_provider_zips WHERE contractor_id=$1 ORDER BY zip',[id]):[];
  const reviews=id?await query('SELECT * FROM specialty_provider_reviews WHERE contractor_id=$1 ORDER BY source',[id]):[];
  return Response.json({policy:policy[0],evidence:evidence[0]??null,zips,reviews},{headers:{'Cache-Control':'no-store'}});
}
export async function PUT(request:Request) {
  if (!await isAdminRequest(request.headers.get('cookie'))) return Response.json({error:'Unauthorized'},{status:401});
  if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({error:'Invalid origin'},{status:403});
  try {
    const body=await specialtyJson(request);
    if (body.policy) {
      const p=parsePolicy(body.policy);
      await query('UPDATE specialty_recommendation_policy SET enabled=$1,minimum_rating=$2,minimum_count=$3,freshness_days=$4 WHERE singleton',[p.enabled,p.minimumRating,p.minimumCount,p.freshnessDays]);
    } else await saveProviderEvidence(body.id,body.evidence,body.state);
    return Response.json({saved:true});
  } catch { return Response.json({error:'Check the policy, ZIPs, dates and HTTPS evidence URLs'},{status:400}); }
}
