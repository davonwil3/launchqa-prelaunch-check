# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-27

### Added

- GitHub Action `LaunchQA Pre-Launch Website Check` that scans up to 10 public HTTPS pages with Playwright Chromium.
- npm CLI `launchqa-prelaunch-check` with the same options as the Action.
- Checks for broken internal links, titles, noindex, console errors, failed requests, robots.txt, HTTPS redirect, meta descriptions, canonical tags, Open Graph tags, image alt text, mixed content, mobile layout, and security headers.
- Production and preview modes (preview relaxes failures on noindex, whole-site robots blocks, and production-domain canonicals).
- Configurable `fail-on`, `always-fail`, and `ignore` rules; default `always-fail` includes noindex, robots_site, and broken_links.
- JSON report output and GitHub job summary.
- `install-browser` subcommand and Action input to install Chromium when missing.

[1.0.0]: https://github.com/davonwil3/launchqa-prelaunch-check/releases/tag/v1.0.0