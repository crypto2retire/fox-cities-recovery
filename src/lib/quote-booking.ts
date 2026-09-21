import { randomUUID } from 'node:crypto';
import { savedBookingScope, assertCarriedItems, isSpecialtyQuote } from './specialty-booking-scope';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { query, withTransaction } from './db';
import { canBookQuote, type AccountActor } from './access-control';
import { getQuoteRequest, type QuoteRequest } from './quotes';
import { listQuotePhotos } from './quote-photos';
import { BookingError, parseBookingInput, type BookingInput, type BookingReceipt, type BookingSnapshot, type HubDestination, type HubPayload } from './booking-contract';
import { bookingConfig, bookingReceipt, hubDestination, HubRejection, hubRequest } from './hub-booking';

interface BookingRow {
  quote_request_id: string; request_id: string; contractor_id: string;
  destination: HubDestination; payload: HubPayload; input: BookingInput;
  state: 'pending' | 'confirmed' | 'rejected'; receipt: BookingReceipt | null;
  error_message: string | null; lease_id: string | null; lease_until: Date | null;
}
const emptySnapshot: BookingSnapshot = { state: null, details: null, receipt: null, error: null };
function snapshot(row?: BookingRow): BookingSnapshot {
  return row ? { state: row.state, details: row.input, receipt: row.receipt, error: row.error_message } : emptySnapshot;
}
async function authorizedQuote(account: AccountActor, quoteId: string, client?: PoolClient): Promise<QuoteRequest> {
  const quote = await getQuoteRequest(quoteId, client);
  if (!quote) throw new BookingError(404, 'Request not found.');
  if (!canBookQuote(account, quote)) throw new BookingError(403, 'Only the customer or the verified hired business can schedule this request.');
  return quote;
}
async function bookingRow(quoteId: string, client?: PoolClient): Promise<BookingRow | undefined> {
  const sql = 'SELECT * FROM quote_hub_bookings WHERE quote_request_id=$1';
  return client ? (await client.query<BookingRow>(sql, [quoteId])).rows[0] : (await query<BookingRow>(sql, [quoteId]))[0];
}
export async function getBooking(account: AccountActor, quoteId: string) {
  const quote = await authorizedQuote(account, quoteId);
  const row = await bookingRow(quoteId);
  return { quote, booking: snapshot(row) };
}
export async function getBookingForm(account: AccountActor, quoteId: string) {
  const { quote, booking } = await getBooking(account, quoteId);
  const config = booking.state === 'pending' || booking.state === 'confirmed' ? null
    : await bookingConfig(hubDestination(quote.hiredContractorId!));
  const carried = config ? await savedBookingScope(quoteId,quote.hiredContractorId!,config.itemCatalog) : null;
  return { booking, config, initial: {
    ...quote.jobDetails, name: quote.consumerName ?? '', email: quote.consumerEmail ?? '',
    phone: quote.consumerPhone ?? '', notes: '', selectedItems: carried?.selectedItems ?? [], contactMethod: 'email',
  } };
}
export async function availableQuoteTimes(account: AccountActor, quoteId: string, raw: unknown, fetcher: typeof fetch = fetch) {
  const { quote, booking } = await getBooking(account, quoteId);
  if (booking.state === 'pending' || booking.state === 'confirmed' || quote.status !== 'hired') {
    throw new BookingError(409, 'This request already has a saved booking. Check its confirmation first.');
  }
  const input = parseBookingInput(raw);
  if (await isSpecialtyQuote(quoteId)) {
    const config = await bookingConfig(hubDestination(quote.hiredContractorId!));
    assertCarriedItems(input,await savedBookingScope(quoteId,quote.hiredContractorId!,config.itemCatalog));
  }
  const params = new URLSearchParams({ date: input.date, serviceId: input.serviceId,
    items: JSON.stringify(input.selectedItems), city: input.city, state: input.state });
  const data = await hubRequest(hubDestination(quote.hiredContractorId!), '/api/booking/availability', { query: params }, fetcher);
  if (data.date !== input.date || !Array.isArray(data.slots) ||
      data.slots.some(slot => typeof slot !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot))) {
    throw new BookingError(503, 'Available times could not be loaded. Please try again.');
  }
  return { slots: data.slots as string[], timezone: typeof data.timezone === 'string' ? data.timezone : null };
}
async function prepareBooking(account: AccountActor, quoteId: string, raw: unknown, retry: boolean, expectedContractor:string|null, carried: Awaited<ReturnType<typeof savedBookingScope>>) {
  return withTransaction(async client => {
    await client.query('SELECT id FROM quote_requests WHERE id=$1 FOR UPDATE', [quoteId]);
    const quote = await authorizedQuote(account, quoteId, client);
    let row = await bookingRow(quoteId, client);
    if (row?.state === 'confirmed') return { row, send: false };
    if (quote.status !== 'hired') throw new BookingError(409, 'This request is not ready for a new appointment.');
    const leaseId = randomUUID();
    if (row?.state === 'pending') {
      if (!retry && !isDeepStrictEqual(parseBookingInput(raw), row.input)) {
        throw new BookingError(409, 'A booking is already being confirmed. Retry the saved request without changing its details.');
      }
      if (row.lease_until && new Date(row.lease_until).getTime() > Date.now()) return { row, send: false };
      await client.query("UPDATE quote_hub_bookings SET lease_id=$2, lease_until=now()+interval '90 seconds', updated_at=now() WHERE quote_request_id=$1", [quoteId, leaseId]);
      return { row: { ...row, lease_id: leaseId }, send: true };
    }
    if (retry) throw new BookingError(409, 'There is no pending booking to retry.');
    if(quote.hiredContractorId!==expectedContractor)throw new BookingError(409,'The selected business changed. Reload the appointment form.');
    const input = parseBookingInput(raw);
    assertCarriedItems(input,carried);
    const destination = hubDestination(quote.hiredContractorId!);
    const photos = await listQuotePhotos(quoteId, client);
    const notes = ['Marketplace request: ' + quoteId, 'Requested service: ' + quote.service,
      carried?.notes ?? quote.description, input.notes].filter(Boolean).join('\n');
    if (notes.length > 5000) throw new BookingError(400, 'The combined job description and appointment notes exceed 5,000 characters. Contact the business to arrange this appointment.');
    const payload: HubPayload = { ...input, requestId: randomUUID(), externalEstimateId: 'marketplace:' + quoteId,
      notes,
      photos: photos.map(photo => photo.url) };
    const saved = await client.query<BookingRow>(
      `INSERT INTO quote_hub_bookings
        (quote_request_id, request_id, contractor_id, destination, payload, input, state, lease_id, lease_until)
       VALUES($1,$2,$3,$4,$5,$6,'pending',$7,now()+interval '90 seconds')
       ON CONFLICT (quote_request_id) DO UPDATE SET
        request_id=EXCLUDED.request_id, contractor_id=EXCLUDED.contractor_id,
        destination=EXCLUDED.destination, payload=EXCLUDED.payload, input=EXCLUDED.input,
        state='pending', receipt=NULL, error_message=NULL, lease_id=EXCLUDED.lease_id,
        lease_until=EXCLUDED.lease_until, updated_at=now()
       RETURNING *`,
      [quoteId,payload.requestId,quote.hiredContractorId,JSON.stringify(destination),JSON.stringify(payload),JSON.stringify(input),leaseId]);
    row = saved.rows[0];
    await client.query('UPDATE quote_requests SET consumer_name=$2,consumer_email=$3,consumer_phone=$4,job_details=$5 WHERE id=$1',
      [quoteId,input.name,input.email,input.phone,JSON.stringify({ address: input.address, city: input.city, state: input.state, zip: input.zip })]);
    return { row, send: true };
  });
}
export async function bookQuote(
  account: AccountActor, quoteId: string, raw: unknown, retry = false, fetcher: typeof fetch = fetch,
): Promise<BookingSnapshot> {
  const current = await getBooking(account,quoteId);
  let carried: Awaited<ReturnType<typeof savedBookingScope>> = null;
  if (!retry && current.booking.state !== 'pending' && current.booking.state !== 'confirmed' && await isSpecialtyQuote(quoteId)) {
    const config = await bookingConfig(hubDestination(current.quote.hiredContractorId!));
    carried = await savedBookingScope(quoteId,current.quote.hiredContractorId!,config.itemCatalog);
  }
  const prepared = await prepareBooking(account, quoteId, raw, retry, current.quote.hiredContractorId, carried);
  const row = prepared.row;
  if (!prepared.send) return snapshot(row);
  try {
    // No database transaction/lock is held while the Hub reserves its appointment.
    const result = bookingReceipt(await hubRequest(row.destination, '/api/booking', { payload: row.payload }, fetcher), row.payload);
    await withTransaction(async client => {
      await client.query('SELECT id FROM quote_requests WHERE id=$1 FOR UPDATE', [quoteId]);
      const current = await bookingRow(quoteId, client);
      if (!current || current.request_id !== row.request_id) throw new BookingError(409, 'The booking request changed. Contact the business.');
      const quote = await getQuoteRequest(quoteId, client);
      if (!quote || quote.hiredContractorId !== row.contractor_id) throw new BookingError(409, 'The selected business changed. Contact the business.');
      await client.query("UPDATE quote_hub_bookings SET state='confirmed', receipt=$2, error_message=NULL, lease_id=NULL, lease_until=NULL, updated_at=now() WHERE quote_request_id=$1",
        [quoteId,JSON.stringify(result)]);
      await client.query("UPDATE quote_requests SET status='scheduled' WHERE id=$1 AND status='hired'", [quoteId]);
    });
  } catch (error) {
    const definitive = error instanceof HubRejection;
    const message = error instanceof BookingError ? error.message : 'The booking result could not be confirmed. Retry this same request.';
    // A stale sender may not overwrite a newer attempt or a confirmed receipt.
    await query(`UPDATE quote_hub_bookings SET state=$4,error_message=$5,lease_id=NULL,lease_until=NULL,updated_at=now()
      WHERE quote_request_id=$1 AND request_id=$2 AND lease_id=$3 AND state='pending'`,
      [quoteId,row.request_id,row.lease_id,definitive ? 'rejected' : 'pending',message]);
  }
  return snapshot(await bookingRow(quoteId));
}
