import { isIP } from 'node:net';
import { BookingError, type BookingConfig, type BookingReceipt, type HubDestination, type HubPayload, record } from './booking-contract';

export function trustedOrigin(raw: string | undefined): string {
  try {
    const url = new URL(raw ?? '');
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || url.port || isIP(url.hostname) || !url.hostname.includes('.') ||
        /(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)) throw new Error();
    return url.origin;
  } catch { throw new BookingError(503, 'Online scheduling is not configured for this business.'); }
}
export function hubDestination(contractorId: string, env: NodeJS.ProcessEnv = process.env): HubDestination {
  let mapping: Record<string, unknown>;
  try { mapping = record(JSON.parse(env.BUSINESS_HUB_COMPANIES ?? '{}')); }
  catch { throw new BookingError(503, 'Online scheduling is not configured for this business.'); }
  const slug = Object.hasOwn(mapping, contractorId) ? mapping[contractorId] : null;
  if (typeof slug !== 'string' || slug.length < 3 || slug.length > 63 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || ['admin','api','assets','health','login','platform'].includes(slug)) {
    throw new BookingError(503, 'This business has not enabled online scheduling. Contact them in this conversation.');
  }
  return { origin: trustedOrigin(env.BUSINESS_HUB_ORIGIN), companySlug: slug };
}
export class HubRejection extends BookingError {}

export async function hubRequest(
  destination: HubDestination, path: '/api/booking' | '/api/booking/config' | '/api/booking/availability',
  options: { payload?: HubPayload; query?: URLSearchParams } = {}, fetcher: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  // Destination is server-configured or a frozen snapshot of that configuration.
  const origin = trustedOrigin(destination.origin);
  const url = origin + path + (options.query ? '?' + options.query.toString() : '');
  let response: Response;
  let data: Record<string, unknown>;
  try {
    response = await fetcher(url, {
      method: options.payload ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-ctc-company-site-slug': destination.companySlug },
      body: options.payload ? JSON.stringify(options.payload) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    // Bound response parsing and never return provider bodies or stack traces.
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 512_000) throw new Error();
        chunks.push(part.value);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    data = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch { throw new BookingError(503, 'The booking result could not be confirmed. Retry this same request to check it.'); }
  if (!response.ok) {
    const message = typeof data.error === 'string' ? data.error : '';
    // These are definitive validation/slot rejections, not ambiguous transport failures.
    const unavailableSlot = ['That time was just booked. Please choose another slot.',
      'That time is no longer available. Please choose another slot.',
      'That date is outside the current scheduling window'].includes(message);
    if (response.status === 400 || (response.status === 409 && unavailableSlot)) {
      throw new HubRejection(response.status, response.status === 409
        ? 'That appointment is no longer available. Choose another available date and time.'
        : 'The business could not accept these booking details. Check the service, items, address, and available time.');
    }
    throw new BookingError(503, 'The booking result could not be confirmed. Retry this same request to check it.');
  }
  return data;
}
export function bookingReceipt(data: Record<string, unknown>, payload: HubPayload): BookingReceipt {
  const estimate = data.estimate && typeof data.estimate === 'object' ? data.estimate as Record<string, unknown> : {};
  if (data.success !== true || !Number.isSafeInteger(data.jobId) || Number(data.jobId) <= 0 ||
      typeof data.reference !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.reference) ||
      data.date !== payload.date || data.time !== payload.time || typeof data.service !== 'string' ||
      typeof data.cancellationPolicy !== 'string' ||
      typeof estimate.durationMinutes !== 'number' || !Number.isFinite(estimate.durationMinutes) || estimate.durationMinutes <= 0 ||
      typeof estimate.cubicYards !== 'number' || !Number.isFinite(estimate.cubicYards) || estimate.cubicYards <= 0) {
    throw new BookingError(503, 'The business has not returned a valid booking confirmation. Retry this same request.');
  }
  return { success: true, reference: data.reference, jobId: Number(data.jobId), date: payload.date,
    time: payload.time, service: data.service, cancellationPolicy: data.cancellationPolicy,
    estimate: { cubicYards: estimate.cubicYards, durationMinutes: estimate.durationMinutes } };
}
export async function bookingConfig(destination: HubDestination): Promise<BookingConfig> {
  const data = await hubRequest(destination, '/api/booking/config');
  if (data.enabled !== true || typeof data.timezone !== 'string' || !Array.isArray(data.services) || !Array.isArray(data.itemCatalog)) {
    throw new BookingError(503, 'Online scheduling is currently unavailable for this business.');
  }
  const services = data.services.map(value => record(value)).filter(value => typeof value.id === 'string' && typeof value.name === 'string');
  const items = data.itemCatalog.map(value => record(value)).filter(value => typeof value.id === 'string' && typeof value.name === 'string' && typeof value.cubicYards === 'number');
  return { enabled: true, timezone: data.timezone, cancellationPolicy: String(data.cancellationPolicy ?? ''),
    services: services.map(item => ({ id: String(item.id), name: String(item.name) })),
    itemCatalog: items.map(item => ({ id: String(item.id), name: String(item.name), cubicYards: Number(item.cubicYards) })) };
}
