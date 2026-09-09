import type { NextRequest } from 'next/server';
import { isAdminRequest } from '@/lib/auth';
import { adminDecideClaim, getAdminClaimDetail, redactBusinessClaim } from '@/lib/business-claims';
import { rateLimit } from '@/lib/rate-limit';

type Context = { params: Promise<{ id: string }> };
type AdminClaimDecisionBody =
  | { action: 'approve'; note: string }
  | { action: 'reject'; note: string }
  | { action: 'redact'; note: string };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'no-store', ...(status === 429 ? { 'Retry-After': '600' } : {}),
  } });
}

function decisionBody(value: unknown): AdminClaimDecisionBody | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 2 || Object.keys(body).some((key) => key !== 'action' && key !== 'note') ||
    (body.action !== 'approve' && body.action !== 'reject' && body.action !== 'redact') ||
    typeof body.note !== 'string' || !body.note.trim() || body.note.trim().length > 500) return null;
  return { action: body.action, note: body.note.trim() };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Claim not found') return json({ error: 'Not found.' }, 404);
  if (['Claim state is terminal', 'Only terminal verified or rejected claims can be redacted',
    'A business account is required'].includes(message)) {
    return json({ error: 'This action is unavailable in the current claim state.' }, 409);
  }
  return json({ error: 'Claim update is temporarily unavailable.' }, 503);
}

export async function GET(request: NextRequest, { params }: Context) {
  if (!await isAdminRequest(request.headers.get('cookie')).catch(() => false)) return json({ error: 'Unauthorized' }, 401);
  try {
    const { id } = await params;
    const detail = await getAdminClaimDetail(id);
    if (!detail) return json({ error: 'Not found.' }, 404);
    // Persistence projects evidence and audit fields explicitly. Provider IDs
    // are unnecessary for review; expose delivery state without those values.
    return json({ ...detail, challenges: detail.challenges.map((challenge) => ({
      id: challenge.id, claimId: challenge.claimId, evidenceId: challenge.evidenceId,
      channel: challenge.channel, provider: challenge.provider, status: challenge.status,
      attemptCount: challenge.attemptCount, expiresAt: challenge.expiresAt,
      sentAt: challenge.sentAt, verifiedAt: challenge.verifiedAt, createdAt: challenge.createdAt,
    })) });
  } catch { return json({ error: 'Claim is temporarily unavailable.' }, 503); }
}

export async function PATCH(request: NextRequest, { params }: Context) {
  if (!await isAdminRequest(request.headers.get('cookie')).catch(() => false)) return json({ error: 'Unauthorized' }, 401);
  const body = decisionBody(await request.json().catch(() => null));
  if (!body) return json({ error: 'Supply approve, reject, or redact and a note of 1–500 characters.' }, 400);
  try {
    const { id } = await params;
    const ip = (request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown').slice(0, 200);
    if (!rateLimit(`admin-business-claims:decision:claim:${id}`, 30, 600_000) ||
      !rateLimit(`admin-business-claims:decision:ip:${ip}`, 300, 600_000)) {
      return json({ error: 'Too many requests. Please wait before trying again.' }, 429);
    }
    if (body.action === 'redact') {
      await redactBusinessClaim(id, body.note);
      return json({ claimId: id, redacted: true });
    }
    return json(await adminDecideClaim(id, body.action, body.note));
  } catch (error) { return errorResponse(error); }
}
