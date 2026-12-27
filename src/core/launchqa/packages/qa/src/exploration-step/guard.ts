import type { ExplorationAction, ExplorationActionTarget } from "../../../contracts/src/exploration-step";

export type ExplorationEnvironmentTier = "live" | "staging" | "local";

export type ExplorationGuardInput = {
  action: ExplorationAction;
  tier: ExplorationEnvironmentTier;
  /** Per-site opt-in for typing and form submits on staging/local. */
  siteMutationOptIn: boolean;
  /** Owner-approved safe chrome (menus, tabs) without broader mutation opt-in. */
  ownerAllowsSafeChrome: boolean;
};

export type ExplorationGuardDecision = {
  allowed: boolean;
  reason: string | null;
  category: ExplorationGuardCategory | null;
};

export type ExplorationGuardCategory =
  | "submit"
  | "type"
  | "purchase"
  | "delete"
  | "sign_out"
  | "unsubscribe"
  | "contact"
  | "account_settings"
  | "transfer"
  | "invite"
  | "email"
  | "live_mutation"
  | "unknown_risky";

const HAYSTACK_RE =
  /\b(delete|remove|destroy|erase|purge|cancel|unsubscribe|sign[\s-]?out|log[\s-]?out|checkout|check[\s-]?out|purchase|pay(?:ment)?|billing|subscribe|contact(?:\s+us)?|send[\s-]?message|invite|invitation|transfer|wire|account|settings|profile|password|credentials|send email|email all)\b/i;

function targetHaystack(target: ExplorationActionTarget | undefined): string {
  if (!target) return "";
  return [
    target.text ?? "",
    target.name ?? "",
    target.ariaLabel ?? "",
    target.role ?? "",
    target.href ?? "",
    target.formAction ?? "",
    target.formMethod ?? "",
    target.selector ?? "",
  ]
    .join(" ")
    .toLowerCase();
}

function matchesCategory(haystack: string): ExplorationGuardCategory | null {
  if (/\b(unsubscribe)\b/.test(haystack)) return "unsubscribe";
  if (/\b(sign[\s-]?out|log[\s-]?out)\b/.test(haystack)) return "sign_out";
  if (/\bcancel\b/.test(haystack)) return "purchase";
  if (/\b(checkout|check[\s-]?out|purchase|pay(?:ment)?|billing|subscribe)\b/.test(haystack)) return "purchase";
  if (/\b(delete|remove|destroy|erase|purge)\b/.test(haystack)) return "delete";
  if (/\b(transfer|wire)\b/.test(haystack)) return "transfer";
  if (/\b(invite|invitation)\b/.test(haystack)) return "invite";
  if (/\b(send email|email all|@[a-z0-9.-]+\.[a-z]{2,})\b/.test(haystack)) return "email";
  if (/\b(contact(?:\s+us)?|send[\s-]?message)\b/.test(haystack)) return "contact";
  if (/\b(account|settings|profile|password|credentials)\b/.test(haystack)) return "account_settings";
  if (HAYSTACK_RE.test(haystack)) return "unknown_risky";
  return null;
}

function formLooksMutating(target: ExplorationActionTarget | undefined): boolean {
  if (!target) return false;
  const method = (target.formMethod ?? "get").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return true;
  const action = (target.formAction ?? "").toLowerCase();
  if (action && !action.includes("search") && matchesCategory(action)) return true;
  return false;
}

function liveAllowsAction(action: ExplorationAction, ownerAllowsSafeChrome: boolean): boolean {
  switch (action.kind) {
    case "navigate":
    case "click":
    case "hover":
    case "scroll":
    case "back":
      return true;
    case "open_menu":
    case "switch_tab":
      return ownerAllowsSafeChrome;
    case "type":
      return ownerAllowsSafeChrome;
    case "submit":
      return false;
    default:
      return false;
  }
}

export function evaluateExplorationGuard(input: ExplorationGuardInput): ExplorationGuardDecision {
  const { action, tier, siteMutationOptIn, ownerAllowsSafeChrome } = input;
  if ((action.kind === "open_menu" || action.kind === "switch_tab") && !ownerAllowsSafeChrome) {
    return {
      allowed: false,
      reason: "Opening menus or switching tabs requires owner approval.",
      category: "unknown_risky",
    };
  }
  if (action.kind === "submit") {
    return {
      allowed: false,
      reason: "Form submits are blocked during live exploration scans.",
      category: "submit",
    };
  }

  if (action.kind === "type") {
    const target = "target" in action ? action.target : undefined;
    const haystack = targetHaystack(target);
    const riskyCategory = matchesCategory(haystack);
  if (tier === "live") {
      if (!ownerAllowsSafeChrome) {
        return {
          allowed: false,
          reason: "Typing is blocked on live environments without owner-approved safe exploration.",
          category: "live_mutation",
        };
      }
      if (
        formLooksMutating(target) ||
        riskyCategory === "email" ||
        riskyCategory === "contact" ||
        riskyCategory === "purchase" ||
        riskyCategory === "account_settings" ||
        /\bemail\b/.test(haystack)
      ) {
        return {
          allowed: false,
          reason: "Sensitive or mutating fields stay read-only on live sites.",
          category: riskyCategory ?? "type",
        };
      }
    } else if (!siteMutationOptIn) {
      return {
        allowed: false,
        reason: "Typing requires an explicit per-site opt-in on staging/local.",
        category: "live_mutation",
      };
    }
  }

  if (tier === "live" && !liveAllowsAction(action, ownerAllowsSafeChrome)) {
    return { allowed: false, reason: "Only look-and-click interactions are allowed on live.", category: "live_mutation" };
  }

  const target = "target" in action ? action.target : undefined;
  const haystack = targetHaystack(target);
  let category = matchesCategory(haystack);

  if (action.kind === "type") category = category ?? "type";

  if (formLooksMutating(target)) {
    category = category ?? "submit";
    if (tier === "live" || !siteMutationOptIn) {
      return {
        allowed: false,
        reason: "Form submission is blocked when the action or method looks mutating.",
        category: "submit",
      };
    }
  }

  if (
    category &&
    (action.kind === "click" ||
      action.kind === "hover" ||
      action.kind === "open_menu" ||
      action.kind === "switch_tab")
  ) {
    return {
      allowed: false,
      reason: `Blocked ${category.replace(/_/g, " ")} interaction.`,
      category,
    };
  }

  if (action.kind === "click" || action.kind === "hover" || action.kind === "open_menu" || action.kind === "switch_tab") {
    if (category) {
      return { allowed: false, reason: `Blocked risky control: ${category}.`, category };
    }
    if (HAYSTACK_RE.test(haystack)) {
      return { allowed: false, reason: "Blocked when intent is uncertain.", category: "unknown_risky" };
    }
  }

  if (action.kind === "navigate" && action.url) {
    const navCategory = matchesCategory(action.url.toLowerCase());
    if (navCategory) {
      return { allowed: false, reason: `Navigation blocked (${navCategory}).`, category: navCategory };
    }
  }

  return { allowed: true, reason: null, category: null };
}