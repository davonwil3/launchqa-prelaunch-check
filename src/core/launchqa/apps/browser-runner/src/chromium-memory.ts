import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

type PsRow = { pid: number; ppid: number; rssKb: number; comm: string };

function readProcessTable(): PsRow[] {
  try {
    const out = execSync("ps -eo pid=,ppid=,rss=,comm=", { encoding: "utf8", maxBuffer: 512_000 });
    const rows: PsRow[] = [];
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      if (!match) continue;
      rows.push({
        pid: Number.parseInt(match[1]!, 10),
        ppid: Number.parseInt(match[2]!, 10),
        rssKb: Number.parseInt(match[3]!, 10) || 0,
        comm: match[4]!,
      });
    }
    return rows;
  } catch {
    return [];
  }
}

function descendantPids(rootPid: number, rows: PsRow[]): Set<number> {
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const seen = new Set<number>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const kids = children.get(pid) ?? [];
    for (const child of kids) queue.push(child);
  }
  return seen;
}

function isChromiumComm(comm: string): boolean {
  const lower = comm.toLowerCase();
  return (
    lower.includes("chromium") ||
    lower.includes("chrome") ||
    lower.includes("headless_shell") ||
    lower.includes("playwright")
  );
}

/** Sum RSS (bytes) of chromium processes in this Node process's descendant tree only. */
export function sumChromiumDescendantRssBytes(rootPid = process.pid): number {
  const rows = readProcessTable();
  if (rows.length === 0) return 0;
  const tree = descendantPids(rootPid, rows);
  let kb = 0;
  for (const row of rows) {
    if (!tree.has(row.pid)) continue;
    if (row.pid === rootPid) continue;
    if (!isChromiumComm(row.comm)) continue;
    kb += row.rssKb;
  }
  return kb * 1_024;
}

function procFile(pid: number | string, name: string): string {
  try {
    return readFileSync(`/proc/${pid}/${name}`, "utf8");
  } catch {
    return "";
  }
}

/**
 * Memory of this process and everything it started, read from /proc so it needs no `ps`. Proportional set
 * size counts memory that Chromium processes share only once; resident size is the fallback.
 */
export function processTreeBytes(rootPid = process.pid): number {
  let pids: number[];
  try {
    pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number);
  } catch {
    return process.memoryUsage().rss;
  }
  // The command name in `stat` may contain spaces, so fields are counted after its closing parenthesis.
  const rows = pids.map((pid) => {
    const stat = procFile(pid, "stat");
    return { pid, ppid: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) || 0, rssKb: 0, comm: "" };
  });
  let kb = 0;
  for (const pid of descendantPids(rootPid, rows)) {
    const line =
      procFile(pid, "smaps_rollup").match(/^Pss:\s+(\d+) kB/m) ?? procFile(pid, "status").match(/^VmRSS:\s+(\d+) kB/m);
    kb += line ? Number.parseInt(line[1]!, 10) : 0;
  }
  return kb * 1_024;
}
