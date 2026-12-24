/** @jest-environment node */
import { constants } from "node:perf_hooks";
import { onTimedWork, timedSteps, timedWork } from "@permitzip/bim-kernel";
import { messagesNamed, startRequest, startToolCall, watchLoopDelay } from "../src/loop-delay";

type Seen = (list: { getEntries(): readonly object[] }) => void;
let seen: Seen = () => {};
jest.mock("node:perf_hooks", () => ({
  ...jest.requireActual<object>("node:perf_hooks"),
  PerformanceObserver: class {
    constructor(callback: Seen) { seen = callback; }
    observe() {}
  },
}));

let clock = 0;
let warn: jest.SpyInstance;
let timer: NodeJS.Timeout;
const tick = (elapsed: number) => {
  clock += elapsed;
  // The line is written two turns after the tick, and a turn is 1 ms on this clock.
  jest.advanceTimersByTime(1002);
};
const handledBy = (handled: Promise<void>) => messagesNamed({ receive: (_raw: string) => handled });
const last = () => warn.mock.calls.at(-1)?.[1] as { work: string; memory: string; unnamedMs: number; doing: string; doingCount: number };

beforeEach(() => {
  clock = 0;
  jest.useFakeTimers({ doNotFake: ["performance"] });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(performance, "now").mockImplementation(() => clock);
  timer = watchLoopDelay();
});
afterEach(() => {
  clearInterval(timer);
  onTimedWork(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("warns on late ticks without accumulating drift or logging request data", () => {
  expect(timer.hasRef()).toBe(false);
  tick(1000);
  tick(2999);
  tick(2999);
  expect(warn).not.toHaveBeenCalled();
  tick(6200);
  expect(warn.mock.calls).toEqual([["[mutinybim-web] event loop delayed", {
    delayMs: 5200, elapsedMs: 6200, cpuMs: expect.any(Number),
    rssMiB: expect.any(Number), heapUsedMiB: expect.any(Number), heapBeforeMiB: expect.any(Number),
    work: "none timed", unnamedMs: 6200, doing: "nothing", doingCount: 0, memory: "none",
  }]]);
  tick(1000);
  expect(warn).toHaveBeenCalledTimes(1);
  tick(3000);
  expect(warn).toHaveBeenCalledTimes(2);
  clearInterval(timer);
  tick(8000);
  expect(warn).toHaveBeenCalledTimes(2);
});

it("names the work that held it up, each piece by its own time", () => {
  tick(1000);
  timedWork("index a model for checks", 8000, () => {
    clock += 500;
    timedWork("part solids for clashes", undefined, () => { clock += 3000; });
  });
  function* checks() { clock += 200; yield; clock += 300; return 1; }
  const steps = timedSteps("rule part-clearance", undefined, checks());
  while (!steps.next().done);
  tick(100);
  expect(last()).toMatchObject({
    work: "part solids for clashes: 3000 ms; index a model for checks: 500 ms, 8000 records; rule part-clearance: 500 ms in 2, longest 300",
    unnamedMs: 100,
  });
  // The next late tick starts afresh.
  tick(4000);
  expect(last()).toMatchObject({ work: "none timed", unnamedMs: 4000 });
});

it("says how long freeing memory took, though it is reported late", () => {
  const { NODE_PERFORMANCE_GC_MAJOR: full, NODE_PERFORMANCE_GC_MINOR: small, NODE_PERFORMANCE_GC_INCREMENTAL: marking } = constants;
  const collected = (kind: number, startTime: number, duration: number) => seen({ getEntries: () => [{ startTime, duration, detail: { kind } }] });
  collected(full, 0, 900);
  tick(1000);
  collected(marking, 2000, 30);
  collected(small, 2100, 40);
  collected(small, 2200, 10);
  // Reported just after the late tick.
  setTimeout(() => collected(full, 7900, 50), 999);
  tick(7000);
  expect(last()).toMatchObject({ memory: "full collection: 5950 ms; small collections: 50 ms in 2, longest 40", unnamedMs: 7000 });
  collected(marking, 9000, 30);
  tick(3000);
  expect(last().memory).toBe("full collection not finished: 2000 ms");
  tick(1000);
  collected(full, 12_500, 100);
  tick(3000);
  expect(last().memory).toBe("full collection: 3600 ms");
  tick(3000);
  expect(last().memory).toBe("none");
});

it("passes a failure on, and still counts its time", () => {
  expect(() => timedWork("model checks", undefined, () => { clock += 3000; throw new Error("no"); })).toThrow("no");
  tick(0);
  expect(last().work).toBe("model checks: 3000 ms");
});

it("names the requests, tools and messages under way, and those that ended in the delay", async () => {
  const called = startToolCall({ method: "tools/call", params: { name: "bim_run_script" } });
  tick(1000);
  const answered = startRequest({ method: "GET", url: "/api/hosted/approvals/waiting?token=secret" });
  const reply = Promise.withResolvers<void>();
  const received = handledBy(reply.promise).receive('{"type":"hello","modelId":"private-model"}');
  clock += 3000;
  answered();
  tick(500);
  expect(last()).toMatchObject({ doing: "model message hello 3.5 s; GET /api 3.5 s; tool bim_run_script 4.5 s", doingCount: 3 });
  reply.resolve();
  await received;
  tick(1000);
  tick(3000);
  expect(last().doing).toBe("tool bim_run_script 8.5 s");
  called();
});

it("never logs a name that came from outside", async () => {
  startRequest({ method: "GET", url: "/secret-token/x" });
  startRequest({ method: "GET", url: "/mcp" });
  startToolCall({ method: "tools/call", params: { name: "person@example.test" } });
  startToolCall({ method: "someone's words" });
  startToolCall(null);
  void handledBy(new Promise<void>(() => {})).receive('{"modelId":"private-model"}');
  tick(5000);
  expect(last().doing.split("; ").map((one) => one.replace(/ [\d.]+ s$/, "")).sort()).toEqual([
    "GET /other", "model message other", "tool other", "tool server message", "tool server other",
  ]);
});
