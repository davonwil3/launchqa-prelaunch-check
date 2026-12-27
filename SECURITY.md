# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.0.x | Yes |

## Reporting a vulnerability

If you find a security issue in this project, report it privately:

1. Open a [GitHub Security Advisory](https://github.com/davonwil3/launchqa-prelaunch-check/security/advisories/new) on this repository, or
2. Email the maintainer through the contact listed on [launchqa.io](https://launchqa.io/?utm_source=github&utm_medium=referral&utm_campaign=prelaunch-action).

Please include steps to reproduce, affected versions, and impact if known. We will acknowledge receipt and work on a fix before any public disclosure when appropriate.

## Scope

This tool performs read-only GET and HEAD requests against URLs you supply. It blocks form submissions and does not store scan data on LaunchQA servers. Do not point it at sites you do not own or manage without permission (`confirm-permission` must be `true`).