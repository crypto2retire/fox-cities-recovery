import { verifyAccountToken, accountCookieFromHeader } from "./accounts";
import { SpecialtyError } from "./specialty-contract";
export function intakeSession(request: Request) {
  const cookie = request.headers.get("cookie");
  const account = verifyAccountToken(accountCookieFromHeader(cookie) ?? "");
  if (!account)
    throw new SpecialtyError(401, "Sign in to review your saved request");
  const pending =
    cookie?.match(/(?:^|;\s*)specialty_pending=([a-f0-9]{64})(?:;|$)/)?.[1] ??
    "";
  return { account, pending };
}
