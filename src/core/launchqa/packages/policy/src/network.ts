import { BlockList, isIP } from "node:net";
import type { NetworkMode } from "../../contracts/src/index";

const blocked = new BlockList();

function blockV4(address: string, prefix: number) {
  blocked.addSubnet(address, prefix, "ipv4");
}
function blockV6(address: string, prefix: number) {
  blocked.addSubnet(address, prefix, "ipv6");
}

blockV4("0.0.0.0", 8);
blockV4("10.0.0.0", 8);
blockV4("100.64.0.0", 10);
blockV4("127.0.0.0", 8);
blockV4("169.254.0.0", 16);
blockV4("172.16.0.0", 12);
blockV4("192.0.0.0", 24);
blockV4("192.0.2.0", 24);
blockV4("192.168.0.0", 16);
blockV4("198.18.0.0", 15);
blockV4("198.51.100.0", 24);
blockV4("203.0.113.0", 24);
blockV4("224.0.0.0", 4);
blockV4("240.0.0.0", 4);
blocked.addAddress("255.255.255.255", "ipv4");
blocked.addAddress("169.254.169.254", "ipv4");
blockV6("::", 128);
blockV6("::1", 128);
blockV6("fc00::", 7);
blockV6("fe80::", 10);
blockV6("ff00::", 8);
blockV6("2001:db8::", 32);

const DENIED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.google.com",
  "metadata",
  "instance-data",
]);

export type AddressVerdict =
  | { ok: true; address: string; family: 4 | 6 }
  | { ok: false; code: string; message: string };

export function expandIPv4(host: string): string | null {
  if (host.includes(":") || /0x/i.test(host)) return null;
  const parts = host.split(".");
  if (parts.some((part) => !/^\d+$/.test(part))) return null;
  if (parts.some((part) => part.length > 1 && part.startsWith("0"))) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
  if (parts.length === 1) {
    const value = numbers[0]!;
    if (value > 0xffffffff) return null;
    return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
  }
  if (parts.length === 2) {
    const rest = numbers[1]!;
    if (numbers[0]! > 255 || rest > 0xffffff) return null;
    return [numbers[0], (rest >>> 16) & 255, (rest >>> 8) & 255, rest & 255].join(".");
  }
  if (parts.length === 3) {
    const rest = numbers[2]!;
    if (numbers[0]! > 255 || numbers[1]! > 255 || rest > 0xffff) return null;
    return [numbers[0], numbers[1], (rest >>> 8) & 255, rest & 255].join(".");
  }
  if (parts.length === 4) {
    if (numbers.some((value) => value > 255)) return null;
    return numbers.join(".");
  }
  return null;
}

export function classifyAddress(raw: string): AddressVerdict {
  let address = raw.trim().toLowerCase();
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) address = mapped[1]!;
  const expanded = expandIPv4(address);
  if (expanded) address = expanded;
  const family = isIP(address);
  if (family !== 4 && family !== 6) {
    return { ok: false, code: "invalid_address", message: "Address is not a valid IP." };
  }
  if (family === 6 && address.startsWith("::ffff:")) {
    return { ok: false, code: "blocked_address", message: "Mapped IPv4 addresses are blocked." };
  }
  if (blocked.check(address, family === 4 ? "ipv4" : "ipv6")) {
    return { ok: false, code: "blocked_address", message: "Address is not a public staging target." };
  }
  return { ok: true, address, family };
}

/**
 * DNS lookup callback that always returns one already-checked address.
 * Node's HTTPS client asks for every address (`options.all`); returning a
 * single string in that case makes the connection fail before any bytes are sent.
 */
export function pinnedAddressLookup(address: string) {
  const family = isIP(address) === 6 ? 6 : 4;
  return (_hostname: string, options: unknown, callback?: unknown) => {
    const opts =
      typeof options === "object" && options !== null ? (options as { all?: boolean }) : undefined;
    const done = (typeof options === "function" ? options : callback) as (
      error: NodeJS.ErrnoException | null,
      result: string | Array<{ address: string; family: number }>,
      familyNumber?: number,
    ) => void;
    if (opts?.all) {
      done(null, [{ address, family }]);
      return;
    }
    done(null, address, family);
  };
}

export function isLoopbackAddress(address: string): boolean {
  const verdict = classifyAddress(address);
  if (verdict.ok) return false;
  const expanded = expandIPv4(address) ?? address;
  return (
    expanded.startsWith("127.") ||
    expanded === "::1" ||
    expanded === "0:0:0:0:0:0:0:1"
  );
}

/** Like public-staging but allows http:// and non-443 ports for read-only public tools. */
export type FetchPolicyMode = NetworkMode | "public-internet";

