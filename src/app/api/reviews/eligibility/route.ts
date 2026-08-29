import { NextRequest, NextResponse } from 'next/server';
import { accountCookieFromHeader, verifyAccountToken } from '@/lib/accounts';
import { getCompletedTransactionsForConsumer } from '@/lib/quotes';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const token = accountCookieFromHeader(request.headers.get('cookie'));
  const session = token ? verifyAccountToken(token) : null;
  if (!session || session.role !== 'consumer') {
    return NextResponse.json({ eligible: false, transactions: [] });
  }

  const contractorId = request.nextUrl.searchParams.get('contractorId');
  if (!contractorId) {
    return NextResponse.json({ error: 'contractorId is required' }, { status: 400 });
  }

  const transactions = await getCompletedTransactionsForConsumer(session.accountId, contractorId);
  return NextResponse.json({
    eligible: transactions.length > 0,
    transactions: transactions.map((quote) => ({
      id: quote.id,
      service: quote.service,
      completedAt: quote.businessCompletedAt,
    })),
  });
}
