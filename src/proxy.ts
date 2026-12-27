import { NextResponse, type NextRequest } from 'next/server';
import { query } from './lib/db';

export const config = { matcher: '/contractors/:id' };

// Redirect before rendering so even streamed profile pages send an HTTP 308.
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname.split('/')[2];
  if (!path) return NextResponse.next();
  let id: string;
  try { id = decodeURIComponent(path); } catch { return NextResponse.next(); }
  const [match] = await query<{ target_id: string }>(
    'SELECT target_id FROM listing_redirects WHERE old_id=$1', [id]
  );
  if (!match) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = '/contractors/' + encodeURIComponent(match.target_id);
  const response = NextResponse.redirect(url, 308);
  // Clients must check again in case an administrator reverses the merge.
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
