import {
  authorizeSpecialty,
  specialtyJson,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { createHandoff, providerIds } from "@/lib/specialty-handoff";
import { object } from "@/lib/specialty-contract";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    const b = object(await specialtyJson(request), ["revision", "providerIds"]);
    return createHandoff(
      (await params).id,
      a.secretHash,
      Number(b.revision),
      providerIds(b.providerIds),
    );
  });
}
