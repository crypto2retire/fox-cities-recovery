import type { NextRequest } from 'next/server';
import { isAdminRequest } from '@/lib/auth';
import { getAdminClaimQueue } from '@/lib/business-claims';

export async function GET(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!await isAdminRequest(request.headers.get('cookie')).catch(() => false)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers });
  }
  try {
    return Response.json({ claims: await getAdminClaimQueue() }, { headers });
  } catch {
    return Response.json({ error: 'Claims are temporarily unavailable.' }, { status: 503, headers });
  }
}
