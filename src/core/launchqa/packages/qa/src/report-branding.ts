import type { QaState } from "./state";

/** Saved agency name from Delivery settings, if any. */
export function savedReportBrandingName(state: QaState): string | null {
  const name = state.reportTemplates[0]?.organizationName?.trim();
  return name ? name : null;
}

/** Name shown on newly created client reports when branding was saved; otherwise LaunchQA. */
export function reportBrandingNameForNewReport(state: QaState): string {
  return savedReportBrandingName(state) ?? "LaunchQA";
}

export function reportBrandingFooter(state: QaState): string | null {
  const footer = state.reportTemplates[0]?.footer;
  if (footer == null) return null;
  const trimmed = footer.trim();
  return trimmed ? trimmed : null;
}

/**
 * Weekly client emails: saved agency name, then workspace display name, then LaunchQA.
 */
export function reportBrandingNameForWeeklyEmail(
  state: QaState,
  workspaceDisplayName: string | null | undefined,
): string {
  const saved = savedReportBrandingName(state);
  if (saved) return saved;
  const workspace = workspaceDisplayName?.trim();
  if (workspace) return workspace;
  return "LaunchQA";
}