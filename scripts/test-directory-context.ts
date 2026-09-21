import assert from "node:assert/strict";
import { test } from "node:test";
import {
  eligibleInContext,
  resolveSearchLocation,
} from "../src/lib/directory-context";
test("general discovery does not impose a disaster date or invent Wisconsin", () => {
  const p = {
    id: "new",
    ownership: "locally-owned" as const,
    zips: ["54911"],
    ownershipEvidenceUrl: "https://example.com/about",
    ownershipCheckedAt: "2026-09-01",
    coverageCheckedAt: "2026-09-01",
    rating: 4.8,
    reviewCount: 25,
    reviewCheckedAt: "2026-09-01",
    reviewSource: "test",
    reviewSourceUrl: "https://example.com/reviews",
    establishedAt: "2026-08-15",
  };
  const options = {
    now: new Date("2026-09-20"),
    policy: {
      enabled: true,
      minimumRating: 4.5,
      minimumCount: 10,
      freshnessDays: 180,
    },
  };
  assert.equal(
    eligibleInContext(p, { kind: "general", zip: "54911" }, options),
    true,
  );
  assert.equal(
    eligibleInContext(
      p,
      {
        kind: "recovery",
        city: "Menasha",
        state: "WI",
        occurredAt: "2026-07-27",
      },
      options,
    ),
    false,
  );
  assert.deepEqual(resolveSearchLocation({ city: "Madison", state: "AL" }), {
    city: "Madison",
    state: "AL",
  });
  assert.equal(resolveSearchLocation({}), null);
  assert.equal(resolveSearchLocation({ city: "Madison" }), null);
});
