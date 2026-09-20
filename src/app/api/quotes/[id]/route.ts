import { NextRequest, NextResponse } from 'next/server';
import { verifyAccountToken, accountCookieFromHeader, getAccountById } from '@/lib/accounts';
import {
  getQuoteRequest,
  getQuoteMessages,
  addQuoteMessage,
  updateQuoteStatus,
  releasePiiTo,
  hireContractor,
  confirmQuoteCompleted,
} from '@/lib/quotes';
import { canReleasePiiTo, quoteActor } from '@/lib/access-control';
import { BookingError } from '@/lib/booking-contract';
import { bookingError } from '../_access';

export const dynamic = 'force-dynamic';

async function currentAccount(req: NextRequest) {
  const token = accountCookieFromHeader(req.headers.get('cookie'));
  if (!token) return null;
  const session = verifyAccountToken(token);
  if (!session) return null;
  const account = await getAccountById(session.accountId);
  return account
    ? {
        accountId: account.id,
        role: account.role,
        listingId: account.listingId,
        verificationStatus: account.verificationStatus,
      }
    : null;
}

// GET — quote detail + messages for the current account (consumer owner or involved business).
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await currentAccount(request);
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { id } = await params;
  const quote = await getQuoteRequest(id);
  if (!quote) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const actor = quoteActor(session, quote);
  if (!actor) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const allMessages = await getQuoteMessages(id);
  const messages = actor.kind === 'consumer'
    ? allMessages
    : allMessages.filter(
        (message) => message.senderRole === 'consumer' || message.senderContractorId === actor.contractorId,
      );
  const safeQuote = actor.kind === 'consumer'
    ? quote
    : {
        id: quote.id,
        service: quote.service,
        description: quote.description,
        status: quote.status,
        consumerHandle: quote.consumerHandle,
        createdAt: quote.createdAt,
        releasedToMe: quote.releasedTo.includes(actor.contractorId),
        hiredByMe: quote.hiredContractorId === actor.contractorId,
        businessCompletedAt: quote.businessCompletedAt,
        consumer: quote.releasedTo.includes(actor.contractorId)
          ? { name: quote.consumerName, email: quote.consumerEmail, phone: quote.consumerPhone }
          : null,
      };
  return NextResponse.json({ quote: safeQuote, messages, actor: actor.kind });
}

// POST — send a message in this thread.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await currentAccount(request);
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { id } = await params;
  const body = await request.json();
  const text = String(body?.body ?? '').trim();
  if (!text) return NextResponse.json({ error: 'Message is empty' }, { status: 400 });

  const quote = await getQuoteRequest(id);
  if (!quote) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const actor = quoteActor(session, quote);
  if (!actor) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const msg = await addQuoteMessage({
    quoteRequestId: id,
    senderRole: actor.kind,
    senderContractorId: actor.contractorId,
    body: text.slice(0, 4000),
  });
  return NextResponse.json(msg, { status: 201 });
}

// PATCH — consumer chooses who was hired; the hired business confirms completion.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await currentAccount(request);
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { id } = await params;
  const body = await request.json();
  const quote = await getQuoteRequest(id);
  if (!quote) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const actor = quoteActor(session, quote);
  if (!actor) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });

  const status = body?.status;
  if (status === 'hired' && actor.kind === 'consumer') {
    const contractorId = String(body?.contractorId ?? '');
    if (!canReleasePiiTo(quote, contractorId)) {
      return NextResponse.json({ error: 'Choose one of the businesses on this request.' }, { status: 400 });
    }
    try {
      const updated = await hireContractor(id, contractorId);
      return NextResponse.json(updated);
    } catch (error) { return bookingError(error); }
  }

  if (status === 'quoted' && actor.kind === 'business') {
    try { const updated = await updateQuoteStatus(id, 'quoted'); return NextResponse.json({id:updated?.id,status:updated?.status}); }
    catch (error) { return bookingError(error); }
  }

  if (status === 'scheduled') {
    return bookingError(new BookingError(409, 'Choose an available appointment through online scheduling. A confirmed Hub booking is required.'));
  }

  if (status === 'done' && actor.kind === 'business' && quote.hiredContractorId === actor.contractorId) {
    try { const updated = await confirmQuoteCompleted(id, actor.contractorId); return NextResponse.json({id:updated?.id,status:updated?.status}); }
    catch (error) { return bookingError(error); }
  }

  return NextResponse.json({ error: 'This account cannot make that status change.' }, { status: 403 });
}

// POST /release — consumer releases their PII to a specific business.
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await currentAccount(request);
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { id } = await params;
  const body = await request.json();
  const contractorId = String(body?.contractorId ?? '');
  if (!contractorId) return NextResponse.json({ error: 'contractorId required' }, { status: 400 });

  const quote = await getQuoteRequest(id);
  if (!quote) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (quote.consumerId !== session.accountId) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  if (!canReleasePiiTo(quote, contractorId)) {
    return NextResponse.json({ error: 'PII can only be released to a selected business.' }, { status: 400 });
  }

  const updated = await releasePiiTo(id, contractorId);
  return NextResponse.json(updated);
}
