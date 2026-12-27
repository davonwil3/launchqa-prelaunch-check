import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const launchQaRoot = process.argv[2] || "/agent/repos/LaunchQA";
process.chdir(launchQaRoot);

const roots = [
  "src/lib/tools/pre-launch-website-check/run-scan.ts",
  "src/lib/tools/pre-launch-website-check/contact-setup.ts",
  "src/lib/scan/launch-checks.ts",
  "src/lib/scan/link-check.ts",
  "apps/browser-runner/src/scan.ts",
];

const seen = new Set();
const queue = [...roots];
const importRe = /(?:from|import)\s+["']([^"']+)["']/g;

function tryPath(p) {
  const candidates = [p, `${p}.ts`, `${p}.tsx`, join(p, "index.ts")];
  for (const full of candidates) {
    if (existsSync(full) && statSync(full).isFile()) return full.replace(/\\/g, "/");
  }
  return null;
}

function resolveImport(from, spec) {
  if (spec.startsWith("@/")) {
    return tryPath(join("src", spec.slice(2)));
  }
  if (spec.startsWith(".")) {
    const base = dirname(from);
    return tryPath(resolve(base, spec));
  }
  return null;
}

while (queue.length) {
  const file = queue.pop();
  if (!file || seen.has(file)) continue;
  if (!existsSync(file)) continue;
  seen.add(file);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  let m;
  while ((m = importRe.exec(text))) {
    const spec = m[1];
    if (spec.startsWith("node:")) continue;
    if (!spec.startsWith(".") && !spec.startsWith("@/")) continue;
    const resolved = resolveImport(file, spec);
    if (resolved && !seen.has(resolved)) queue.push(resolved);
  }
}

console.log(JSON.stringify([...seen].sort(), null, 2));