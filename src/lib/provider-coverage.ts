import { query, withTransaction } from './db';
import { eligibleProvider, parsePolicy, parseProviderEvidence, httpsEvidence, type ProviderEvidence, type RecommendationPolicy } from './provider-eligibility';
import { hubDestination } from './hub-booking';

export type ProviderCard = {id:string; name:string; city:string; state:string; ownership:string;
  ownershipEvidenceUrl:string; ownershipCheckedAt:string; reviews:{source:string;rating:number;count:number;url:string;checkedAt:string}[];
  website:string|null; claimed:boolean; bookingAvailable:boolean};
export async function recommendationPolicy(): Promise<RecommendationPolicy|null> {
  const [p] = await query<{enabled:boolean;minimum_rating:string|null;minimum_count:number|null;freshness_days:number|null}>('SELECT * FROM specialty_recommendation_policy WHERE singleton');
  if (!p?.enabled) return null;
  return parsePolicy({enabled:true,minimumRating:Number(p.minimum_rating),minimumCount:p.minimum_count,freshnessDays:p.freshness_days});
}
export async function findEligibleProviders(zip:string, now = new Date()): Promise<ProviderCard[]> {
  if (!/^\d{5}$/.test(zip)) throw new Error('Enter a five-digit ZIP code');
  const policy = await recommendationPolicy();
  if (!policy) return [];
  const rows = await query<{id:string;name:string;city:string;state:string;website:string|null;ownership:ProviderEvidence['ownership'];
    ownership_url:string;ownership_checked_at:Date;coverage_checked_at:Date;source:string;rating:string;review_count:number;source_url:string;checked_at:Date;claimed:boolean}>(`
    SELECT c.id,c.name,c.city,c.website,e.*,r.source,r.rating,r.review_count,r.source_url,r.checked_at,
    EXISTS(SELECT 1 FROM accounts a WHERE a.listing_id=c.id AND a.role='business' AND a.verification_status='verified') AS claimed
    FROM contractors c JOIN specialty_provider_evidence e ON e.contractor_id=c.id
    JOIN specialty_provider_zips z ON z.contractor_id=c.id AND z.zip=$1
    JOIN specialty_provider_reviews r ON r.contractor_id=c.id
    WHERE c.category='junk-removal' AND c.verification_status IS DISTINCT FROM 'rejected'`,[zip]);
  const cards = new Map<string,ProviderCard>();
  for (const r of rows) {
    const evidence:ProviderEvidence = {id:r.id,ownership:r.ownership,ownershipEvidenceUrl:r.ownership_url,
      ownershipCheckedAt:r.ownership_checked_at?.toISOString()??null,zips:[zip],coverageCheckedAt:r.coverage_checked_at?.toISOString()??null,
      rating:Number(r.rating),reviewCount:r.review_count,reviewCheckedAt:r.checked_at?.toISOString()??null,reviewSource:r.source,reviewSourceUrl:r.source_url};
    if (!eligibleProvider(evidence,zip,now,policy).eligible) continue;
    let card = cards.get(r.id);
    if (!card) {
      let bookingAvailable=false;
      try { hubDestination(r.id); bookingAvailable=r.claimed; } catch { /* A request remains possible without Hub. */ }
      card={id:r.id,name:r.name,city:r.city,state:r.state,ownership:r.ownership,ownershipEvidenceUrl:r.ownership_url,
        ownershipCheckedAt:evidence.ownershipCheckedAt!,reviews:[],website:httpsEvidence(r.website)?r.website:null,claimed:r.claimed,bookingAvailable};
      cards.set(r.id,card);
    }
    card.reviews.push({source:r.source,rating:Number(r.rating),count:r.review_count,url:r.source_url,checkedAt:r.checked_at.toISOString()});
  }
  const compare = (a:{rating:number;count:number;source:string},b:{rating:number;count:number;source:string}) => b.rating-a.rating || b.count-a.count || a.source.localeCompare(b.source);
  for (const c of cards.values()) c.reviews.sort(compare);
  return [...cards.values()].sort((a,b) => b.reviews[0].rating-a.reviews[0].rating || b.reviews[0].count-a.reviews[0].count || a.id.localeCompare(b.id));
}
export async function saveProviderEvidence(id:string, raw:unknown, state:string) {
  const p = parseProviderEvidence(raw);
  if (p.id !== id || !/^[A-Z]{2}$/.test(state)) throw new Error('Invalid provider or state');
  await withTransaction(async c => {
    await c.query(`INSERT INTO specialty_provider_evidence(contractor_id,ownership,ownership_url,ownership_checked_at,state,coverage_checked_at)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(contractor_id) DO UPDATE SET ownership=$2,ownership_url=$3,ownership_checked_at=$4,state=$5,coverage_checked_at=$6`,
      [id,p.ownership,p.ownershipEvidenceUrl,p.ownershipCheckedAt,state,p.coverageCheckedAt]);
    await c.query('DELETE FROM specialty_provider_zips WHERE contractor_id=$1',[id]);
    for (const zip of p.zips) await c.query('INSERT INTO specialty_provider_zips VALUES($1,$2)',[id,zip]);
    if (p.reviewSource && p.rating !== null && p.reviewCount !== null && p.reviewSourceUrl && p.reviewCheckedAt) {
      await c.query(`INSERT INTO specialty_provider_reviews VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(contractor_id,source) DO UPDATE SET rating=$3,review_count=$4,source_url=$5,checked_at=$6`,
        [id,p.reviewSource,p.rating,p.reviewCount,p.reviewSourceUrl,p.reviewCheckedAt]);
    }
  });
}
