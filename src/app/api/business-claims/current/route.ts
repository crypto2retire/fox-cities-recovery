import type { NextRequest } from 'next/server';
import { handleClaimRequest } from '../_shared';

export async function GET(request: NextRequest) {
  return handleClaimRequest(request, 'current');
}
