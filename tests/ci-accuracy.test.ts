import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyCiAccuracyFindings, isDefiniteBrokenLinkStatus } from "../src/prelaunch/ci-accuracy.js";
import type { StructuredFinding } from "../src/prelaunch/structured-findings.js";

describe("ci accuracy", () => {
  it("treats only 404, 410 and 5xx as definite broken links", () => {
    assert.equal(isDefiniteBrokenLinkStatus(404), true);
    assert.equal(isDefiniteBrokenLinkStatus(410), true);
    assert.equal(isDefiniteBrokenLinkStatus(500), true);
    assert.equal(isDefiniteBrokenLinkStatus(403), false);
    assert.equal(isDefiniteBrokenLinkStatus(429), false);
  });

  it("drops noindex on non-discovered utility paths", () => {
    const finding: StructuredFinding = {
      checkId: "noindex",
      ruleId: "launch.hidden.noindex_meta_robots",
      severity: "warning",
      pageUrl: "https://example.com/404",
      description: "noindex",
      fix: "fix",
      ignored: false,
      failsBuild: false,
    };
    const out = applyCiAccuracyFindings([finding], {
      discoveredPageUrls: ["https://example.com/", "https://example.com/404"],
    });
    assert.equal(out.length, 0);
  });

  it("keeps noindex on discovered marketing pages", () => {
    const finding: StructuredFinding = {
      checkId: "noindex",
      ruleId: "launch.hidden.noindex_meta_robots",
      severity: "warning",
      pageUrl: "https://example.com/docs",
      description: "noindex",
      fix: "fix",
      ignored: false,
      failsBuild: false,
    };
    const out = applyCiAccuracyFindings([finding], {
      discoveredPageUrls: ["https://example.com/docs"],
    });
    assert.equal(out.length, 1);
  });
});