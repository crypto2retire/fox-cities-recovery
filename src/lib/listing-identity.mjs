// Also used by the standalone Node seed script. Lock before reading so a
// concurrent insert must commit before the next directory snapshot is taken.
export async function lockDirectory(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('donelocal:listing-create'))");
  const result = await client.query(
    `SELECT id,name,phone,email,website,address,city,facebook_url,instagram_url,scan_source,verified,
      ARRAY(SELECT old_id FROM listing_redirects WHERE target_id=contractors.id) AS aliases,
      ARRAY(SELECT retired->>'name' FROM listing_redirects WHERE target_id=contractors.id) AS former_names
      FROM contractors ORDER BY verified DESC,id`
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
  if (b.aliases?.includes(a.id)) return 'retired listing URL';
  if (company(a.name) && b.former_names?.some(name => company(name) === company(a.name))) return 'former business name';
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

// Broader review signals never block creation on their own.
export function reviewReasons(a, b) {
  const reasons = new Set();
  const exact = duplicateReason(a, b);
  if (exact) reasons.add('Same ' + exact);
  if (site(a.website) && site(a.website) === site(b.website)) reasons.add('Same website');
  if (street(a.address) && street(a.address) === street(b.address)) reasons.add('Same street address');
  const x = company(a.name), y = company(b.name);
  if (x && x === y) reasons.add('Same business name');
  else if (Math.min(x.length, y.length) >= 6) {
    const pairs = name => new Set(Array.from(name.slice(1), (_, i) => name.slice(i, i + 2)));
    const left = pairs(x), right = pairs(y);
    const overlap = [...left].filter(pair => right.has(pair)).length;
    if (x.startsWith(y) || y.startsWith(x) || 2 * overlap / (left.size + right.size) >= 0.82) {
      reasons.add('Similar business names');
    }
  }
  return [...reasons];
}

export class DuplicateListingError extends Error {
  constructor(listing, reason) {
    super('An existing listing matches this ' + reason + '.');
    this.name = 'DuplicateListingError';
    this.listing = { id: listing.id, name: listing.name, city: listing.city };
  }
}
