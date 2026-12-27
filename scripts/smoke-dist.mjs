import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const cliPath = "dist/cli.cjs";
const cli = readFileSync(cliPath, "utf8");
const lines = cli.split("\n");
const shebangLines = lines.filter((line) => line === "#!/usr/bin/env node");
if (shebangLines.length !== 1 || lines[0] !== "#!/usr/bin/env node") {
  console.error(
    `Expected exactly one shebang as the first line of ${cliPath}, got ${shebangLines.length}`,
  );
  process.exit(1);
}

execSync(`node ${cliPath} --help`, { stdio: "inherit" });
execSync("node --check dist/action.cjs", { stdio: "inherit" });
console.log("dist smoke checks passed.");