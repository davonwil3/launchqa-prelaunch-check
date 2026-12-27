# LaunchQA Pre-Launch Website Check: GitHub Action and CLI

[![Checked with LaunchQA](https://img.shields.io/badge/checked%20with-LaunchQA-blue)](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![As seen on Open Source Alternatives](https://www.opensourcealternatives.to/badge-osa.svg)](https://www.opensourcealternatives.to)

Check a website before launch for leftover noindex tags, broken links, wrong canonicals, console errors, and mobile layout problems. Run it in GitHub Actions after a deploy or from your terminal with npx. It checks up to 10 pages and needs no LaunchQA account.

## Quick start

**GitHub Actions** (minimal workflow):

```yaml
name: Production launch check
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: davonwil3/launchqa-prelaunch-check@v1
        with:
          url: https://example.com
          confirm-permission: "true"
```

**CLI:**

```bash
npx launchqa-prelaunch-check https://example.com --confirm-permission
```

## What it checks

Critical and high findings count as errors; medium and low findings count as warnings. These align with the [free web report](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action) "needs fixing" and "worth a look" labels.

| Check ID | What it checks | Level |
| --- | --- | --- |
| `broken_links` | Up to 40 unique same-origin links from desktop captures; follows redirects and retries once. Only HTTP 404, 410, and 5xx on the final same-origin URL count as broken (other statuses and external URLs are not reported). Stops after 18 seconds. | Warning for 404 or 410; error for 5xx |
| `title` | Missing or empty page title. | Error |
| `noindex` | `noindex` or `none` in meta robots, meta googlebot, or X-Robots-Tag. Reported only on indexable pages the scan planned to visit (linked or from sitemaps, not preview hosts or utility paths such as `/404`). Not emitted on login, signup, or account pages. | Warning on indexable pages; omitted elsewhere |
| `console` | Browser console errors (up to 8 distinct errors per page, excluding ignored patterns). | Error |
| `request` | Failed network requests during page load (up to 12 per page). | HTTP status below 500 (including 401, 403, 429, and 999) warning; 5xx or no response error; screenshot timeout warning |
| `robots_site` | Whole-site block: `User-agent: *` with `Disallow: /` in robots.txt. | Warning when present |
| `https_redirect` | HTTP version of the host redirects to HTTPS within two hops. | Error |
| `meta_description` | Missing or empty meta description. | Warning |
| `canonical` | Canonical missing, pointing at staging/preview/local host, or another host. Missing canonicals are not flagged on login and account pages. | Staging or local canonical error; others warning |
| `open_graph` | Missing `og:title`, `og:image`, or both. | Warning |
| `image_alt` | Images missing alt text (`alt=""` allowed for decorative images). | Warning |
| `mixed_content` | HTTP resources on an HTTPS page. | Error |
| `mobile` | Missing viewport meta tag or horizontal overflow over 8px in iPhone 13 emulation. | Warning |
| `security_headers` | Advice when HTTPS pages lack CSP, X-Content-Type-Options, Referrer-Policy, HSTS, Permissions-Policy, or frame protection. | Warning |

An additional low-severity advisory, `launch.page.slow_full_load`, warns when background requests were still finishing after the main content loaded.

Read-only: the scan uses GET and HEAD only and does not submit forms.

## Example workflows

**Vercel preview** after a successful Preview deployment ([full example](examples/preview-deployment.yml)):

```yaml
- uses: davonwil3/launchqa-prelaunch-check@v1
  with:
    url: ${{ github.event.deployment_status.environment_url }}
    confirm-permission: "true"
    mode: preview
    json-output: prelaunch-report.json
```

The preview URL must be publicly reachable. Vercel sends `deployment_status` events unless disabled in the project Git settings.

**Production** after deploy or on demand ([full example](examples/production.yml)):

```yaml
- uses: davonwil3/launchqa-prelaunch-check@v1
  with:
    url: https://example.com
    confirm-permission: "true"
    mode: production
```

To block a release, run the check on a preview or staging deploy before promoting it. A failing job does not roll back a deployment that already finished.

## GitHub Action reference

### Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `url` | Yes | (none) | Public HTTPS URL to check (port 443, no credentials in the URL). |
| `confirm-permission` | Yes | `false` | Must be `true`. Confirms you own or manage the site. |
| `mode` | No | `production` | `production` or `preview`. |
| `fail-on` | No | `errors` | `errors`, `warnings`, or `none`. |
| `always-fail` | No | `noindex,robots_site,broken_links` | Comma-separated check or rule IDs that fail the build regardless of severity. Use an empty string to disable. |
| `ignore` | No | empty | Comma-separated IDs reported but never failing the build (overrides `always-fail`). |
| `max-pages` | No | `10` | Integer from 1 to 10. |
| `timeout-seconds` | No | `120` | Integer from 30 to 600. |
| `fail-on-incomplete` | No | `true` | Fail when the scan is partial or zero pages were checked. |
| `json-output` | No | empty | Path for a JSON report file. |
| `install-browser` | No | `auto` | `auto` installs Chromium if missing; `false` fails with install instructions. |
| `summary` | No | `true` | Write the GitHub job summary. |

Unknown check IDs and invalid values fail before the browser starts.

### Outputs

All outputs are strings.

| Output | Value |
| --- | --- |
| `result` | `passed`, `failed`, or `error` |
| `pages-checked` | Number of pages scanned |
| `error-count` | Error-level findings (including ignored) |
| `warning-count` | Warning-level findings (including ignored) |
| `failing-count` | Findings that caused the build to fail |
| `partial` | `true` or `false` |
| `report-path` | Path to the JSON report, or empty |

### When the job fails

1. **Input or execution error** (blocked URL, DNS failure, missing browser, unreachable site, no pages captured due to error, missing permission): job fails; exit code 2 from the bundled runner.
2. **Incomplete scan** (timeout, failed captures, robots.txt blocks the site): fails by default (`fail-on-incomplete: true`). Pages skipped only because of the page limit are normal.
3. **Findings:** fails if any non-ignored finding matches `fail-on` and `always-fail`.

| `fail-on` | Fails on |
| --- | --- |
| `errors` (default) | Every error, plus any finding in `always-fail` |
| `warnings` | Every error and every warning |
| `none` | Nothing from findings (execution errors and incomplete scans still apply) |

Noindex, a site-wide robots.txt block, and broken internal links are warnings by severity but fail by default via `always-fail`.

**Preview mode** reports but does not fail on: noindex rules, `launch.hidden.robots_site`, and `launch.canonical.other_host`. A canonical still pointing at a preview or staging host fails in both modes.

The job summary lists check results and up to 50 findings, with a link to the [free pre-launch tool](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action). Only `contents: read` is required.

## CLI reference

```bash
npx launchqa-prelaunch-check <url> --confirm-permission [options]
npx launchqa-prelaunch-check install-browser
npx launchqa-prelaunch-check --help
```

Same options as the Action except: `install-browser` defaults to `false` on the CLI (use `install-browser` subcommand or `--install-browser auto`); the Action default is `auto`. Add `--no-fail-on-incomplete` to turn off `fail-on-incomplete`. Other flags: `--mode`, `--fail-on`, `--always-fail`, `--ignore`, `--max-pages`, `--timeout-seconds`, `--fail-on-incomplete`, `--json <path|->`.

`--json -` writes only JSON to stdout; progress goes to stderr.

If Chromium is missing, the CLI prints the install command and exits 2. It does not download a browser unless you run `install-browser` or pass `--install-browser auto`.

| Exit code | Meaning |
| --- | --- |
| 0 | Passed |
| 1 | Failing findings |
| 2 | Input or execution error |
| 130 | Interrupted (Ctrl+C) |

Requires Node.js 18 or newer (see `engines` in package.json). The bundled GitHub Action runs on Node 20 (`runs.using` in action.yml). No account, API key, or telemetry.

## Limits and troubleshooting

| Topic | Detail |
| --- | --- |
| Page limit | Default and max 10 pages (start URL plus up to 9 same-origin pages from links and sitemaps). |
| Crawl politeness | Respects robots.txt; at least 750 ms between pages (or robots crawl-delay). |
| URLs | Public HTTPS on port 443 only. Localhost, private IPs, link-local, and metadata addresses are blocked after DNS and redirects. |
| Protected previews | Vercel Deployment Protection and password gates block the scan. Fix public access or run manually against an open URL. |
| Chromium | First install downloads browser binaries. On self-hosted Linux runners, system packages may be needed for Playwright. Ubuntu on GitHub-hosted runners is the primary tested platform. |
| Partial scans | Increase `timeout-seconds` or lower `max-pages`. Set `fail-on-incomplete: false` to gate on findings only. |
| DNS | Hostname resolution uses the system resolver first; when that yields no public address, it falls back to Google Public DNS over HTTPS (`dns.google`). |

## Privacy

Scans run on your machine or GitHub runner. URLs, findings, and reports are not sent to LaunchQA. The scan still requests the target site (and may use public DNS as above). JSON reports and job summaries omit screenshots, cookies, and full page HTML.

## Related tools

- [Free pre-launch website check](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action) in the browser
- [Noindex checker](https://launchqa.io/tools/noindex-checker?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)
- [Canonical checker](https://launchqa.io/tools/canonical-checker?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)
- [LaunchQA](https://launchqa.io/?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)

Standalone SEO tools go deeper on single pages than this multi-page scan.

## Optional badge

```markdown
[![Checked with LaunchQA](https://img.shields.io/badge/checked%20with-LaunchQA-blue)](https://launchqa.io/tools/pre-launch-website-check?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action)
```

Adding the badge is optional.

## Contributing and license

Issues and pull requests are welcome on [GitHub](https://github.com/davonwil3/launchqa-prelaunch-check).

Released under the [MIT License](LICENSE). Copyright (c) Davon Wilson.

Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).