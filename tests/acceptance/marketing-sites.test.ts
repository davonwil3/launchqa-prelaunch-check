import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseRunOptions } from "../../src/prelaunch/options.js";
import { runCheckFlow } from "../../src/run-check.js";

const LIVE = process.env.RUN_MARKETING_ACCEPTANCE === "1";

const MARKETING_SITES = [
  { name: "tailwindcss.com", url: "https://tailwindcss.com" },
  { name: "ui.shadcn.com", url: "https://ui.shadcn.com" },
  { name: "vercel.com", url: "https://vercel.com" },
] as const;

describe("marketing site CLI acceptance", {
  timeout: 600_000,
  skip: !LIVE,
  concurrency: 1,
}, () => {
  for (const site of MARKETING_SITES) {
    it(`${site.name} exits 0 with zero build failures (max 10 pages)`, async () => {
      const options = parseRunOptions({
        url: site.url,
        confirmPermission: true,
        maxPages: 10,
        timeoutSeconds: 600,
        failOnIncomplete: false,
        installBrowser: "false",
      });
      const outcome = await runCheckFlow(options, { installBrowser: false });
      const warnings =
        outcome.jsonReport?.findings.filter((f) => f.severity === "warning" && !f.ignored) ?? [];
      process.stderr.write(
        `\n[${site.name}] exit=${outcome.exitCode} errors=${outcome.outputs.errorCount} warnings=${outcome.outputs.warningCount} failing=${outcome.outputs.failingCount}\n`,
      );
      if (warnings.length > 0) {
        process.stderr.write(
          `[${site.name}] warnings:\n${warnings.map((w) => `  - [${w.checkId}] ${w.pageUrl ?? "site"}: ${w.description}`).join("\n")}\n`,
        );
      }
      const failing =
        outcome.jsonReport?.findings.filter((f) => f.failsBuild) ??
        [];
      if (failing.length > 0) {
        process.stderr.write(
          `[${site.name}] failures:\n${failing.map((f) => `  - [${f.checkId}] ${f.pageUrl ?? "site"}: ${f.description}`).join("\n")}\n`,
        );
      }
      assert.equal(outcome.exitCode, 0, `${site.name} should exit 0`);
      assert.equal(failing.length, 0, `${site.name} should have zero build failures`);
    });
  }
});