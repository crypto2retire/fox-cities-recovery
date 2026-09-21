import assert from "node:assert/strict";
import {
  createAccountToken,
  verifyAccountToken,
  accountCookieFromHeader,
} from "../src/lib/accounts";
process.env.SESSION_SECRET = "synthetic-test-session-secret";
const token = createAccountToken("test-consumer", "consumer");
assert.deepEqual(
  verifyAccountToken(
    accountCookieFromHeader(
      `other=x; account_session=${encodeURIComponent(token)}`,
    ) ?? "",
  ),
  { accountId: "test-consumer", role: "consumer" },
);
assert.equal(accountCookieFromHeader("account_session=%ZZ"), null);
console.log(
  "PASS: Next.js encoded account cookies preserve authenticated identity; malformed encoding rejected",
);
