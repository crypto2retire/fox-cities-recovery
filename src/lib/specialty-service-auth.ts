import { createHash, timingSafeEqual } from "node:crypto";
import { SpecialtyError } from "./specialty-contract";
export function authorizeSpecialty(request: Request, requireOwner = true) {
  if (process.env.SPECIALTY_INTAKE_ENABLED !== "true")
    throw new SpecialtyError(503, "Estimates are not available yet");
  const key = process.env.SPECIALTY_SITE_SERVICE_KEY ?? "";
  const supplied = request.headers.get("authorization") ?? "";
  if (
    key.length < 32 ||
    !timingSafeEqual(
      createHash("sha256")
        .update("Bearer " + key)
        .digest(),
      createHash("sha256").update(supplied).digest(),
    )
  )
    throw new SpecialtyError(401, "Unauthorized");
  const secret = request.headers.get("x-intake-secret") ?? "";
  if (requireOwner && !/^[a-f0-9]{64}$/.test(secret))
    throw new SpecialtyError(404, "Draft not found");
  return {
    sourceSite: "junkremoval.net",
    secretHash: createHash("sha256").update(secret).digest("hex"),
  };
}
export async function boundedBody(request: Request, max = 32_000) {
  if (Number(request.headers.get("content-length") ?? 0) > max)
    throw new SpecialtyError(413, "Request too large");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) throw new SpecialtyError(413, "Request too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
export async function specialtyJson(request: Request) {
  try {
    return JSON.parse(Buffer.from(await boundedBody(request)).toString());
  } catch (e) {
    if (e instanceof SpecialtyError) throw e;
    throw new SpecialtyError(400, "Invalid JSON");
  }
}
export async function specialtyResponse(work: () => Promise<unknown>) {
  try {
    return Response.json(await work(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    const known = e instanceof SpecialtyError;
    return Response.json(
      {
        error: known ? e.message : "The saved draft is temporarily unavailable",
      },
      {
        status: known ? e.status : 503,
        headers: {
          "Cache-Control": "no-store",
          ...(known && e.status === 429 ? { "Retry-After": "86400" } : {}),
        },
      },
    );
  }
}
