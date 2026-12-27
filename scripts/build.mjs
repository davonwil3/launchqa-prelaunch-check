import * as esbuild from "esbuild";

const banner = {
  js: "/*! launchqa-prelaunch-check - MIT - https://github.com/davonwil3/launchqa-prelaunch-check */",
};

const shared = {
  bundle: true,
  platform: "node",
  target: "node18",
  format: "cjs",
  sourcemap: true,
  logLevel: "info",
  banner,
  external: ["playwright", "@actions/core"],
};

await esbuild.build({
  ...shared,
  entryPoints: ["src/action.ts"],
  outfile: "dist/action.cjs",
});

const licenseBanner =
  "/*! launchqa-prelaunch-check - MIT - https://github.com/davonwil3/launchqa-prelaunch-check */";

await esbuild.build({
  ...shared,
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.cjs",
  banner: {
    js: `#!/usr/bin/env node\n${licenseBanner}`,
  },
});