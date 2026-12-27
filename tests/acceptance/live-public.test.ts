import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseRunOptions } from "../../src/prelaunch/options.js";
import { runPrelaunchCheck } from "../../src/prelaunch/run.js";
import { chromiumAvailable } from "../../src/prelaunch/browser.js";

const LIVE = process.env.RUN_LIVE === "1";

describe("live public sites", { skip: !LIVE }, () => {
  it("example.com passes with default gate", async () => {
    if (!(await chromiumAvailable())) {
      return;
    }
    const options = parseRunOptions({
      url: "https://example.com",
      confirmPermission: true,
      failOnIncomplete: false,
      maxPages: 1,
      timeoutSeconds: 120,
      installBrowser: "false",
    });
    const result = await runPrelaunchCheck(options);
    assert.equal(result.ok, true);
    if (result.ok) {
      const failing = result.findings.filter((f) => f.failsBuild);
      assert.equal(failing.length, 0, `unexpected failures: ${failing.map((f) => f.description).join("; ")}`);
    }
  });

  it("https://www.iana.org/domains/example returns a report", async () => {
    if (!(await chromiumAvailable())) {
      return;
    }
    const options = parseRunOptions({
      url: "https://www.iana.org/domains/example",
      confirmPermission: true,
      failOnIncomplete: false,
      maxPages: 1,
      timeoutSeconds: 120,
      installBrowser: "false",
    });
    const result = await runPrelaunchCheck(options);
    assert.equal(result.ok, true);
  });
});