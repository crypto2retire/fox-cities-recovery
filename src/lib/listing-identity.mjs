// Also used by the standalone Node seed script. Lock before reading so a
// concurrent insert must commit before the next directory snapshot is taken.
export async function lockDirectory(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('donelocal:listing-create'))");
  const result = await client.query(
    'SELECT id,name,phone,email,website,address,city,facebook_url,instagram_url,scan_source,verified FROM contractors ORDER BY verified DESC,id'
  );
  return result.rows;
}

function clean(value) {
  return String(value ?? '').trim().toLowerCase();
}

function company(value) {
  return clean(value).normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/(?:llc|incorporated|inc|corporation|corp|ltd)$/u, '');
}

function phone(value) {
  const digits = clean(value).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return digits.length === 10 ? digits : '';
}

function site(value) {
  const raw = clean(value);
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
    const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (!host.includes('.')) return '';
    if (/(^|\.)(facebook\.com|instagram\.com|google\.com|sites\.google\.com|yelp\.com|linktr\.ee|wixsite\.com|linkedin\.com)$/.test(host)) {
      const path = url.pathname.replace(/\/+$/, '');
      return path ? host + path : '';
    }
    return host;
  } catch { return ''; }
}

function street(value) {
  const line = clean(value).split(',')[0];
  return /^\d+\s/.test(line) ? line.replace(/[^a-z0-9]/g, '') : '';
}

export function duplicateReason(a, b) {
  if (a.id && a.id === b.id) return 'listing URL';
  if (a.id === 'cr-fochs-electrical-contractors-fox-crossing-wi' && b.id === 'cr-fochs-electrical') {
    return 'retired listing URL';
  }
  if (phone(a.phone) && phone(a.phone) === phone(b.phone)) return 'phone number';
  if (clean(a.email).includes('@') && clean(a.email) === clean(b.email)) return 'email';
  for (const field of ['facebook_url', 'instagram_url']) {
    if (site(a[field]) && site(a[field]) === site(b[field])) return 'social profile';
  }
  // Separate branches can share branding and a corporate website.
  if (street(a.address) && street(b.address) && street(a.address) !== street(b.address)
      && phone(a.phone) && phone(b.phone) && clean(a.city) && clean(b.city)
      && clean(a.city) !== clean(b.city)) return null;
  if (company(a.name) && company(a.name) === company(b.name)) return 'business name';
  if (site(a.website) && site(a.website) === site(b.website)) return 'website';
  return null;
}

export class DuplicateListingError extends Error {
  constructor(listing, reason) {
    super('An existing listing matches this ' + reason + '.');
    this.name = 'DuplicateListingError';
    this.listing = { id: listing.id, name: listing.name, city: listing.city };
  }
}
