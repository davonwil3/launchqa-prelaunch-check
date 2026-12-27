#!/usr/bin/env node
/**
 * One-way export from private LaunchQA into src/core/launchqa/.
 * Allowlist: scripts/trace-imports.mjs output plus run-scan.ts.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const launchQaRoot = process.env.LAUNCHQA_ROOT || "/agent/repos/LaunchQA";
const destRoot = join(process.cwd(), "src/core/launchqa");
const listPath = process.argv[2] || "/tmp/import-list.json";

const files = JSON.parse(readFileSync(listPath, "utf8")).map((f) =>
  f.startsWith("/") ? f : join(launchQaRoot, f),
);

// Ensure run-scan is included
const runScan = join(launchQaRoot, "src/lib/tools/pre-launch-website-check/run-scan.ts");
if (!files.includes(runScan)) files.push(runScan);

const prefix = `${launchQaRoot}/`;
const copied = [];

for (const abs of files) {
  if (!abs.startsWith(prefix) || !existsSync(abs)) continue;
  const rel = abs.slice(prefix.length);
  const dest = join(destRoot, rel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(abs, dest);
  copied.push(rel);
}

const sha = readFileSync(join(launchQaRoot, ".git/HEAD"), "utf8").trim();
let commit = sha;
if (sha.startsWith("ref:")) {
  const ref = sha.replace("ref: ", "").trim();
  commit = readFileSync(join(launchQaRoot, ".git", ref), "utf8").trim();
}

writeFileSync(
  join(destRoot, "SOURCE_COMMIT.txt"),
  `${commit}\nExported ${copied.length} files on ${new Date().toISOString()}\n`,
);

console.log(`Exported ${copied.length} files to ${destRoot}`);
console.log(`Source commit: ${commit}`);