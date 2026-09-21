import {
  authorizeSpecialty,
  boundedBody,
  specialtyResponse,
} from "@/lib/specialty-service-auth";
import { saveIntakePhoto, readIntakePhoto } from "@/lib/specialty-intakes";
import { SpecialtyError } from "@/lib/specialty-contract";
type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  return specialtyResponse(async () => {
    const a = authorizeSpecialty(request);
    const bytes = await boundedBody(request, 5 * 1024 * 1024 + 16384);
    const form = await new Response(bytes, {
      headers: { "Content-Type": request.headers.get("content-type") ?? "" },
    }).formData();
    const file = form.get("photo");
    if (!(file instanceof File))
      throw new SpecialtyError(422, "Choose a photo");
    return saveIntakePhoto(
      (await context.params).id,
      a.secretHash,
      Number(form.get("revision")),
      file,
    );
  });
}
export async function GET(request: Request, context: Context) {
  try {
    const a = authorizeSpecialty(request);
    const p = await readIntakePhoto(
      (await context.params).id,
      a.secretHash,
      new URL(request.url).searchParams.get("photoId") ?? "",
    );
    return new Response(new Uint8Array(p.bytes), {
      headers: {
        "Content-Type": p.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return specialtyResponse(async () => {
      throw e;
    });
  }
}
