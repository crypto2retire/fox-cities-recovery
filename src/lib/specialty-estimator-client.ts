import { randomUUID } from "node:crypto";
import { query, withTransaction } from "./db";
import {
  readIntake,
  readIntakePhoto,
  lockedIntake,
  takeQuota,
} from "./specialty-intakes";
import { SpecialtyError } from "./specialty-contract";
import { trustedOrigin } from "./hub-booking";
export async function estimateHub(path: string, body?: unknown) {
  // Estimate analysis can run independently of the booking Hub. Keep the
  // existing Hub settings as a fallback for older deployments.
  const origin = trustedOrigin(
    process.env.SPECIALTY_ESTIMATOR_ORIGIN ?? process.env.BUSINESS_HUB_ORIGIN,
  );
  const key =
    process.env.SPECIALTY_ESTIMATOR_SERVICE_KEY ??
    process.env.SPECIALTY_HUB_SERVICE_KEY ??
    "";
  if (key.length < 32)
    throw new SpecialtyError(503, "Estimates are not configured");
  let response: Response;
  try {
    response = await fetch(origin + "/api/specialty/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
    });
  } catch {
    throw new SpecialtyError(
      503,
      "Your draft is saved. Check the estimate again.",
    );
  }
  if (!response.ok)
    throw new SpecialtyError(
      response.status === 409 ? 409 : 503,
      "Your draft is saved. The estimate could not be confirmed.",
    );
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 1000000)
        throw new SpecialtyError(503, "Invalid estimator response");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
export async function specialtyCatalog() {
  return estimateHub("catalog");
}
export async function requestEstimate(
  id: string,
  hash: string,
  revision: number,
  pollOnly = false,
  retry = false,
) {
  const snapshot = await readIntake(id, hash);
  if (snapshot.revision !== revision)
    throw new SpecialtyError(
      409,
      "Your draft changed. Reload the saved version.",
    );
  const existing = (
    await query<{ job_id: string | null; state: string; result: unknown }>(
      "SELECT * FROM specialty_intake_estimates WHERE intake_id=$1 AND revision=$2",
      [id, revision],
    )
  )[0];
  if (existing?.state === "complete")
    return { state: "complete", result: existing.result };
  if (pollOnly && !existing) return { state: "not_started" };
  if (pollOnly && !existing?.job_id) return { state: "submission_pending" };
  if (retry && existing?.job_id && existing.state === "needs_retry") {
    await takeQuota(
      "analysis:junkremoval.net",
      Number(process.env.SPECIALTY_DAILY_ESTIMATES ?? 0),
    );
    await estimateHub(
      "estimates/" + encodeURIComponent(existing.job_id) + "/retry",
      {},
    );
  }
  if (!existing) {
    await takeQuota(
      "analysis:junkremoval.net",
      Number(process.env.SPECIALTY_DAILY_ESTIMATES ?? 0),
    );
    await query(
      "INSERT INTO specialty_intake_estimates(intake_id,revision,request_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [id, revision, randomUUID()],
    );
  }
  let result;
  if (existing?.job_id)
    result = await estimateHub(
      "estimates/" + encodeURIComponent(existing.job_id),
    );
  else {
    const images = await Promise.all(
      snapshot.photoIds.map(async (photo) =>
        (await readIntakePhoto(id, hash, photo)).bytes.toString("base64"),
      ),
    );
    result = await estimateHub("estimates", {
      intakeId: id,
      revision,
      zip: snapshot.zip,
      catalogRevision: snapshot.catalogRevision,
      scope: snapshot.scope,
      photoIds: snapshot.photoIds,
      images,
    });
  }
  if (typeof result.jobId !== "string" || !/^[-a-f0-9]{36}$/.test(result.jobId))
    throw new SpecialtyError(503, "Invalid estimate receipt");
  await withTransaction(async (c) => {
    const row = await lockedIntake(c, id, hash);
    if (row.current_revision !== revision)
      throw new SpecialtyError(
        409,
        "Your draft changed. Reload the saved version.",
      );
    if (
      result.state === "complete" &&
      (result.result?.intakeId !== id || result.result?.revision !== revision)
    )
      throw new SpecialtyError(503, "Estimate revision mismatch");
    await c.query(
      "UPDATE specialty_intake_estimates SET job_id=$3,state=$4,result=$5,updated_at=now() WHERE intake_id=$1 AND revision=$2",
      [
        id,
        revision,
        result.jobId,
        result.state,
        result.state === "complete" ? JSON.stringify(result.result) : null,
      ],
    );
  });
  return result;
}
