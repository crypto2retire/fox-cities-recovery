import { intakeSession } from "@/lib/intake-session";
import { pendingIntake, confirmHandoff } from "@/lib/specialty-handoff";
import { specialtyJson, specialtyResponse } from "@/lib/specialty-service-auth";
import { SpecialtyError } from "@/lib/specialty-contract";
import { trustedOrigin } from "@/lib/hub-booking";
export async function GET(request: Request) {
  return specialtyResponse(async () => {
    const { account, pending } = intakeSession(request);
    const draft = await pendingIntake(pending);
    if (draft.account_id && draft.account_id !== account.accountId)
      throw new SpecialtyError(403, "This request belongs to another account");
    return draft;
  });
}
export async function POST(request: Request) {
  return specialtyResponse(async () => {
    if (request.headers.get("origin") !== trustedOrigin(process.env.MARKETPLACE_PUBLIC_ORIGIN))
      throw new SpecialtyError(403, "Invalid origin");
    const { account, pending } = intakeSession(request);
    return confirmHandoff(
      account.accountId,
      pending,
      await specialtyJson(request),
    );
  });
}
