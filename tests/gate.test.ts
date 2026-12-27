import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyGate } from "../src/prelaunch/gate.js";
import type { StructuredFinding } from "../src/prelaunch/structured-findings.js";

function finding(partial: Partial<StructuredFinding>): StructuredFinding {
  return {
    checkId: "noindex",
    ruleId: "launch.hidden.noindex_meta_robots",
    severity: "warning",
    pageUrl: "https://example.com/",
    description: "noindex",
    fix: "fix",
    ignored: false,
    failsBuild: false,
    ...partial,
  };
}

describe("gate", () => {
  it("fails noindex by default via always-fail", () => {
    const out = applyGate([finding({})], {
      mode: "production",
      failOn: "errors",
      alwaysFail: ["noindex"],
      ignore: [],
    });
    assert.equal(out[0]?.failsBuild, true);
  });

  it("passes noindex in preview mode", () => {
    const out = applyGate([finding({})], {
      mode: "preview",
      failOn: "errors",
      alwaysFail: ["noindex"],
      ignore: [],
    });
    assert.equal(out[0]?.failsBuild, false);
  });

  it("fail-on none ignores always-fail", () => {
    const out = applyGate([finding({ severity: "error", checkId: "title" })], {
      mode: "production",
      failOn: "none",
      alwaysFail: ["title"],
      ignore: [],
    });
    assert.equal(out[0]?.failsBuild, false);
  });

  it("never fails form_missing", () => {
    const out = applyGate(
      [
        finding({
          checkId: "contact_form_setup",
          ruleId: "form_missing",
          severity: "info",
        }),
      ],
      { mode: "production", failOn: "errors", alwaysFail: ["contact_form_setup"], ignore: [] },
    );
    assert.equal(out[0]?.failsBuild, false);
  });
});