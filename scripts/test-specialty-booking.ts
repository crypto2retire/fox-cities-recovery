import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBookingScope } from "../src/lib/specialty-booking-scope";
import {
  emptyScope,
  type EstimateSnapshot,
} from "../src/lib/specialty-contract";
const snapshot: EstimateSnapshot = {
  intakeId: "test",
  revision: 2,
  sourceSite: "junkremoval.net",
  zip: "54911",
  catalogRevision: "v1",
  scope: { ...emptyScope(), selections: [{ itemId: "sofa", quantity: 2 }] },
  photoIds: [],
  volumeLowCy: 2,
  volumeHighCy: 2,
  price: { status: "unavailable", reason: "no_rates" },
};
const mapping = [
  { catalogItemId: "sofa", hubItemId: "hub-sofa", catalogRevision: "v1" },
];
test("booking carries every quantity and rejects incomplete or stale mappings", () => {
  const ready = resolveBookingScope(snapshot, mapping, [
    { id: "hub-sofa", cubicYards: 1 },
  ]);
  assert.equal(ready.status, "ready");
  if (ready.status === "ready") {
    assert.deepEqual(ready.selectedItems, [{ id: "hub-sofa", quantity: 2 }]);
    assert.match(ready.notes, /revision 2/);
  }
  assert.equal(
    resolveBookingScope(snapshot, [], [{ id: "hub-sofa", cubicYards: 1 }])
      .status,
    "review_required",
  );
  assert.equal(
    resolveBookingScope(snapshot, mapping, []).status,
    "review_required",
  );
  assert.equal(
    resolveBookingScope(
      {
        ...snapshot,
        scope: {
          ...snapshot.scope,
          unlisted: [{ label: "Piano", quantity: 1 }],
        },
      },
      mapping,
      [{ id: "hub-sofa", cubicYards: 1 }],
    ).status,
    "review_required",
  );
  assert.equal(
    resolveBookingScope({ ...snapshot, catalogRevision: "v2" }, mapping, [
      { id: "hub-sofa", cubicYards: 1 },
    ]).status,
    "review_required",
  );
});
