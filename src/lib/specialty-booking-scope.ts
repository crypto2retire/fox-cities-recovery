import { query } from "./db";
import type { EstimateSnapshot } from "./specialty-contract";
import { BookingError, type BookingInput } from "./booking-contract";
type Mapping = {
  catalogRevision: string;
  catalogItemId: string;
  hubItemId: string;
};
export async function isSpecialtyQuote(id: string) {
  return (
    (await query("SELECT 1 FROM specialty_intakes WHERE quote_id=$1", [id]))
      .length > 0
  );
}
export function resolveBookingScope(
  snapshot: EstimateSnapshot,
  mappings: Mapping[],
  live: { id: string; cubicYards: number }[],
):
  | {
      status: "ready";
      selectedItems: { id: string; quantity: number }[];
      notes: string;
    }
  | { status: "review_required"; reason: string } {
  const review = {
    status: "review_required" as const,
    reason:
      "The business needs to review these items before reserving enough time. Your request and photos are saved.",
  };
  const scope = snapshot.scope;
  if (
    scope.unlisted.length ||
    !scope.selections.length ||
    scope.access.pickup !== "curbside" ||
    scope.access.stairs !== 0 ||
    scope.access.carry !== "under_50ft" ||
    (snapshot.price.status === "unavailable" &&
      snapshot.price.reason === "scope_review")
  )
    return review;
  const selectedItems = [];
  for (const item of scope.selections) {
    const mapping = mappings.find(
      (m) =>
        m.catalogRevision === snapshot.catalogRevision &&
        m.catalogItemId === item.itemId,
    );
    if (
      !mapping ||
      !live.some((i) => i.id === mapping.hubItemId && i.cubicYards > 0)
    )
      return review;
    selectedItems.push({ id: mapping.hubItemId, quantity: item.quantity });
  }
  if (new Set(selectedItems.map((i) => i.id)).size !== selectedItems.length)
    return review;
  return {
    status: "ready",
    selectedItems,
    notes: `JunkRemoval.net intake ${snapshot.intakeId}, revision ${snapshot.revision}\nAccess: ${scope.access.pickup}; stairs: ${scope.access.stairs}; carry: ${scope.access.carry}\n${scope.description}`,
  };
}
export async function savedBookingScope(
  quoteId: string,
  contractorId: string,
  live: { id: string; cubicYards: number }[],
) {
  const rows = await query<{ snapshot: EstimateSnapshot }>(
    `SELECT coalesce(e.result,r.snapshot) AS snapshot FROM specialty_intakes i JOIN specialty_intake_revisions r ON r.intake_id=i.id AND r.revision=i.current_revision LEFT JOIN specialty_intake_estimates e ON e.intake_id=i.id AND e.revision=i.current_revision AND e.state='complete' WHERE i.quote_id=$1`,
    [quoteId],
  );
  if (!rows.length) return null;
  const mappings = await query<Mapping>(
    'SELECT catalog_revision AS "catalogRevision",catalog_item_id AS "catalogItemId",hub_item_id AS "hubItemId" FROM specialty_catalog_mapping WHERE contractor_id=$1',
    [contractorId],
  );
  const resolved = resolveBookingScope(rows[0].snapshot, mappings, live);
  if (resolved.status === "review_required")
    throw new BookingError(409, resolved.reason);
  return resolved;
}
export function assertCarriedItems(
  input: BookingInput,
  carried: { selectedItems: { id: string; quantity: number }[] } | null,
) {
  if (
    carried &&
    JSON.stringify(
      [...input.selectedItems].sort((a, b) => a.id.localeCompare(b.id)),
    ) !==
      JSON.stringify(
        [...carried.selectedItems].sort((a, b) => a.id.localeCompare(b.id)),
      )
  )
    throw new BookingError(
      409,
      "The appointment must include every item from your saved request. Ask the business to review changes.",
    );
}
