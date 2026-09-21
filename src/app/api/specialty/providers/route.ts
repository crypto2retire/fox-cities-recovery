import { findEligibleProviders } from '@/lib/provider-coverage';
export async function GET(request:Request) {
  if (process.env.SPECIALTY_INTAKE_ENABLED !== 'true') return Response.json({providers:[]},{headers:{'Cache-Control':'no-store'}});
  const zip = new URL(request.url).searchParams.get('zip')??'';
  if (!/^\d{5}$/.test(zip)) return Response.json({error:'Enter a five-digit ZIP code'},{status:400});
  return Response.json({providers:await findEligibleProviders(zip)},{headers:{'Cache-Control':'no-store'}});
}
