import { query, withTransaction } from './db';
import { rowToContractor } from './data-store';
import { lockDirectory, reviewReasons } from './listing-identity.mjs';

export class ReviewConflict extends Error {}

export async function duplicateReport() {
  const rows = await query<Parameters<typeof rowToContractor>[0] & { version: string }>(
    "SELECT *, xmin::text AS version FROM contractors WHERE verification_status IS DISTINCT FROM 'rejected' ORDER BY name,id"
  );
  const dismissed = await query<{first_id:string; second_id:string}>(`
    SELECT d.first_id,d.second_id FROM distinct_listings d
    JOIN contractors a ON a.id=d.first_id AND a.xmin::text=d.first_version
    JOIN contractors b ON b.id=d.second_id AND b.xmin::text=d.second_version`);
  const pairs = [];
  for (const [i, a] of rows.entries()) {
    for (const b of rows.slice(i + 1)) {
      const reasons = reviewReasons(a, b) as string[];
      if (!reasons.length) continue;
      const [first, second] = [a.id, b.id].sort();
      if (!dismissed.some(d => d.first_id === first && d.second_id === second)) {
        pairs.push({ first, second, reasons });
      }
    }
  }
  const redirects = await query<{old_id:string; target_id:string}>(
    'SELECT old_id,target_id FROM listing_redirects ORDER BY merged_at DESC LIMIT 10'
  );
  return {
    listings: rows.map(row => ({ ...rowToContractor(row), version: row.version })),
    pairs, redirects,
  };
}

export type ReviewAction = {
  action: 'merge' | 'distinct';
  keep: string;
  retire: string;
  keepVersion: string;
  retireVersion: string;
};

export async function decidePair(input: ReviewAction) {
  const { keep, retire, keepVersion, retireVersion, action } = input;
  const ids = [keep, retire];
  if (!['merge','distinct'].includes(action) || keep === retire ||
      !ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id))) {
    throw new ReviewConflict('Choose two different listings.');
  }
  return withTransaction(async client => {
    await lockDirectory(client);
    const { rows } = await client.query<{id:string; version:string}>(
      `SELECT id,xmin::text AS version FROM contractors WHERE id=ANY($1::text[])
       AND verification_status IS DISTINCT FROM 'rejected' ORDER BY id FOR UPDATE`,
      [ids]
    );
    if (rows.length !== 2 || !rows.every(r => r.version === (r.id === keep ? keepVersion : retireVersion))) {
      throw new ReviewConflict('A listing changed. Refresh the dashboard and compare again.');
    }
    if (action === 'distinct') {
      const [a,b] = ids.sort();
      await client.query(`INSERT INTO distinct_listings VALUES ($1,$2,$3,$4)
        ON CONFLICT (first_id,second_id) DO UPDATE SET first_version=$3,second_version=$4`,
        [a,b,a === keep ? keepVersion : retireVersion,b === keep ? keepVersion : retireVersion]);
      return;
    }

    // Never grant an account access to another company's private conversations,
    // quotes, ownership evidence or bookings by moving its listing ID.
    const { rows: [links] } = await client.query(`
      SELECT EXISTS(SELECT FROM accounts WHERE listing_id=$1)
        OR EXISTS(SELECT FROM business_ownership_claims WHERE contractor_id=$1)
        OR EXISTS(SELECT FROM quote_request_businesses WHERE contractor_id=$1)
        OR EXISTS(SELECT FROM quote_requests WHERE hired_contractor_id=$1)
        OR EXISTS(SELECT FROM quote_hub_bookings WHERE contractor_id=$1)
        OR EXISTS(SELECT FROM messages WHERE sender_contractor_id=$1)
        OR EXISTS(SELECT FROM specialty_provider_evidence WHERE contractor_id=$1)
        OR EXISTS(SELECT FROM specialty_catalog_mapping WHERE contractor_id=$1)
        OR EXISTS(SELECT FROM specialty_handoffs WHERE provider_ids ? $1) AS protected`, [retire]);
    if (links.protected) {
      throw new ReviewConflict('The listing to retire has linked accounts, claims, customer records or provider data. Keep that listing or resolve those records first.');
    }

    const args = [keep, retire];
    await client.query(`INSERT INTO listing_redirects(old_id,target_id,retired,kept_before)
      SELECT b.id,a.id,to_jsonb(b),to_jsonb(a) FROM contractors a, contractors b
      WHERE a.id=$1 AND b.id=$2`, args);
    await client.query('UPDATE listing_redirects SET target_id=$1 WHERE target_id=$2', args);
    await client.query(`
      UPDATE contractors a SET
        phone=coalesce(nullif(a.phone,''),b.phone),
        email=coalesce(nullif(a.email,''),b.email),
        website=coalesce(nullif(a.website,''),b.website),
        address=coalesce(nullif(a.address,''),b.address),
        city=coalesce(nullif(a.city,''),b.city),
        state=coalesce(a.state,b.state),
        year_established=coalesce(a.year_established,b.year_established),
        description=coalesce(nullif(a.description,''),b.description),
        logo=coalesce(a.logo,b.logo),
        facebook_url=coalesce(nullif(a.facebook_url,''),b.facebook_url),
        instagram_url=coalesce(nullif(a.instagram_url,''),b.instagram_url),
        services=(SELECT coalesce(jsonb_agg(item ORDER BY pos),'[]'::jsonb)
          FROM (SELECT item,min(ord) pos FROM jsonb_array_elements(a.services || b.services)
            WITH ORDINALITY AS elements(item,ord) GROUP BY item) unique_items),
        rating=coalesce(a.rating,b.rating),
        review_count=CASE WHEN a.rating IS NULL THEN b.review_count ELSE a.review_count END,
        updated_at=now()
      FROM contractors b WHERE a.id=$1 AND b.id=$2`, args);
    await client.query('UPDATE reviews SET contractor_id=$1 WHERE contractor_id=$2', args);
    await client.query('UPDATE business_locations SET contractor_id=$1 WHERE contractor_id=$2', args);
    await client.query('DELETE FROM contractors WHERE id=$1', [retire]);
  });
}
