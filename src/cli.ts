#!/usr/bin/env node
import { parseArgs } from "node:util";
import { parseRunOptions, OptionsError } from "./prelaunch/options.js";
import { runCheckFlow, runCheckFlowWithExecutionError } from "./run-check.js";
import { installChromium, installBrowserCommand } from "./prelaunch/browser.js";

const HELP = `launchqa-prelaunch-check — pre-launch website check for CI

Usage:
  launchqa-prelaunch-check <url> --confirm-permission [options]
  launchqa-prelaunch-check install-browser
  launchqa-prelaunch-check --help

Options:
  --confirm-permission       Required. Confirm you own or manage the site.
  --mode production|preview  Default: production
  --fail-on errors|warnings|none
  --always-fail <ids>        Comma-separated check IDs (default: noindex,robots_site,broken_links)
  --ignore <ids>
  --max-pages <1-10>         Default: 10
  --timeout-seconds <30-600> Default: 120
  --fail-on-incomplete       Default: true (pass --no-fail-on-incomplete to disable)
  --json <path|->            Write JSON report (use - for stdout only)
  --install-browser auto|false  CLI default: do not auto-install; use install-browser subcommand

Exit codes: 0 passed, 1 failing findings, 2 input/execution error, 130 interrupted
`;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (argv[0] === "install-browser") {
    await installChromium((line) => process.stderr.write(`${line}\n`));
    return 0;
  }

  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      "confirm-permission": { type: "boolean" },
      mode: { type: "string" },
      "fail-on": { type: "string" },
      "always-fail": { type: "string" },
      ignore: { type: "string" },
      "max-pages": { type: "string" },
      "timeout-seconds": { type: "string" },
      "fail-on-incomplete": { type: "boolean", default: true },
      "no-fail-on-incomplete": { type: "boolean", default: false },
      json: { type: "string" },
      "install-browser": { type: "string" },
    },
    allowPositionals: true,
  });

  const url = positionals[0];
  const failOnIncomplete = values["no-fail-on-incomplete"] ? false : values["fail-on-incomplete"];

  try {
    const options = parseRunOptions({
      url,
      confirmPermission: values["confirm-permission"],
      mode: values.mode,
      failOn: values["fail-on"],
      alwaysFail: values["always-fail"],
      ignore: values.ignore,
      maxPages: values["max-pages"],
      timeoutSeconds: values["timeout-seconds"],
      failOnIncomplete,
      jsonOutputPath: values.json,
      installBrowser: values["install-browser"] ?? "false",
      summary: false,
    });

    const jsonToStdout = options.jsonOutputPath === "-";
    if (jsonToStdout) options.jsonOutputPath = undefined;

    const outcome = await runCheckFlow(options, {
      installBrowser: false,
      log: (line) => process.stderr.write(`${line}\n`),
    });

    if (jsonToStdout && outcome.jsonReport) {
      process.stdout.write(`${JSON.stringify(outcome.jsonReport, null, 2)}\n`);
    }

    if (outcome.exitCode === 2 && options.installBrowser === "false") {
      const available = await import("./prelaunch/browser.js").then((m) => m.chromiumAvailable());
      if (!available) {
        process.stderr.write(`Chromium is not installed. Run: ${installBrowserCommand()}\n`);
      }
    }

    return outcome.exitCode;
  } catch (error) {
    const message = error instanceof OptionsError ? error.message : error instanceof Error ? error.message : String(error);
    await runCheckFlowWithExecutionError(
      {
        url: url ?? "",
        confirmPermission: false,
        mode: "production",
        failOn: "errors",
        alwaysFail: [],
        ignore: [],
        maxPages: 10,
        timeoutSeconds: 120,
        failOnIncomplete: true,
        installBrowser: "false",
        summary: false,
      },
      message,
      {},
    );
    return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  });