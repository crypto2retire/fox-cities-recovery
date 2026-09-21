import {
  authorizeSpecialty,
  specialtyJson,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { requestEstimate } from "@/lib/specialty-estimator-client";
import { object } from "@/lib/specialty-contract";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    const b = object(await specialtyJson(request), ["revision", "retry"]);
    return requestEstimate(
      (await params).id,
      a.secretHash,
      Number(b.revision),
      false,
      b.retry === true,
    );
  });
}
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    return requestEstimate(
      (await params).id,
      a.secretHash,
      Number(new URL(request.url).searchParams.get("revision")),
      true,
    );
  });
}
