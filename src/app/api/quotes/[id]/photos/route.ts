import { NextRequest } from 'next/server';
import { bookingAccount, bookingError, bookingJson, boundedBody } from '../../_access';
import { BookingError } from '@/lib/booking-contract';
import { getQuoteRequest } from '@/lib/quotes';
import { quoteActor } from '@/lib/access-control';
import { listQuotePhotos, saveQuotePhoto } from '@/lib/quote-photos';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  try {
    const account = await bookingAccount(request);
    const { id } = await context.params;
    const quote = await getQuoteRequest(id);
    const actor = quote ? quoteActor(account, quote) : null;
    if (!quote || !actor || (actor.kind === 'business' && !quote.releasedTo.includes(actor.contractorId))) {
      throw new BookingError(403, 'These photos are private to the customer and authorized businesses.');
    }
    return bookingJson({ photos: await listQuotePhotos(id) });
  } catch (error) { return bookingError(error); }
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const account = await bookingAccount(request, true);
    const { id } = await context.params;
    const quote = await getQuoteRequest(id);
    if (!quote || account.role !== 'consumer' || quote.consumerId !== account.accountId) throw new BookingError(403, 'Only the customer can upload request photos.');
    const data = await boundedBody(request, 5 * 1024 * 1024 + 16_384);
    let form: FormData;
    try { form = await new Response(data as BodyInit, { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } }).formData(); }
    catch { throw new BookingError(400, 'Choose a photo to upload.'); }
    const file = form.get('photo');
    if (!(file instanceof File)) throw new BookingError(400, 'Choose a photo to upload.');
    return bookingJson({ photos: await saveQuotePhoto(id, account.accountId, file) }, 201);
  } catch (error) { return bookingError(error); }
}
