import { NextRequest, NextResponse } from 'next/server';
import { accountCookieFromHeader, getAccountById, verifyAccountToken } from '@/lib/accounts';
import { BookingError } from '@/lib/booking-contract';
import { rateLimit } from '@/lib/rate-limit';

export async function bookingAccount(request: NextRequest, write = false) {
  const origin = request.headers.get('origin');
  let sameOrigin = false;
  try {
    const source = new URL(origin ?? '');
    // Next may normalize request.url to its bind hostname behind a proxy.
    // Use the incoming Host, or the explicitly configured public HTTPS origin.
    sameOrigin = source.origin === origin && (
      (source.host === request.headers.get('host') && source.protocol === new URL(request.url).protocol) ||
      source.origin === new URL(request.url).origin ||
      source.origin === process.env.MARKETPLACE_PUBLIC_ORIGIN
    );
  } catch { /* Missing or malformed Origin is not a same-site write. */ }
  if (write && !sameOrigin) {
    throw new BookingError(403, 'Open this request on this website before making changes.');
  }
  const token = accountCookieFromHeader(request.headers.get('cookie'));
  const session = token ? verifyAccountToken(token) : null;
  const account = session ? await getAccountById(session.accountId) : null;
  if (!account) throw new BookingError(401, 'Sign in to continue.');
  const ip = (request.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown').slice(0,100);
  if (!rateLimit('quote-booking:account:' + account.id, 90, 60_000) ||
      !rateLimit('quote-booking:ip:' + ip, 300, 60_000)) throw new BookingError(429, 'Please wait a minute before trying again.');
  return { accountId: account.id, role: account.role, listingId: account.listingId, verificationStatus: account.verificationStatus };
}
export function bookingJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}
export function bookingError(error: unknown) {
  return bookingJson({ error: error instanceof BookingError ? error.message : 'This request could not be completed. Please try again.' },
    error instanceof BookingError ? error.status : 503);
}
export async function boundedBody(request: NextRequest, max: number): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length')) > max) throw new BookingError(413, 'The upload is too large.');
  if (!request.body) throw new BookingError(400, 'Request body is required.');
  const reader = request.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > max) throw new BookingError(413, 'The upload is too large.');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return new Uint8Array(Buffer.concat(chunks));
}