export type UrlPolicyInput = {
  mode: FetchPolicyMode;
  /** Exact origins permitted. Public staging still rejects private addresses. */
  allowedOrigins?: string[];
};

export type UrlVerdict =
  | { ok: true; url: URL }
  | { ok: false; code: string; message: string };

function deniedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (DENIED_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (host.endsWith(".localdomain")) return true;
  return false;
}

export function evaluateUrl(raw: string, policy: UrlPolicyInput): UrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: "invalid_url", message: "URL is not valid." };
  }
  if (url.username || url.password) {
    return { ok: false, code: "userinfo", message: "URLs must not include credentials." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, code: "protocol", message: "Only HTTP(S) URLs can be verified." };
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname || hostname === "0.0.0.0") {
    return { ok: false, code: "blocked_host", message: "Host is not allowed." };
  }
  if (deniedHostname(hostname) && policy.mode !== "dev-fixture") {
    return { ok: false, code: "blocked_host", message: "Host is not a public staging target." };
  }
  if (policy.mode === "public-staging") {
    if (url.protocol !== "https:") {
      return { ok: false, code: "https_required", message: "Staging URLs must use HTTPS." };
    }
    if (url.port && url.port !== "443") {
      return { ok: false, code: "port", message: "Public staging URLs must use port 443." };
    }
    if (deniedHostname(hostname) || isLoopbackHostname(hostname)) {
      return { ok: false, code: "blocked_host", message: "Host is not a public staging target." };
    }
  }
  if (policy.mode === "public-internet") {
    if (deniedHostname(hostname) || isLoopbackHostname(hostname)) {
      return { ok: false, code: "blocked_host", message: "Host is not allowed." };
    }
    const effectivePort =
      url.port || (url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "");
    if (effectivePort && effectivePort !== "80" && effectivePort !== "443") {
      return { ok: false, code: "port", message: "Only ports 80 and 443 are allowed." };
    }
  }
  if (policy.mode === "dev-fixture") {
    if (!isLoopbackHostname(hostname)) {
      return {
        ok: false,
        code: "fixture_host",
        message: "The development fixture policy only allows loopback hosts.",
      };
    }
    if (!url.port) {
      return { ok: false, code: "port", message: "Fixture URLs must include an explicit port." };
    }
  }
  if (policy.allowedOrigins && !policy.allowedOrigins.includes(url.origin)) {
    return { ok: false, code: "origin", message: "Origin is outside the approved policy." };
  }
  const numericHost = /^\d+(\.\d+){0,3}$/.test(hostname);
  const literal = expandIPv4(hostname) ?? (isIP(hostname) ? hostname : null);
  if (numericHost && !literal) {
    return { ok: false, code: "blocked_host", message: "Host is not a public staging target." };
  }
  if (literal) {
    const addressVerdict = classifyAddress(literal);
    if (policy.mode === "public-staging" || policy.mode === "public-internet") {
      if (!addressVerdict.ok) return addressVerdict;
    } else if (!isLoopbackAddress(literal) && !addressVerdict.ok) {
      return {
        ok: false,
        code: "blocked_address",
        message: "Fixture mode only permits loopback addresses.",
      };
    } else if (!isLoopbackAddress(literal)) {
      return {
        ok: false,
        code: "blocked_address",
        message: "Fixture mode only permits loopback addresses.",
      };
    }
  }
  return { ok: true, url };
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const expanded = expandIPv4(host);
  if (expanded?.startsWith("127.")) return true;
  if (host === "::1" || host === "[::1]") return true;
  return false;
}

export type Resolver = (hostname: string) => Promise<string[]>;

export async function assertResolvedAddresses(
  hostname: string,
  mode: FetchPolicyMode,
  resolver: Resolver,
): Promise<UrlVerdict> {
  let addresses: string[];
  try {
    addresses = await resolver(hostname);
  } catch {
    return { ok: false, code: "dns", message: "Host did not resolve." };
  }
  if (addresses.length === 0) {
    return { ok: false, code: "dns", message: "Host did not resolve." };
  }
  for (const address of addresses) {
    if (mode === "dev-fixture") {
      if (!isLoopbackAddress(address)) {
        return {
          ok: false,
          code: "blocked_address",
          message: "Fixture DNS resolved outside loopback.",
        };
      }
      continue;
    }
    const verdict = classifyAddress(address);
    if (!verdict.ok) return verdict;
  }
  return { ok: true, url: new URL("https://example.com") };
}

export function isPublicFetchMode(mode: FetchPolicyMode): boolean {
  return mode === "public-staging" || mode === "public-internet";
}
