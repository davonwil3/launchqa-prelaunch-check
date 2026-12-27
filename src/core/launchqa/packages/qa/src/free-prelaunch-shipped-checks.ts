/** Checks listed on the marketing page after verification. */
export const FREE_PRELAUNCH_SHIPPED_CHECKS = [
  "Broken links on the pages checked",
  "Missing or empty page title",
  "noindex or similar blocks left on from staging",
  "Browser console errors on the page",
  "Failed network requests while the page loads",
  "Whole-site robots.txt block (Disallow: /)",
  "HTTP not redirecting to HTTPS on the site host",
  "Missing or empty meta description",
  "Canonical tag missing, on another host, or pointing at staging/preview",
  "Open Graph og:title or og:image missing (social preview)",
  "Images missing alt text (decorative alt=\"\" is fine)",
  "Mixed content: http resources on an https page",
  "Mobile browser emulation (iPhone 13): horizontal overflow or missing viewport meta tag",
  "Security header advice: HSTS, X-Content-Type-Options, and frame protection",
  "Contact form setup on pages checked (never submitted)",
] as const;