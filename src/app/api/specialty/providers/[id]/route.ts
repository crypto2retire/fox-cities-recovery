import { findEligibleProviders } from '@/lib/provider-coverage';
export async function GET(request:Request, {params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  const zip=new URL(request.url).searchParams.get('zip')??'';
  if (process.env.SPECIALTY_INTAKE_ENABLED !== 'true') return Response.json({error:'Not found'},{status:404});
  if (!/^\d{5}$/.test(zip)) return Response.json({error:'Enter a five-digit ZIP code'},{status:400});
  const provider=(await findEligibleProviders(zip)).find(p=>p.id===id);
  return Response.json(provider?{provider}:{error:'Not found'},{status:provider?200:404,headers:{'Cache-Control':'no-store'}});
}
