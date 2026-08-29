import { NextRequest, NextResponse } from 'next/server';
import { getAllReviews, addReview, deleteReview, getContractors } from '@/lib/data-store';
import { checkForFraud, sanitizeReview, sanitizeReviews } from '@/lib/fraud-detection';
import { isAdminRequest } from '@/lib/auth';
import type { Review } from '@/lib/types';
import crypto from 'crypto';
import { accountCookieFromHeader, getAccountById, verifyAccountToken } from '@/lib/accounts';
import { getQuoteRequest } from '@/lib/quotes';
import { canSubmitVerifiedReview } from '@/lib/access-control';

export const dynamic = 'force-dynamic';

export async function GET() {
  const reviews = await getAllReviews();
  return NextResponse.json(sanitizeReviews(reviews));
}

// Verified consumers may review only a mutually confirmed transaction.
export async function POST(request: NextRequest) {
  try {
    const token = accountCookieFromHeader(request.headers.get('cookie'));
    const session = token ? verifyAccountToken(token) : null;
    if (!session) {
      return NextResponse.json({ error: 'Sign in to review a completed transaction.' }, { status: 401 });
    }
    const account = await getAccountById(session.accountId);
    if (!account) return NextResponse.json({ error: 'Account not found.' }, { status: 401 });

    const body = await request.json();
    if (!body.quoteRequestId || !body.contractorId || !body.rating || !body.comment) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }
    const rating = Number(body.rating);
    const comment = String(body.comment).trim().slice(0, 5000);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || !comment) {
      return NextResponse.json({ error: 'Rating must be 1–5 and a comment is required.' }, { status: 400 });
    }

    const quote = await getQuoteRequest(String(body.quoteRequestId));
    if (!quote || !canSubmitVerifiedReview(
      {
        accountId: account.id,
        role: account.role,
        listingId: account.listingId,
        verificationStatus: account.verificationStatus,
      },
      quote,
      String(body.contractorId),
    )) {
      return NextResponse.json(
        { error: 'A review requires a completed transaction confirmed by the hired business.' },
        { status: 403 },
      );
    }

    const allContractors = (await getContractors()).map(c => ({ id: c.id, name: c.name }));
    const existingReviews = (await getAllReviews()).filter(r => r.contractorId === body.contractorId);
    const fraudResult = checkForFraud(
      { rating, comment, authorName: account.name },
      existingReviews,
      allContractors,
    );

    const review: Review = {
      id: `review-${crypto.randomUUID()}`,
      quoteRequestId: quote.id,
      contractorId: String(body.contractorId),
      authorName: account.name,
      rating,
      comment,
      date: new Date().toISOString().split('T')[0],
      jobType: body.jobType ? String(body.jobType).trim().slice(0, 200) : undefined,
      source: 'in-app',
      verified: true,
      flagged: fraudResult.flagged,
      flagReason: fraudResult.reasons.join('; ') || undefined,
    };

    const saved = await addReview(review);

    return NextResponse.json(sanitizeReview(saved), { status: 201 });
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      return NextResponse.json({ error: 'This transaction already has a review.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
}

// Admin only — deleting reviews requires auth.
export async function DELETE(request: NextRequest) {
  const authorized = await isAdminRequest(request.headers.get('cookie'));
  if (!authorized) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 });
  const deleted = await deleteReview(id);
  if (!deleted) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ success: true });
}
