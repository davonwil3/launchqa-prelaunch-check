import { JOURNEY_VIEWPORTS } from "../../../packages/contracts/src/index";
import type { PublicScanBox } from "../../../packages/contracts/src/scan";
import { devices, type BrowserContextOptions, type Page } from "playwright";

export const CAPTURE_VIEWPORTS = [
  { ...JOURNEY_VIEWPORTS.desktop, label: "desktop" as const },
  { ...JOURNEY_VIEWPORTS.mobile, label: "mobile" as const },
];

/** Playwright preset used for the phone pass (replaces a bare resized desktop window). */
export const MOBILE_SCAN_DEVICE_NAME = "iPhone 13";

export const LAUNCHQA_SCAN_USER_AGENT_LABEL = "LaunchQA-scan";

/** Appended to the phone and journey user agents (desktop scan uses the label alone). */
export const LAUNCHQA_SCAN_USER_AGENT_SUFFIX = ` ${LAUNCHQA_SCAN_USER_AGENT_LABEL}`;

const DESKTOP_SCAN_USER_AGENT = LAUNCHQA_SCAN_USER_AGENT_LABEL;

export type ScanViewportPass = (typeof CAPTURE_VIEWPORTS)[number];

export function mobileScanDeviceProfile(): Pick<
  BrowserContextOptions,
  "isMobile" | "hasTouch" | "deviceScaleFactor" | "userAgent"
> {
  const device = devices[MOBILE_SCAN_DEVICE_NAME];
  if (!device) {
    throw new Error(`Playwright device profile ${MOBILE_SCAN_DEVICE_NAME} is not available.`);
  }
  return {
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    deviceScaleFactor: device.deviceScaleFactor,
    userAgent: `${device.userAgent}${LAUNCHQA_SCAN_USER_AGENT_SUFFIX}`,
  };
}

/** Shared browser context options for a single desktop or mobile scan capture pass. */
export function scanCaptureContextOptions(input: {
  viewport: ScanViewportPass;
  proxyPort: number;
  storageState?: BrowserContextOptions["storageState"];
}): BrowserContextOptions {
  const shared: BrowserContextOptions = {
    proxy: { server: `http://127.0.0.1:${input.proxyPort}` },
    viewport: { width: input.viewport.width, height: input.viewport.height },
    acceptDownloads: false,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    ...(input.storageState ? { storageState: input.storageState } : {}),
  };
  if (input.viewport.label === "desktop") {
    return { ...shared, userAgent: DESKTOP_SCAN_USER_AGENT };
  }
  return { ...shared, ...mobileScanDeviceProfile() };
}

