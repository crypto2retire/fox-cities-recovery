import { NextRequest } from 'next/server';
import { validPhotoToken } from '@/lib/quote-photos';
import { query } from '@/lib/db';
import { bookingError, bookingJson } from '../../quotes/_access';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    if (!validPhotoToken(id, request.nextUrl.searchParams.get('token') ?? '')) return bookingJson({ error: 'Photo not found.' }, 404);
    const [photo] = await query<{bytes:Buffer; mime_type:string}>('SELECT bytes,mime_type FROM quote_photos WHERE id=$1', [id]);
    if (!photo) return bookingJson({ error: 'Photo not found.' }, 404);
    return new Response(new Uint8Array(photo.bytes), { headers: {
      'Content-Type': photo.mime_type, 'Content-Length': String(photo.bytes.length),
      'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline; filename="job-photo.jpg"',
    } });
  } catch (error) { return bookingError(error); }
}
