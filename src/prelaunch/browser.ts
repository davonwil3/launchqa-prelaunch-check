import { chromium } from "playwright";

export async function chromiumAvailable(): Promise<boolean> {
  try {
    const browser = await chromium.launch({ headless: true });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

export function installBrowserCommand(): string {
  return "npx playwright install chromium";
}

export async function installChromium(log: (line: string) => void): Promise<void> {
  const { execSync } = await import("node:child_process");
  log("Installing Chromium (Playwright)...");
  execSync("npx playwright install chromium", { stdio: "inherit" });
}