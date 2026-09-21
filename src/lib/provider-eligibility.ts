export type RecommendationPolicy = {enabled:boolean; minimumRating:number; minimumCount:number; freshnessDays:number};
export type ProviderEvidence = {
  id:string; ownership:'locally-owned'|'family-owned'|'unknown'|'corporate';
  ownershipEvidenceUrl:string|null; ownershipCheckedAt:string|null;
  zips:string[]; coverageCheckedAt:string|null;
  rating:number|null; reviewCount:number|null; reviewCheckedAt:string|null;
  reviewSource:string|null; reviewSourceUrl:string|null;
};
export function httpsEvidence(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
}
function record(value:unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid evidence');
  return value as Record<string,unknown>;
}
export function parsePolicy(raw:unknown): RecommendationPolicy {
  const p = record(raw);
  if (Object.keys(p).some(k => !['enabled','minimumRating','minimumCount','freshnessDays'].includes(k)) ||
    typeof p.enabled !== 'boolean' || typeof p.minimumRating !== 'number' || !Number.isFinite(p.minimumRating) ||
    p.minimumRating < 0 || p.minimumRating > 5 || !Number.isSafeInteger(p.minimumCount) || Number(p.minimumCount) < 1 ||
    !Number.isSafeInteger(p.freshnessDays) || Number(p.freshnessDays) < 1 || Number(p.freshnessDays) > 730) throw new Error('Invalid recommendation policy');
  return p as RecommendationPolicy;
}
export function parseProviderEvidence(raw:unknown): ProviderEvidence {
  const p = record(raw);
  const keys = ['id','ownership','ownershipEvidenceUrl','ownershipCheckedAt','zips','coverageCheckedAt','rating','reviewCount','reviewCheckedAt','reviewSource','reviewSourceUrl'];
  if (Object.keys(p).some(k => !keys.includes(k)) || keys.some(k => !(k in p)) ||
    typeof p.id !== 'string' || !p.id || p.id.length > 200 ||
    !['locally-owned','family-owned','unknown','corporate'].includes(String(p.ownership)) ||
    !Array.isArray(p.zips) || p.zips.length > 1000 || p.zips.some(z => typeof z !== 'string' || !/^\d{5}$/.test(z)) || new Set(p.zips).size !== p.zips.length ||
    (p.rating !== null && (typeof p.rating !== 'number' || !Number.isFinite(p.rating) || p.rating < 0 || p.rating > 5)) ||
    (p.reviewCount !== null && (!Number.isSafeInteger(p.reviewCount) || Number(p.reviewCount) < 0)) ||
    (p.reviewSource !== null && (typeof p.reviewSource !== 'string' || !p.reviewSource.trim() || p.reviewSource.length > 100))) throw new Error('Invalid provider evidence');
  for (const k of ['ownershipEvidenceUrl','reviewSourceUrl']) if (p[k] !== null && !httpsEvidence(p[k])) throw new Error('Evidence URLs must use HTTPS');
  for (const k of ['ownershipCheckedAt','coverageCheckedAt','reviewCheckedAt']) {
    if (p[k] !== null && (typeof p[k] !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*Z)?$/.test(p[k] as string) || !Number.isFinite(Date.parse(p[k] as string)))) throw new Error('Invalid evidence date');
  }
  return p as ProviderEvidence;
}
export function eligibleProvider(p:ProviderEvidence, zip:string, now:Date, policy:RecommendationPolicy): {eligible:boolean;reasons:string[]} {
  const reasons:string[] = [];
  try { parsePolicy(policy); parseProviderEvidence(p); } catch { return {eligible:false,reasons:['invalid_evidence']}; }
  const fresh = (date:string|null) => date !== null && Date.parse(date) <= now.getTime() && Date.parse(date) >= now.getTime() - policy.freshnessDays * 86400000;
  if (!policy.enabled) reasons.push('policy_disabled');
  if (!['locally-owned','family-owned'].includes(p.ownership) || !httpsEvidence(p.ownershipEvidenceUrl) || !fresh(p.ownershipCheckedAt)) reasons.push('ownership_unverified');
  if (!/^\d{5}$/.test(zip) || !p.zips.includes(zip) || !fresh(p.coverageCheckedAt)) reasons.push('coverage_unverified');
  if (p.rating === null || p.rating < policy.minimumRating || p.reviewCount === null || p.reviewCount < policy.minimumCount ||
    !p.reviewSource || !httpsEvidence(p.reviewSourceUrl) || !fresh(p.reviewCheckedAt)) reasons.push('reviews_unverified');
  return {eligible:reasons.length === 0,reasons};
}
