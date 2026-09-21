import { NextResponse } from "next/server";
import { stageHandoff } from "@/lib/specialty-handoff";
import { boundedBody, specialtyResponse } from "@/lib/specialty-service-auth";
import { trustedOrigin } from "@/lib/hub-booking";
export async function POST(request: Request) {
  try {
    if (
      request.headers.get("origin") !==
      trustedOrigin(process.env.SPECIALTY_SITE_ORIGIN)
    )
      return Response.json({ error: "Invalid source" }, { status: 403 });
    const form = new URLSearchParams(
      Buffer.from(await boundedBody(request, 2048)).toString(),
    );
    const pending = await stageHandoff(form.get("code") ?? "");
    const response = NextResponse.redirect(
      new URL(
        "/intake/review",
        trustedOrigin(process.env.MARKETPLACE_PUBLIC_ORIGIN),
      ),
      303,
    );
    response.cookies.set("specialty_pending", pending, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 86400,
    });
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch (e) {
    return specialtyResponse(async () => {
      throw e;
    });
  }
}
