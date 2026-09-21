import {
  authorizeSpecialty,
  specialtyJson,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { readIntake, updateIntake } from "@/lib/specialty-intakes";
import { object } from "@/lib/specialty-contract";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    return readIntake((await context.params).id, a.secretHash);
  });
}
export async function PATCH(request: Request, context: Context) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    const b = object(await specialtyJson(request), [
      "revision",
      "scope",
      "zip",
    ]);
    return updateIntake(
      (await context.params).id,
      a.secretHash,
      Number(b.revision),
      b.scope,
      b.zip as string | undefined,
    );
  });
}
