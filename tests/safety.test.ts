import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateUrl } from "../src/core/launchqa/packages/policy/src/network.js";

describe("URL safety", () => {
  it("rejects http URLs in public-staging mode", () => {
    const verdict = evaluateUrl("http://example.com/", { mode: "public-staging" });
    assert.equal(verdict.ok, false);
  });

  it("rejects localhost", () => {
    const verdict = evaluateUrl("https://localhost/", { mode: "public-staging" });
    assert.equal(verdict.ok, false);
  });

  it("accepts public https", () => {
    const verdict = evaluateUrl("https://example.com/", { mode: "public-staging" });
    assert.equal(verdict.ok, true);
  });

  it("rejects credentials in URL", () => {
    const verdict = evaluateUrl("https://user:pass@example.com/", { mode: "public-staging" });
    assert.equal(verdict.ok, false);
  });
});