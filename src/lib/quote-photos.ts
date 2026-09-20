import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import sharp from 'sharp';
import type { PoolClient } from 'pg';
import { query, withTransaction } from './db';
import { BookingError } from './booking-contract';
import { trustedOrigin } from './hub-booking';

const MAX_BYTES = 5 * 1024 * 1024;
export const PHOTO_LIMIT = 12;
export interface QuotePhoto { id: string; filename: string; url: string }
function photoKey(): string {
  const key = process.env.MARKETPLACE_PHOTO_SIGNING_KEY ?? '';
  if (key.length < 32) throw new BookingError(503, 'Photo storage is not configured.');
  return key;
}
function signature(id: string): string {
  return createHmac('sha256', photoKey()).update('quote-photo:' + id).digest('hex');
}
export function quotePhotoUrl(id: string): string {
  return trustedOrigin(process.env.MARKETPLACE_PUBLIC_ORIGIN) + '/api/quote-photos/' + id + '?token=' + signature(id);
}
export function validPhotoToken(id: string, token: string): boolean {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(signature(id), 'hex'), Buffer.from(token, 'hex'));
}
export async function listQuotePhotos(quoteId: string, client?: PoolClient): Promise<QuotePhoto[]> {
  const sql = 'SELECT id, filename FROM quote_photos WHERE quote_request_id=$1 ORDER BY created_at,id';
  const rows = client ? (await client.query<{id:string; filename:string}>(sql, [quoteId])).rows
    : await query<{id:string; filename:string}>(sql, [quoteId]);
  return rows.map(row => ({ ...row, url: quotePhotoUrl(row.id) }));
}
export async function saveQuotePhoto(quoteId: string, accountId: string, file: File): Promise<QuotePhoto[]> {
  photoKey();
  trustedOrigin(process.env.MARKETPLACE_PUBLIC_ORIGIN);
  if (file.size < 1 || file.size > MAX_BYTES || !['image/jpeg','image/png','image/webp'].includes(file.type)) {
    throw new BookingError(400, 'Upload a JPG, PNG, or WebP photo no larger than 5 MB.');
  }
  let bytes: Buffer;
  try {
    // Decode rather than trust MIME labels; strip EXIF/location metadata and bound decoded pixels.
    bytes = await sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 40_000_000 })
      .rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 }).toBuffer();
  } catch { throw new BookingError(400, 'This image could not be read. Choose a JPG, PNG, or WebP photo.'); }
  if (bytes.length > MAX_BYTES) throw new BookingError(400, 'This photo is too large.');
  const digest = createHash('sha256').update(bytes).digest('hex');
  return withTransaction(async client => {
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const quote = (await client.query('SELECT consumer_id,status FROM quote_requests WHERE id=$1 FOR UPDATE', [quoteId])).rows[0];
    if (!quote || quote.consumer_id !== accountId) throw new BookingError(403, 'Only the customer can upload request photos.');
    const frozen = (await client.query("SELECT 1 FROM quote_hub_bookings WHERE quote_request_id=$1 AND state IN ('pending','confirmed')", [quoteId])).rowCount;
    if (frozen || ['scheduled','done'].includes(quote.status)) throw new BookingError(409, 'Photos are saved with your booking. Contact the business to add more.');
    const duplicate = (await client.query('SELECT 1 FROM quote_photos WHERE quote_request_id=$1 AND content_hash=$2', [quoteId, digest])).rowCount;
    if (duplicate) return listQuotePhotos(quoteId, client);
    const count = (await client.query('SELECT count(*)::int AS count FROM quote_photos WHERE quote_request_id=$1', [quoteId])).rows[0].count;
    const used = (await client.query('SELECT coalesce(sum(octet_length(p.bytes)),0)::bigint AS size FROM quote_photos p JOIN quote_requests q ON q.id=p.quote_request_id WHERE q.consumer_id=$1', [accountId])).rows[0].size;
    if (count >= PHOTO_LIMIT || Number(used) + bytes.length > 100 * 1024 * 1024) throw new BookingError(400, 'Photo storage limit reached. Use up to 12 photos per request.');
    const filename = file.name.replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0,150) || 'Job photo';
    await client.query('INSERT INTO quote_photos(id,quote_request_id,filename,mime_type,bytes,content_hash) VALUES($1,$2,$3,$4,$5,$6)',
      [randomUUID(), quoteId, filename, 'image/jpeg', bytes, digest]);
    return listQuotePhotos(quoteId, client);
  });
}
