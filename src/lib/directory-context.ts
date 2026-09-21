import {
  eligibleProvider,
  type ProviderEvidence,
  type RecommendationPolicy,
} from "./provider-eligibility";
export type DirectoryContext =
  | { kind: "general"; zip: string | null }
  | { kind: "recovery"; city: string; state: string; occurredAt: string };
export const generalContext: DirectoryContext = { kind: "general", zip: null };
export function resolveSearchLocation(input: {
  city?: string;
  state?: string;
}) {
  const city = input.city?.trim(),
    state = input.state?.trim().toUpperCase();
  return city &&
    city !== "all" &&
    city.length <= 120 &&
    state &&
    /^[A-Z]{2}$/.test(state)
    ? { city, state }
    : null;
}
export function eligibleInContext(
  provider: ProviderEvidence & { establishedAt?: string },
  context: DirectoryContext,
  options: { now: Date; policy: RecommendationPolicy },
) {
  const zip = context.kind === "general" ? context.zip : provider.zips[0];
  const { establishedAt, ...evidence } = provider;
  if (
    !zip ||
    !eligibleProvider(evidence, zip, options.now, options.policy).eligible
  )
    return false;
  if (context.kind === "general") return true;
  return (
    !!provider.establishedAt &&
    Number.isFinite(Date.parse(provider.establishedAt)) &&
    Date.parse(provider.establishedAt) < Date.parse(context.occurredAt)
  );
}
