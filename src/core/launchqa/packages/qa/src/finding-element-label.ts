const SELECTOR_MARKERS =
  /nth-of-type|nth-child|:nth-of-type|:nth-child|>\s*[a-z#.\[]|^html\b|^body\b|^#|^\./i;

export function looksLikeCssSelector(text: string | null | undefined): boolean {
  const value = text?.trim() ?? "";
  if (!value) return false;
  return SELECTOR_MARKERS.test(value);
}

function regionHint(selector: string): string | null {
  if (/\bheader\b/i.test(selector)) return "in the header";
  if (/\bfooter\b/i.test(selector)) return "in the footer";
  if (/\bnav\b/i.test(selector)) return "in the navigation";
  if (/\bmain\b/i.test(selector)) return "in the main content";
  return null;
}

function tagFromSelector(selector: string): string | null {
  const nested = selector.match(/>\s*([a-z][a-z0-9-]*):nth-of-type\(\d+\)/i);
  if (nested?.[1]) return nested[1]!.toLowerCase();
  const direct = selector.match(/^([a-z][a-z0-9-]*):nth-of-type\(\d+\)/i);
  return direct?.[1]?.toLowerCase() ?? null;
}

function labelForRoleTag(tag: string | null, role: string | null, hint: string | null): string {
  const r = role?.toLowerCase() ?? null;
  const inRegion = hint ? ` ${hint}` : " on the page";
  if (r === "link" || tag === "a") return `a link${inRegion}`;
  if (r === "button" || tag === "button") return `a button${inRegion}`;
  if (r === "img" || tag === "img") return `an image${inRegion}`;
  if (tag === "p") return `a paragraph${inRegion}`;
  if (tag === "span") return `text${inRegion}`;
  if (hint) return `an element ${hint}`;
  return "an element on the page";
}

export type PlainElementLabelInput = {
  selector?: string | null;
  accessibleName?: string | null;
  role?: string | null;
  altText?: string | null;
};

/** Plain-language element label for agency owners; never a long CSS path when avoidable. */
export function plainElementLabel(input: PlainElementLabelInput): string {
  const quotedName = input.accessibleName?.trim() || input.altText?.trim();
  if (quotedName) {
    const short =
      quotedName.length > 80 ? `${quotedName.slice(0, 77).trimEnd()}…` : quotedName;
    const role = input.role?.trim().toLowerCase();
    if (role === "link") return `the link “${short}”`;
    if (role === "button") return `the button “${short}”`;
    if (role === "img") return `the image “${short}”`;
    return `“${short}”`;
  }

  const selector = input.selector?.trim() ?? "";
  if (selector && looksLikeCssSelector(selector)) {
    const hint = regionHint(selector);
    const tag = tagFromSelector(selector);
    return labelForRoleTag(tag, input.role ?? null, hint);
  }

  if (selector) {
    return selector.length > 120 ? `${selector.slice(0, 117)}…` : selector;
  }
  return "an element on the page";
}

export function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type PlainScanDescriptionInput = PlainElementLabelInput & {
  kind: string;
  description: string;
};

/** Rewrite scan problem copy so user-facing strings avoid raw selectors. */
export function plainScanDescription(input: PlainScanDescriptionInput): string {
  const description = input.description.trim();
  const label = plainElementLabel(input);

  const clipped = /^(.+?) is marked clipped\.\s*(.*)$/i.exec(description);
  if (clipped?.[1] && looksLikeCssSelector(clipped[1])) {
    const tail = clipped[2]?.trim() || "The measured content is larger than the visible box.";
    return `${capitalizeFirst(label)} is marked clipped. ${tail}`;
  }

  const overlap = /^(.+?) overlaps (.+?)\./i.exec(description);
  if (overlap?.[1] && looksLikeCssSelector(overlap[1])) {
    return `${capitalizeFirst(label)} overlaps another element.`;
  }

  const contrast = /^Measured contrast for (.+) is ([\d.]+):1\.\s*The threshold used here is ([\d.]+):1\./i.exec(
    description,
  );
  if (contrast?.[1] && looksLikeCssSelector(contrast[1])) {
    return `${capitalizeFirst(label)} has low contrast (${contrast[2]} to 1, needs at least ${contrast[3]} to 1).`;
  }

  if (input.kind === "request" && input.selector && looksLikeCssSelector(input.selector)) {
    return description.replace(input.selector, label);
  }

  if (looksLikeCssSelector(description)) {
    return label;
  }

  return description.replace(
    /html:nth-of-type\(\d+\)[^]*?nth-of-type\(\d+\)/gi,
    label,
  );
}