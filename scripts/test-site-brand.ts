import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSiteBrand } from "../src/lib/site-brand";
test("development label is explicit and configured public URLs are validated", () => {
  assert.equal(resolveSiteBrand({}).name, "Local Services");
  assert.equal(resolveSiteBrand({}).developmentLabel, true);
  assert.equal(
    resolveSiteBrand({
      SITE_NAME: "Chosen name",
      SITE_ORIGIN: "https://example.com",
    }).developmentLabel,
    false,
  );
  assert.throws(() => resolveSiteBrand({ SITE_ORIGIN: "javascript:alert(1)" }));
});
