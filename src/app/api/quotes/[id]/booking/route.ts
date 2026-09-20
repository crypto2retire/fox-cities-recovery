import { NextRequest } from 'next/server';
import { bookingAccount, bookingError, bookingJson, boundedBody } from '../../_access';
import { availableQuoteTimes, bookQuote, getBookingForm } from '@/lib/quote-booking';
import { BookingError, record } from '@/lib/booking-contract';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  try {
    return bookingJson(await getBookingForm(await bookingAccount(request), (await context.params).id));
  } catch (error) { return bookingError(error); }
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const account = await bookingAccount(request, true);
    const { id } = await context.params;
    let body: Record<string, unknown>;
    try { body = record(JSON.parse(new TextDecoder().decode(await boundedBody(request, 32_768)))); }
    catch (error) {
      if (error instanceof BookingError) throw error;
      throw new BookingError(400, 'Invalid booking details.');
    }
    if (Object.keys(body).some(key => !['action','details'].includes(key))) throw new BookingError(400, 'Invalid booking action.');
    if (body.action === 'availability') return bookingJson(await availableQuoteTimes(account, id, body.details));
    if (!['book','retry'].includes(String(body.action))) throw new BookingError(400, 'Invalid booking action.');
    if (body.action === 'retry' && Object.hasOwn(body, 'details')) throw new BookingError(400, 'Retry the saved booking without changing its details.');
    const booking = await bookQuote(account, id, body.details, body.action === 'retry');
    return bookingJson({ booking }, booking.state === 'pending' ? 202 : 200);
  } catch (error) { return bookingError(error); }
}