export async function captureDelay(ms: number, signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("cancelled"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const MEASURE_SCRIPT = `(() => {
  var hexColor = (input) => {
    var match = String(input).match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+))?\\s*\\)/i);
    if (!match) return null;
    var alpha = match[4] == null ? 1 : Number(match[4]);
    if (!(alpha > 0.2)) return null;
    var channel = (value) => Math.max(0, Math.min(255, Math.round(Number(value)))).toString(16).padStart(2, "0");
    return "#" + channel(match[1] || "0") + channel(match[2] || "0") + channel(match[3] || "0");
  };
  var resolveColorToHex = (input) => {
    if (!input) return { hex: null, measurable: false };
    var direct = hexColor(input);
    if (direct) return { hex: direct, measurable: true };
    try {
      var canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      var ctx = canvas.getContext("2d");
      if (!ctx) return { hex: null, measurable: false };
      ctx.fillStyle = "#000000";
      ctx.fillStyle = String(input);
      var resolved = ctx.fillStyle;
      var fromCanvas = hexColor(resolved);
      if (fromCanvas) return { hex: fromCanvas, measurable: true };
      if (/^#[0-9a-f]{6}$/i.test(resolved)) return { hex: resolved.toLowerCase(), measurable: true };
    } catch (e) {}
    return { hex: null, measurable: false };
  };
  var backgroundOf = (element) => {
    var probeBg = (style) => {
      var direct = resolveColorToHex(style.backgroundColor);
      if (direct.measurable && direct.hex) return direct;
      if (!style.background || style.background === "none") return { hex: null, measurable: false };
      var probe = document.createElement("div");
      probe.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;background:" + style.background;
      document.documentElement.appendChild(probe);
      var sampled = resolveColorToHex(getComputedStyle(probe).backgroundColor);
      probe.remove();
      if (sampled.measurable && sampled.hex) return sampled;
      var viaShorthand = resolveColorToHex(style.background);
      if (viaShorthand.measurable && viaShorthand.hex) return viaShorthand;
      return { hex: null, measurable: false };
    };
    var node = element;
    while (node) {
      var style = getComputedStyle(node);
      var bg = probeBg(style);
      if (bg.measurable && bg.hex) return bg;
      var img = style.backgroundImage || "";
      if (img && img !== "none" && /gradient\\(/i.test(img)) {
        return { hex: null, measurable: false };
      }
      node = node.parentElement;
    }
    return { hex: null, measurable: false };
  };
  var consentBannerRoot = (element) => {
    var node = element;
    while (node && node !== document.body) {
      var id = (node.id || "").toLowerCase();
      var cls = String(node.className || "").toLowerCase();
      var combined = id + " " + cls;
      if (/cookie|consent|gdpr|ccpa|onetrust|cookiebot|trustarc|sp-message|eprivacy/i.test(combined)) return node;
      var role = (node.getAttribute("role") || "").toLowerCase();
      if ((role === "dialog" || role === "banner") && /cookie|consent|privacy/i.test(combined + " " + (node.textContent || "").slice(0, 200).toLowerCase())) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  };
  var visibleAtPoints = (element) => {
    var rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    var points = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + Math.min(6, rect.width / 2), rect.top + Math.min(6, rect.height / 2)],
      [rect.right - Math.min(6, rect.width / 2), rect.bottom - Math.min(6, rect.height / 2)]
    ];
    for (var i = 0; i < points.length; i += 1) {
      var px = points[i][0];
      var py = points[i][1];
      if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
      var top = document.elementFromPoint(px, py);
      if (top && (top === element || element.contains(top))) return true;
    }
    return false;
  };
  var accessibleNameFor = (element) => {
    var labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      var parts = labelledBy.split(/\\s+/).map((id) => {
        var node = document.getElementById(id);
        return node ? (node.textContent || "").replace(/\\s+/g, " ").trim() : "";
      }).filter(Boolean);
      if (parts.length) return parts.join(" ").slice(0, 120);
    }
    var aria = element.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim().slice(0, 120);
    var id = element.id;
    if (id) {
      var labelEl = document.querySelector('label[for="' + id.replace(/"/g, "") + '"]');
      if (labelEl) {
        var labelText = (labelEl.textContent || "").replace(/\\s+/g, " ").trim();
        if (labelText) return labelText.slice(0, 120);
      }
    }
    var wrapped = element.closest("label");
    if (wrapped) {
      var wrapText = (wrapped.textContent || "").replace(/\\s+/g, " ").trim();
      if (wrapText) return wrapText.slice(0, 120);
    }
    var placeholder = element.getAttribute("placeholder");
    if (placeholder && placeholder.trim()) return placeholder.trim().slice(0, 120);
    return null;
  };
  var implicitRole = (element) => {
    var roleAttr = element.getAttribute("role");
    if (roleAttr) return roleAttr;
    var tagName = element.tagName;
    if (tagName === "BUTTON") return "button";
    if (tagName === "A") return "link";
    if (tagName === "SELECT") return "combobox";
    if (tagName === "TEXTAREA") return "textbox";
    if (tagName === "INPUT") {
      var type = (element.getAttribute("type") || "text").toLowerCase();
      if (type === "button" || type === "submit" || type === "reset" || type === "image") return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      return "textbox";
    }
    return null;
  };
  var selectorFor = (element) => {
    if (element.id && /^[A-Za-z][\\w:-]*$/.test(element.id)) return "#" + element.id;
    var parts = [];
    var node = element;
    while (node && node.nodeType === 1 && parts.length < 4) {
      var tag = node.tagName.toLowerCase();
      var parent = node.parentElement;
      var index = 1;
      if (parent) {
        index = Array.prototype.filter.call(parent.children, (child) => child.tagName === node.tagName).indexOf(node) + 1;
      }
      parts.unshift(tag + ":nth-of-type(" + index + ")");
      node = parent;
    }
    return parts.join(" > ");
  };
  var skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, SVG: 1, PATH: 1 };
  var boxes = [];
  var seen = {};
  var elements = document.body ? Array.prototype.slice.call(document.body.querySelectorAll("*"), 0, 1200) : [];
  for (var i = 0; i < elements.length && boxes.length < 60; i += 1) {
    var element = elements[i];
    if (skip[element.tagName] || element === document.body) continue;
    var rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    var style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (element.getAttribute("aria-hidden") === "true") continue;
    var directText = Array.prototype.some.call(element.childNodes, (node) => node.nodeType === 3 && (node.textContent || "").trim().length > 0);
    var tagName = element.tagName;
    var roleAttr = element.getAttribute("role");
    var interactive = tagName === "A" || tagName === "BUTTON" || tagName === "INPUT" || tagName === "SELECT" || tagName === "TEXTAREA" || roleAttr === "button" || roleAttr === "link";
    var hiddenX = style.overflowX === "hidden" || style.overflowX === "clip";
    var hiddenY = style.overflowY === "hidden" || style.overflowY === "clip";
    var lineClamp = Number.parseInt(style.webkitLineClamp || style.lineClamp || "0", 10);
    if (!Number.isFinite(lineClamp)) lineClamp = 0;
    var clipped = (hiddenX && element.scrollWidth > element.clientWidth + 1) || (hiddenY && element.scrollHeight > element.clientHeight + 1);
    var horizontal = rect.right > window.innerWidth + 1 || rect.left < -1 || element.scrollWidth > window.innerWidth + 1;
    var opacity = Number.parseFloat(style.opacity);
    if (!(opacity > 0.05)) continue;
    if (style.pointerEvents === "none") continue;
    var disabled = element.disabled === true || element.getAttribute("aria-disabled") === "true";
    if (!directText && !interactive && !clipped && !horizontal) continue;
    var selector = selectorFor(element).slice(0, 200);
    if (!selector || seen[selector]) continue;
    seen[selector] = 1;
    var text = (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 160);
    var fg = resolveColorToHex(style.color);
    var bg = backgroundOf(element);
    var accName = accessibleNameFor(element);
    var name = (accName || element.getAttribute("alt") || text).slice(0, 120) || null;
    var role = implicitRole(element);
    var bannerRoot = consentBannerRoot(element);
    var visibleCenter = interactive || directText ? visibleAtPoints(element) : true;
    boxes.push({
      id: element.id || selector,
      selector: selector,
      role: role,
      name: name,
      text: text,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      scrollWidth: element.scrollWidth,
      scrollHeight: element.scrollHeight,
      clipped: clipped,
      color: fg.hex,
      background: bg.hex,
      foregroundMeasurable: fg.measurable,
      backgroundMeasurable: bg.measurable,
      visibleAtCenter: visibleCenter,
      inConsentBanner: Boolean(bannerRoot),
      fontSize: Number.parseFloat(style.fontSize) || null,
      interactive: interactive,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      textOverflow: style.textOverflow,
      whiteSpace: style.whiteSpace,
      opacity: opacity,
      pointerEvents: style.pointerEvents,
      disabled: disabled,
      ariaDisabled: element.getAttribute("aria-disabled") === "true",
      position: style.position,
      clip: style.clip,
      lineClamp: lineClamp > 0 ? lineClamp : null,
      transform: style.transform && style.transform !== "none" ? style.transform : null
    });
  }
  var links = Array.prototype.slice.call(document.querySelectorAll("a[href]"), 0, 100).map((anchor) => ({
    href: anchor.getAttribute("href") || "",
    text: (anchor.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 160)
  }));
  var docEl = document.documentElement;
  var bodyEl = document.body;
  var innerW = window.innerWidth;
  var scrollW = Math.max(docEl.scrollWidth, bodyEl ? bodyEl.scrollWidth : 0, docEl.offsetWidth, innerW);
  var layout = {
    documentScrollWidth: scrollW,
    documentClientWidth: docEl.clientWidth,
    viewportInnerWidth: innerW,
  };
  return { title: document.title.slice(0, 180), boxes: boxes, links: links, layout: layout };
})()`;

export const IMAGE_DIAGNOSTICS_SCRIPT = `(async () => {
  await Promise.all(
    Array.from(document.images).map(
      (img) =>
        new Promise((resolve) => {
          if (img.complete) resolve(null);
          else {
            const done = () => resolve(null);
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
            setTimeout(done, 400);
          }
        }),
    ),
  );
  var out = [];
  var images = document.querySelectorAll("img");
  for (var i = 0; i < images.length && out.length < 12; i += 1) {
    var img = images[i];
    var rect = img.getBoundingClientRect();
    var broken = img.complete && (img.naturalWidth === 0 || img.naturalHeight === 0);
    if (!broken && rect.width < 2 && rect.height < 2) continue;
  out.push({
    selector: "img:nth-of-type(" + (i + 1) + ")",
    src: (img.currentSrc || img.src || "").slice(0, 240),
    alt: (img.getAttribute("alt") || "").slice(0, 120),
    naturalWidth: img.naturalWidth || 0,
    naturalHeight: img.naturalHeight || 0,
    displayWidth: rect.width || 0,
    displayHeight: rect.height || 0,
    broken: broken
  });
  }
  return out;
})()`;

export const FORM_FIELD_DIAGNOSTICS_SCRIPT = `(() => {
  var fields = document.querySelectorAll("input, select, textarea, button");
  var out = [];
  for (var i = 0; i < fields.length && out.length < 24; i += 1) {
    var field = fields[i];
    var type = (field.getAttribute("type") || field.tagName.toLowerCase()).slice(0, 24);
    var name = (field.getAttribute("name") || field.id || type).slice(0, 80);
    var id = field.id;
    var labelEl = id ? document.querySelector('label[for="' + id.replace(/"/g, "") + '"]') : null;
    var wrapped = field.closest("label");
    var hasLabel = Boolean(
      labelEl ||
        wrapped ||
        field.getAttribute("aria-label") ||
        field.getAttribute("aria-labelledby") ||
        field.getAttribute("placeholder")
    );
    var required = field.hasAttribute("required") || field.getAttribute("aria-required") === "true";
    var form = field.closest("form");
    var legendRequired = form ? /required|\\*/.test((form.querySelector("legend") || {}).textContent || "") : false;
    var disabledSubmit = field.tagName.toLowerCase() === "button" && (field.hasAttribute("disabled") || field.getAttribute("aria-disabled") === "true");
    var disabledReason = disabledSubmit && /(complete|fill|required|fix|error)/i.test((field.parentElement || {}).textContent || "");
    out.push({
      selector: field.tagName.toLowerCase() + (field.id ? "#" + field.id : "") + (name ? "[name='" + name.replace(/'/g, "") + "']" : ""),
      name: name,
      type: type,
      hasLabel: hasLabel,
      required: required,
      requiredHint: legendRequired || /\\*/.test((labelEl || wrapped || {}).textContent || ""),
      disabledSubmit: disabledSubmit,
      disabledReason: disabledReason
    });
  }
  return out;
})()`;

export const FORM_LABELS_SCRIPT = `(() => {
  var labelsFor = (form) => {
    var out = [];
    var fields = form.querySelectorAll("input, select, textarea, button");
    for (var i = 0; i < fields.length && out.length < 20; i += 1) {
      var field = fields[i];
      var id = field.id;
      var label = id ? form.querySelector('label[for="' + id.replace(/"/g, "") + '"]') : null;
      var wrapped = field.closest("label");
      var text = label
        ? (label.textContent || "").replace(/\\s+/g, " ").trim()
        : wrapped
          ? (wrapped.textContent || "").replace(/\\s+/g, " ").trim()
          : (field.getAttribute("aria-label") || field.getAttribute("placeholder") || field.getAttribute("name") || "");
      text = text.slice(0, 120);
      if (text) out.push(text);
    }
    return out;
  };
  return Array.prototype.slice.call(document.querySelectorAll("form"), 0, 15).map((form) => ({
    action: (form.getAttribute("action") || "").slice(0, 200),
    method: (form.getAttribute("method") || "get").slice(0, 12).toLowerCase(),
    labels: labelsFor(form)
  }));
})()`;

export const SCRIPT_SRCS_SCRIPT = `(() => {
  return Array.prototype.slice.call(document.querySelectorAll("script[src]"), 0, 40).map((tag) => (tag.getAttribute("src") || "").slice(0, 400));
})()`;

export async function measurePage(page: Page): Promise<{
  title: string;
  boxes: PublicScanBox[];
  links: Array<{ href: string; text: string }>;
  layout: {
    documentScrollWidth: number;
    documentClientWidth: number;
    viewportInnerWidth: number;
  };
}> {
  return page.evaluate(MEASURE_SCRIPT);
}