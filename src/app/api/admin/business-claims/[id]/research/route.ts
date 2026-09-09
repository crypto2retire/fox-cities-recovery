import type { NextRequest } from 'next/server';
import { isAdminRequest } from '@/lib/auth';
import { beginAdminClaimResearch, getAdminClaimDetail, markClaimResearchFailed, saveResearchDecision } from '@/lib/business-claims';
import { researchBusinessClaim } from '@/lib/business-claim-research';
import { getContractorById } from '@/lib/data-store';
import { rateLimit } from '@/lib/rate-limit';

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'no-store', ...(status === 429 ? { 'Retry-After': '600' } : {}),
  } });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!await isAdminRequest(request.headers.get('cookie')).catch(() => false)) return json({ error: 'Unauthorized' }, 401);
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0) {
    return json({ error: 'Invalid request.' }, 400);
  }
  try {
    const { id } = await params;
    const detail = await getAdminClaimDetail(id);
    if (!detail) return json({ error: 'Not found.' }, 404);
    if (!['pending_research', 'needs_review', 'failed'].includes(detail.claim.status)) {
      return json({ error: 'Research is unavailable in the current claim state.' }, 409);
    }
    const ip = (request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown').slice(0, 200);
    if (!rateLimit(`admin-business-claims:research:claim:${id}`, 3, 600_000) ||
      !rateLimit(`admin-business-claims:research:ip:${ip}`, 30, 600_000)) {
      return json({ error: 'Too many requests. Please wait before trying again.' }, 429);
    }
    const contractor = await getContractorById(detail.claim.contractorId);
    if (!contractor) return json({ error: 'Not found.' }, 404);
    if (!await beginAdminClaimResearch(id)) {
      return json({ error: 'Research is already underway or the claim changed.' }, 409);
    }
    try {
      await saveResearchDecision(id, await researchBusinessClaim(contractor));
    } catch (cause) {
      try {
        const recovered = await markClaimResearchFailed(id, detail.claim.accountId);
        if (recovered.status === 'superseded') return json({ error: 'The claim changed during research.' }, 409);
      } catch (recoveryError) {
        throw new AggregateError([cause, recoveryError], 'Claim research recovery unavailable');
      }
      throw cause;
    }
    // Return the claim projection only. Full safe evidence is available through
    // the separately authenticated detail handler, never through raw research.
    return json({ claim: (await getAdminClaimDetail(id))?.claim ?? null });
  } catch { return json({ error: 'Research is temporarily unavailable.' }, 503); }
}
