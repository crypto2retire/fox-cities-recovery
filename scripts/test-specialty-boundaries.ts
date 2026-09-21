import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  authorizeSpecialty,
  boundedBody,
  specialtyResponse,
} from "../src/lib/specialty-service-auth";
import { takeQuota } from "../src/lib/specialty-intakes";
import { query, getPool } from "../src/lib/db";
const target = new URL(process.env.DATABASE_URL ?? "");
if (target.hostname !== "127.0.0.1" || !target.pathname.endsWith("_test"))
  throw Error("Disposable database required");
async function main() {
  const key = "synthetic-service-key-for-boundary-test";
  const bucket = "boundary-test:" + randomUUID();
  try {
    process.env.SPECIALTY_INTAKE_ENABLED = "false";
    process.env.SPECIALTY_SITE_SERVICE_KEY = key;
    assert.throws(
      () => authorizeSpecialty(new Request("https://example.test")),
      { status: 503 },
    );
    process.env.SPECIALTY_INTAKE_ENABLED = "true";
    assert.throws(
      () => authorizeSpecialty(new Request("https://example.test")),
      { status: 401 },
    );
    assert.throws(
      () =>
        authorizeSpecialty(
          new Request("https://example.test", {
            headers: { authorization: "Bearer " + key },
          }),
        ),
      { status: 404 },
    );
    assert.equal(
      authorizeSpecialty(
        new Request("https://example.test", {
          headers: {
            authorization: "Bearer " + key,
            "x-intake-secret": "a".repeat(64),
          },
        }),
      ).sourceSite,
      "junkremoval.net",
    );
    const large = new Request("https://example.test", {
      method: "POST",
      body: "x".repeat(33000),
    });
    await assert.rejects(boundedBody(large), { status: 413 });
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => takeQuota(bucket, 2)),
    );
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 2);
    const response = await specialtyResponse(() => takeQuota(bucket, 2));
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("Retry-After"), "86400");
    console.log(
      "PASS: disabled service, bearer and possession boundaries, bounded bodies and atomic persistent quotas",
    );
  } finally {
    await query("DELETE FROM specialty_quotas WHERE bucket=$1", [bucket]);
    await getPool().end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
