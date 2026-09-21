import { intakeSession } from "@/lib/intake-session";
import { pendingIntake } from "@/lib/specialty-handoff";
import { query } from "@/lib/db";
import { SpecialtyError, uuid } from "@/lib/specialty-contract";
export async function GET(request: Request) {
  try {
    const { account, pending } = intakeSession(request);
    const draft = await pendingIntake(pending);
    if (draft.account_id && draft.account_id !== account.accountId)
      throw new SpecialtyError(403, "Request belongs to another account");
    const id = uuid(new URL(request.url).searchParams.get("id") ?? "");
    if (!draft.snapshot.photoIds.includes(id))
      throw new SpecialtyError(404, "Photo not found");
    const row = (
      await query<{ bytes: Buffer }>(
        "SELECT bytes FROM specialty_intake_photos WHERE id=$1 AND intake_id=$2",
        [id, draft.snapshot.intakeId],
      )
    )[0];
    if (!row) throw new SpecialtyError(404, "Photo not found");
    return new Response(new Uint8Array(row.bytes), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return Response.json(
      { error: "Photo unavailable" },
      {
        status: e instanceof SpecialtyError ? e.status : 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
