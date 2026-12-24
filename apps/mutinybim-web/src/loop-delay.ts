import { constants, PerformanceObserver } from "node:perf_hooks";
import { onTimedWork } from "@permitzip/bim-kernel";

const PERIOD_MS = 1000;
const WARN_LATE_MS = 2000;
const LISTED = 6;

interface Doing {
  readonly name: string;
  readonly since: number;
}

/** Requests, messages and tool calls not answered yet. */
const doing = new Set<Doing>();
/** The ones answered since the last tick: they can be what held it up. */
let done: Doing[] = [];

/** What one request or tool call is, until the returned function says it ended. The name must be fixed words: never an address, id or model name. */
export function startDoing(name: string): () => void {
  const one: Doing = { name, since: performance.now() };
  doing.add(one);
  return () => { if (doing.delete(one)) done.push(one); };
}

/** Only words the code knows: a path, message or tool name comes from outside and could hold anything. */
const word = (value: unknown, known: RegExp) => (typeof value === "string" && known.test(value) ? value : "other");
const ROUTE = /^(?:api|m|models|approvals|oauth|sync|files|login|signup|settings|healthz|cli|assets)?$/;
const MESSAGE = /^\{"type":"([a-z][a-z_]{1,40})"/;

/** One HTTP request. A tool call names itself (`startToolCall`), and an open tool stream isn't work. */
export function startRequest(req: { readonly method?: string | undefined; readonly url?: string | undefined }): () => void {
  const route = req.url?.split(/[/?]/, 2)[1];
  if (route === "mcp") return () => {};
  return startDoing(`${word(req.method, /^[A-Z]{3,7}$/)} /${word(route, ROUTE)}`);
}

/** One message to the tool server: which tool, or which kind of message. */
export function startToolCall(body: unknown): () => void {
  if (typeof body !== "object" || body === null || !("method" in body)) return startDoing("tool server message");
  const { method } = body;
  if (method !== "tools/call") return startDoing(`tool server ${word(method, /^[a-z]+(?:\/[a-z_]+){0,2}$/)}`);
  const params = "params" in body ? body.params : undefined;
  return startDoing(`tool ${word(typeof params === "object" && params !== null && "name" in params ? params.name : undefined, /^bim_[a-z_]{1,60}$/)}`);
}

/** The same model connection, each message counted while it is handled. */
export function messagesNamed<T extends { receive(raw: string): Promise<void> }>(connection: T): T {
  return {
    ...connection,
    async receive(raw: string) {
      const end = startDoing(`model message ${MESSAGE.exec(raw.slice(0, 60))?.[1] ?? "other"}`);
      try {
        await connection.receive(raw);
      } finally {
        end();
      }
    },
  };
}

interface Held {
  ms: number;
  longestMs: number;
  times: number;
  records?: number;
}

/** Adds one piece of `ms` to what `what` has taken. */
function add(to: Map<string, Held>, what: string, ms: number, records?: number): void {
  const held = to.get(what);
  if (!held) {
    to.set(what, { ms, longestMs: ms, times: 1, ...(records === undefined ? {} : { records }) });
    return;
  }
  held.ms += ms;
  held.longestMs = Math.max(held.longestMs, ms);
  held.times += 1;
  if (records !== undefined) held.records = Math.max(held.records ?? 0, records);
}

/** The longest first, as text, so the log prints each line whole. */
const list = (held: ReadonlyMap<string, Held>) => [...held].sort(([, a], [, b]) => b.ms - a.ms).slice(0, LISTED)
  .map(([what, { ms, longestMs, times, records }]) => `${what}: ${Math.round(ms)} ms${times > 1 ? ` in ${times}, longest ${Math.round(longestMs)}` : ""}${records === undefined ? "" : `, ${records} records`}`).join("; ");

const kindOf = (entry: object) =>
  "detail" in entry && typeof entry.detail === "object" && entry.detail !== null && "kind" in entry.detail ? entry.detail.kind : undefined;

/**
 * A delayed callback can explain why even a cheap health check timed out.
 * Measure each interval independently on a monotonic clock. CPU is cumulative
 * across the web process's threads, not a single request or a child process.
 *
 * A late tick also says what ran meanwhile: `work` is the timed pieces with
 * their own time, `unnamedMs` what no piece accounts for, and `doing` the
 * requests and tools under way, newest first. `memory` is the time spent
 * freeing memory. That can fall inside any piece, so it counts there too.
 * A full collection counts from the start of its marking. Node reports only
 * the short stop at the end, though marking a large heap takes far longer.
 */
export function watchLoopDelay(): NodeJS.Timeout {
  let last = performance.now();
  let cpu = process.cpuUsage();
  let heap = process.memoryUsage().heapUsed;
  let work = new Map<string, Held>();
  let memory = new Map<string, Held>();
  let marking: number | null = null;
  done = [];
  onTimedWork(({ what, ms, records }) => add(work, what, ms, records));
  new PerformanceObserver((seen) => {
    for (const entry of seen.getEntries()) {
      const kind = kindOf(entry);
      if (kind === constants.NODE_PERFORMANCE_GC_INCREMENTAL) marking = entry.startTime;
      else if (kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
        add(memory, "full collection", entry.startTime + entry.duration - (marking ?? entry.startTime));
        marking = null;
      } else add(memory, "small collections", entry.duration);
    }
  }).observe({ entryTypes: ["gc"] });
  return setInterval(() => {
    const now = performance.now();
    const elapsed = now - last;
    last = now;
    const usage = process.cpuUsage();
    const cpuMicros = usage.user + usage.system - cpu.user - cpu.system;
    cpu = usage;
    const ran = work;
    const ended = done;
    work = new Map();
    done = [];
    const { rss, heapUsed } = process.memoryUsage();
    const heapBefore = heap;
    heap = heapUsed;
    if (elapsed < PERIOD_MS + WARN_LATE_MS) {
      memory = new Map();
      return;
    }
    const named = [...ran.values()].reduce((sum, { ms }) => sum + ms, 0);
    const under = [...doing, ...ended].sort((a, b) => b.since - a.since);
    const line = {
      delayMs: Math.round(elapsed - PERIOD_MS),
      elapsedMs: Math.round(elapsed),
      cpuMs: Math.round(cpuMicros / 1000),
      rssMiB: Math.round(rss / 1024 ** 2),
      heapUsedMiB: Math.round(heapUsed / 1024 ** 2),
      heapBeforeMiB: Math.round(heapBefore / 1024 ** 2),
      work: list(ran) || "none timed",
      unnamedMs: Math.max(0, Math.round(elapsed - named)),
      doing: under.slice(0, LISTED).map((one) => `${one.name} ${((now - one.since) / 1000).toFixed(1)} s`).join("; ") || "nothing",
      doingCount: under.length,
    };
    // A collection is reported a turn or two after it ran.
    setImmediate(() => setImmediate(() => {
      if (marking !== null) add(memory, "full collection not finished", now - marking);
      console.warn("[mutinybim-web] event loop delayed", { ...line, memory: list(memory) || "none" });
      memory = new Map();
    }));
  }, PERIOD_MS).unref();
}
