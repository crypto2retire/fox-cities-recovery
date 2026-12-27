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
  const history = await query<{
    id: string; old_id: string; kept_id: string; retired_name: string; kept_name: string;
    merged_at: string; undone_at: string | null; review_count: number; location_count: number;
    blocked: string | null; target_id: string | null;
  }>(`SELECT h.id::text,h.old_id,h.kept_id,h.retired->>'name' retired_name,
      h.kept_before->>'name' kept_name,h.merged_at,h.undone_at,
      cardinality(h.review_ids) review_count,cardinality(h.location_ids) location_count,
      r.target_id,
      CASE WHEN h.undone_at IS NOT NULL THEN NULL
        WHEN h.kept_after IS NULL THEN 'Incomplete historical data. Manual review required.'
        WHEN r.target_id IS DISTINCT FROM h.kept_id OR EXISTS (
          SELECT FROM listing_merge_history n WHERE n.id>h.id AND n.undone_at IS NULL
            AND h.kept_id IN (n.kept_id,n.old_id)
        ) THEN 'Undo the newer merge involving this listing first.'
      END blocked
    FROM listing_merge_history h LEFT JOIN listing_redirects r ON r.old_id=h.old_id
    ORDER BY h.id DESC`);
  return {
    listings: rows.map(row => ({ ...rowToContractor(row), version: row.version })),
    pairs, history,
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
    await client.query(`INSERT INTO listing_merge_history
        (old_id,kept_id,retired,kept_before,prior_aliases,merged_at)
      SELECT old_id,target_id,retired,kept_before,
        ARRAY(SELECT old_id FROM listing_redirects WHERE target_id=$1),merged_at
      FROM listing_redirects WHERE old_id=$1`, [retire]);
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
    await client.query(`WITH moved_reviews AS (
        UPDATE reviews SET contractor_id=$1 WHERE contractor_id=$2 RETURNING id
      ), moved_locations AS (
        UPDATE business_locations SET contractor_id=$1 WHERE contractor_id=$2 RETURNING id
      )
      UPDATE listing_merge_history SET kept_after=(SELECT to_jsonb(c) FROM contractors c WHERE id=$1),
        review_ids=ARRAY(SELECT id FROM moved_reviews),location_ids=ARRAY(SELECT id FROM moved_locations)
      WHERE old_id=$2 AND undone_at IS NULL`, args);
    await client.query('DELETE FROM contractors WHERE id=$1', [retire]);
  });
}

// Only undo fields the merge touched. Preserve subsequent edits to the survivor.
// These column names are fixed here and never supplied by the request.
const mergeFields = [
  'phone','email','website','address','city','state','year_established','description',
  'logo','facebook_url','instagram_url','services','rating','review_count',
  'content_themes','strengths','weaknesses','last_scanned','scan_source',
];

export async function undoMerge(id: string) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id)) throw new ReviewConflict('Invalid merge.');
  return withTransaction(async client => {
    await lockDirectory(client);
    const { rows: [event] } = await client.query<{
      old_id:string; kept_id:string; prior_aliases:string[]; review_ids:string[]; location_ids:string[];
    }>(`SELECT old_id,kept_id,prior_aliases,review_ids,location_ids
      FROM listing_merge_history h WHERE id=$1 AND undone_at IS NULL AND kept_after IS NOT NULL
      AND NOT EXISTS (SELECT FROM listing_merge_history n WHERE n.id>h.id AND n.undone_at IS NULL
        AND h.kept_id IN (n.kept_id,n.old_id)) FOR UPDATE`, [id]);
    if (!event) throw new ReviewConflict('Refresh merge history. Undo the latest related merge first.');
    const {old_id: old, kept_id: kept} = event;
    const target = await client.query(`SELECT c.id FROM contractors c JOIN listing_redirects r
      ON r.target_id=c.id WHERE r.old_id=$1 AND c.id=$2 FOR UPDATE`, [old,kept]);
    if (!target.rowCount) throw new ReviewConflict('The redirect has changed. Refresh merge history.');

    const restored = await client.query(`INSERT INTO contractors
      SELECT (jsonb_populate_record(NULL::contractors,retired)).*
      FROM listing_merge_history WHERE id=$1 ON CONFLICT (id) DO NOTHING`, [id]);
    if (!restored.rowCount) throw new ReviewConflict('The original URL is already in use.');

    const assignments = mergeFields.map(field => {
      const check = field === 'rating' || field === 'review_count'
        ? '(c.rating,c.review_count) IS NOT DISTINCT FROM (after_row.rating,after_row.review_count)'
        : `c.${field} IS NOT DISTINCT FROM after_row.${field}`;
      return `${field}=CASE WHEN ${check} THEN before_row.${field} ELSE c.${field} END`;
    });
    await client.query(`UPDATE contractors c SET ${assignments.join(',')},updated_at=now()
      FROM listing_merge_history h,
        LATERAL jsonb_populate_record(NULL::contractors,h.kept_before) before_row,
        LATERAL jsonb_populate_record(NULL::contractors,h.kept_after) after_row
      WHERE h.id=$1 AND c.id=h.kept_id`, [id]);

    for (const [table,ids] of [['reviews',event.review_ids],['business_locations',event.location_ids]] as const) {
      const moved = await client.query(`UPDATE ${table} SET contractor_id=$1
        WHERE contractor_id=$2 AND id=ANY($3::text[])`, [old,kept,ids]);
      if (moved.rowCount !== ids.length) throw new ReviewConflict('Linked records changed. Nothing was restored.');
    }
    const aliases = await client.query(`UPDATE listing_redirects SET target_id=$1
      WHERE target_id=$2 AND old_id=ANY($3::text[])`, [old,kept,event.prior_aliases]);
    if (aliases.rowCount !== event.prior_aliases.length) throw new ReviewConflict('A related redirect changed. Nothing was restored.');
    await client.query('DELETE FROM listing_redirects WHERE old_id=$1', [old]);
    await client.query('UPDATE listing_merge_history SET undone_at=now() WHERE id=$1', [id]);
  });
}
