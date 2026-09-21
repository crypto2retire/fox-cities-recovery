import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import sharp from "sharp";
import { getPool, query } from "../src/lib/db";
import { parseScope, emptyScope } from "../src/lib/specialty-contract";
import {
  createIntake,
  updateIntake,
  readIntake,
  saveIntakePhoto,
  readIntakePhoto,
  cleanupIntakes,
} from "../src/lib/specialty-intakes";
const target = new URL(process.env.DATABASE_URL ?? "");
if (
  !["localhost", "127.0.0.1"].includes(target.hostname) ||
  !target.pathname.endsWith("_test")
)
  throw Error("Local test database required");
const hash = () => createHash("sha256").update(randomBytes(32)).digest("hex");
async function main() {
  const owner = hash(),
    other = hash(),
    request = randomUUID();
  let id = "";
  try {
    const initial = await createIntake(
      "junkremoval.net",
      request,
      "54911",
      owner,
      "catalog-test",
    );
    id = initial.intakeId;
    assert.equal(
      (
        await createIntake(
          "junkremoval.net",
          request,
          "54911",
          owner,
          "catalog-test",
        )
      ).intakeId,
      id,
    );
    await assert.rejects(
      createIntake("junkremoval.net", request, "54911", other, "catalog-test"),
      { status: 409 },
    );
    const scopeA = {
      ...emptyScope(),
      selections: [{ itemId: "sofa", quantity: 1 }],
    };
    assert.throws(() => parseScope({ ...scopeA, priceLow: 1 }), /Unsupported/);
    assert.throws(() =>
      parseScope({ ...scopeA, selections: [{ itemId: "sofa", quantity: 0 }] }),
    );
    assert.throws(() =>
      parseScope({
        ...scopeA,
        selections: [
          { itemId: "sofa", quantity: 1 },
          { itemId: "sofa", quantity: 2 },
        ],
      }),
    );
    const results = await Promise.allSettled([
      updateIntake(id, owner, 1, scopeA),
      updateIntake(id, owner, 1, { ...scopeA, description: "different" }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    await assert.rejects(readIntake(id, other), { status: 404 });
    const bytes = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#567" },
    })
      .png()
      .toBuffer();
    const file = new File([new Uint8Array(bytes)], "test.png", {
      type: "image/png",
    });
    const photo = await saveIntakePhoto(id, owner, 2, file);
    assert.equal(photo.revision, 3);
    assert.equal(photo.photoIds.length, 1);
    assert.equal((await saveIntakePhoto(id, owner, 3, file)).revision, 3);
    await assert.rejects(readIntakePhoto(id, other, photo.photoIds[0]), {
      status: 404,
    });
    assert.equal(
      (await readIntakePhoto(id, owner, photo.photoIds[0])).mime,
      "image/jpeg",
    );
    const invalid = new File(["not image"], "bad.png", { type: "image/png" });
    await assert.rejects(saveIntakePhoto(id, owner, 3, invalid), {
      status: 422,
    });
    await query(
      "UPDATE specialty_intakes SET expires_at=now()-interval '1 minute' WHERE id=$1",
      [id],
    );
    await assert.rejects(readIntake(id, owner), { status: 404 });
    await cleanupIntakes();
    assert.equal(
      (
        await query(
          "SELECT 1 FROM specialty_intake_photos WHERE intake_id=$1",
          [id],
        )
      ).length,
      0,
    );
    console.log(
      "PASS: intake idempotency, concurrent revision writes, private normalized photos, expiry and input validation",
    );
  } finally {
    if (id) await query("DELETE FROM specialty_intakes WHERE id=$1", [id]);
    await getPool().end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
