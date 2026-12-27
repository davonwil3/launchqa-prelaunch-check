# Third-party notices

This project bundles or depends on the following third-party software.
See each package for full license text.

| Package | Version (pinned in release) | License | Repository |
| --- | --- | --- | --- |
| playwright | 1.65.2 | Apache-2.0 | https://github.com/microsoft/playwright |
| parse5 | 8.x | MIT | https://github.com/inikulin/parse5 |
| tldts | 7.x | MIT | https://github.com/remusao/tldts |
| zod | 3.x | MIT | https://github.com/colinhacks/zod |
| @axe-core/playwright | 4.x | MPL-2.0 | https://github.com/dequelabs/axe-core-npm |
| @actions/core | 1.x | MIT | https://github.com/actions/toolkit |

Playwright may download Chromium browsers under its own license terms when you run `install-browser` or when the Action installs Chromium with `install-browser: auto`.

axe-core (used via @axe-core/playwright) is licensed under MPL-2.0. Modified axe-core files, if any, are available on request per that license.

Exact dependency versions are recorded in `package-lock.json` at release time.