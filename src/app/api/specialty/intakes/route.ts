import {
  authorizeSpecialty,
  specialtyJson,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { createIntake, takeQuota } from "@/lib/specialty-intakes";
import { object, SpecialtyError } from "@/lib/specialty-contract";
import { createHash } from "node:crypto";
import { specialtyCatalog } from "@/lib/specialty-estimator-client";
export async function POST(request: Request) {
  return specialtyResponse(async () => {
    const auth = authorizeSpecialty(request);
    const body = object(await specialtyJson(request), ["requestId", "zip"]);
    const ip = request.headers.get("x-specialty-client-ip");
    if (!ip || ip.length > 100)
      throw new SpecialtyError(400, "Client identity required");
    await takeQuota(
      "create:" + auth.sourceSite,
      Number(process.env.SPECIALTY_DAILY_INTAKES ?? 0),
    );
    await takeQuota(
      "create-ip:" + createHash("sha256").update(ip).digest("hex"),
      20,
    );
    // Catalog revision is server-owned; estimator publishes the current revision through the Hub adapter.
    const revision = (await specialtyCatalog()).revision;
    if (typeof revision !== "string" || !revision)
      throw new SpecialtyError(503, "The item catalog is not configured");
    return createIntake(
      auth.sourceSite,
      String(body.requestId),
      String(body.zip),
      auth.secretHash,
      revision,
    );
  });
}
