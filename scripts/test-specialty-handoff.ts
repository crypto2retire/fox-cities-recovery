import assert from "node:assert/strict";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { createIntake } from "../src/lib/specialty-intakes";
import {
  createHandoff,
  stageHandoff,
  confirmHandoff,
} from "../src/lib/specialty-handoff";
import { query, getPool } from "../src/lib/db";
import { saveProviderEvidence } from "../src/lib/provider-coverage";
const target = new URL(process.env.DATABASE_URL ?? "");
if (target.hostname !== "127.0.0.1" || !target.pathname.endsWith("_test"))
  throw Error("Local test database required");
async function main() {
  const id = "test-" + randomUUID(),
    account = "consumer-" + randomUUID(),
    other = "consumer-" + randomUUID(),
    business = "business-" + randomUUID();
  let intake = "";
  const secret = createHash("sha256").update(randomBytes(32)).digest("hex");
  try {
    await query(
      "INSERT INTO accounts(id,email,password_hash,role) VALUES($1,$1,'test','consumer'),($2,$2,'test','consumer'),($3,$3,'test','business')",
      [account, other, business],
    );
    await query(
      "INSERT INTO contractors(id,name,category) VALUES($1,'Test provider','junk-removal')",
      [id],
    );
    const date = new Date().toISOString();
    await saveProviderEvidence(
      id,
      {
        id,
        ownership: "locally-owned",
        ownershipEvidenceUrl: "https://example.com",
        ownershipCheckedAt: date,
        zips: ["54911"],
        coverageCheckedAt: date,
        rating: 4.8,
        reviewCount: 50,
        reviewCheckedAt: date,
        reviewSource: "test",
        reviewSourceUrl: "https://example.com",
      },
      "WI",
    );
    await query(
      "UPDATE specialty_recommendation_policy SET enabled=true,minimum_rating=4.5,minimum_count=10,freshness_days=180",
    );
    const draft = await createIntake(
      "junkremoval.net",
      randomUUID(),
      "54911",
      secret,
      "test",
    );
    intake = draft.intakeId;
    const exchange = await createHandoff(intake, secret, 1, [id]);
    const pending = await stageHandoff(exchange.code);
    await assert.rejects(stageHandoff(exchange.code), { status: 410 });
    const input = {
      revision: 1,
      providerIds: [id],
      contact: {
        name: "Test Customer",
        email: "test@example.com",
        phone: "9205550100",
        address: "1 Main St",
        city: "Test",
        state: "WI",
      },
      consentVersion: "share-v1",
    };
    await assert.rejects(confirmHandoff(business, pending, input), {
      status: 403,
    });
    await assert.rejects(
      confirmHandoff(account, pending, { ...input, consentVersion: "" }),
      { status: 400 },
    );
    const outcomes = await Promise.all([
      confirmHandoff(account, pending, input),
      confirmHandoff(account, pending, input),
    ]);
    assert.equal(outcomes[0].quoteId, outcomes[1].quoteId);
    await assert.rejects(confirmHandoff(other, pending, input), {
      status: 403,
    });
    const quote = (
      await query<{ released_to: string }>(
        "SELECT released_to FROM quote_requests WHERE id=$1",
        [outcomes[0].quoteId],
      )
    )[0];
    assert.deepEqual(JSON.parse(quote.released_to), [id]);
    console.log(
      "PASS: handoff replay, role boundary, consent, concurrent confirmation and wrong-account retry",
    );
  } finally {
    await query("DELETE FROM specialty_intakes WHERE id=$1", [intake]);
    await query("DELETE FROM quote_requests WHERE consumer_id=$1", [account]);
    await query("DELETE FROM contractors WHERE id=$1", [id]);
    await query("DELETE FROM accounts WHERE id=ANY($1::text[])", [
      [account, other, business],
    ]);
    await query("UPDATE specialty_recommendation_policy SET enabled=false");
    await getPool().end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
