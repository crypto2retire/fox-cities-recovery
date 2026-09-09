import type { NextRequest } from 'next/server';
import { handleClaimRequest } from '../../_shared';

export async function POST(request: NextRequest) {
  return handleClaimRequest(request, 'challenge');
}
