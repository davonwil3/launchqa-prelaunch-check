import { classifyAddress } from "./network";

export async function resolveHostViaPublicDns(hostname: string): Promise<string[]> {
  if (hostname.includes(":")) return [];
  const types = [1, 28] as const;
  const collected: string[] = [];
  for (const type of types) {
    const response = await fetch(
      `https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=${type}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) continue;
    const json = (await response.json()) as {
      Answer?: Array<{ type?: number; data?: string }>;
    };
    for (const answer of json.Answer ?? []) {
      if (typeof answer.data !== "string") continue;
      if (answer.type !== 1 && answer.type !== 28) continue;
      const verdict = classifyAddress(answer.data);
      if (verdict.ok) collected.push(verdict.address);
    }
  }
  return [...new Set(collected)];
}