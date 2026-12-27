import { isAdminRequest } from '@/lib/auth';
import { decidePair, duplicateReport, ReviewConflict, undoMerge } from '@/lib/listing-merges';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!await isAdminRequest(request.headers.get('cookie'))) return new Response(null, {status: 401});
  return Response.json(await duplicateReport(), { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  if (!await isAdminRequest(request.headers.get('cookie'))) return new Response(null, {status: 401});
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      request.headers.get('sec-fetch-site') === 'cross-site') return new Response(null, {status: 403});
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return new Response(null, {status: 400});
  try {
    if (body.action === 'undo') await undoMerge(body.id);
    else await decidePair(body);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof ReviewConflict) return Response.json({error: err.message}, {status: 409});
    console.error('Listing review failed', err instanceof Error ? err.name : 'Unknown error');
    return Response.json({error: 'Could not finish the review. Refresh before trying again.'}, {status: 500});
  }
}
