import { execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

execSync("npm run build", { stdio: "inherit" });

const dirty = execSync("git status --porcelain dist", { encoding: "utf8" }).trim();
if (dirty) {
  console.error("dist/ is out of date. Run npm run build and commit dist/.");
  console.error(dirty);
  process.exit(1);
}

for (const file of ["dist/action.cjs", "dist/cli.cjs"]) {
  if (!existsSync(file)) {
    console.error(`Missing ${file}`);
    process.exit(1);
  }
}

console.log("dist/ is up to date.");