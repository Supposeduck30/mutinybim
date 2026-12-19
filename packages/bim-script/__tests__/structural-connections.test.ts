/**
 * @jest-environment node
 *
 * Structural connections through the script kit: building.connectionType,
 * building.connection, building.setConnection, building.connectionSchedule
 * and building.connectionCheck, the commands they send and what the lint
 * rule reports on the applied model. Forces cross the kit as measures.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { connectionSchedule as packSchedule } from "@permitzip/bim-pack-structural";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const ft = units.ft;
const kip = (v: number) => units.of("force", v, "kip");
const READS: ScriptReads = { levels: true, kinds: ["struct.connection", "struct.connection_type", "beam", "column", "wall", "slab", "component", "view"] };

function start(): ModelState {
  let m: ModelState = { modelId: "connections-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of [
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3353 },
    { type: "create_view", viewId: "detail-ut1", name: "UT-1 DETAIL", viewType: "detail", props: { scale: 8, discipline: "structure" } },
  ] as Command[]) {
    const r = withFeatures(() => executeCommand(m, c));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  return m;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void, reads: ScriptReads = READS) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const output = (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:connections-kit" }))) as ScriptOutput;
  if (output.kind !== "edits") throw new Error(`unexpected ${output.kind}`);
  let next = model;
  for (const batch of output.batches) {
    const done = withFeatures(() => executeCommand(next, batch));
    if (!done.ok) throw new Error(done.error.message);
    next = done.model;
  }
  return { output, model: next, report: (label: string) => output.report?.find((r) => r.label === label)?.value };
}

function bay(ctx: ScriptContext) {
  const beam = (id: string, mark: string, x0: number, y0: number, x1: number, y1: number) =>
    building.beam(ctx, { id, level: "L2", from: { x: ft(x0), y: ft(y0) }, to: { x: ft(x1), y: ft(y1) }, section: id.startsWith("dt") ? "12DT30" : id === "lb1" ? "L42/24" : "IT42/24", mark });
  beam("lb1", "LB-1", 0, 0, 36, 0);
  beam("it1", "IT-1", 0, 62, 36, 62);
  beam("dt1", "DT-1", 6, 1, 6, 61);
  beam("dt2", "DT-2", 18, 1, 18, 61);
  building.connectionType(ctx, {
    id: "ut1", mark: "UT-1", pieces: [{ role: "embed", description: "PL 3/8 with (2) 1/2 in. studs", count: 2 }, { role: "weld", description: "Fillet", size: units.in(0.25), length: units.in(3) }],
    tension: kip(6), shear: kip(9), detailView: "detail-ut1",
  });
}

describe("building.connection* (structural connections in the kit)", () => {
  it("defines a type, places it at tee ends, schedules and checks them", async () => {
    const { model, report } = await run(start(), (ctx) => {
      bay(ctx);
      building.connection(ctx, { id: "c1s", member: "dt1", end: "start", support: "lb1", type: "UT-1", count: 2, tension: kip(9.6) });
      building.connection(ctx, { id: "c1e", member: "dt1", end: "end", support: "it1", type: "ut1", count: 2, tension: kip(14.4), shear: kip(6) });
      building.connection(ctx, { id: "c2s", member: "dt2", end: "start", support: "lb1", type: "UT-1", count: 2 });
      ctx.report("check", building.connectionCheck(ctx));
      building.setConnection(ctx, "c1e", { count: 3 });
      ctx.report("after", building.connectionCheck(ctx, { members: ["dt1"] }));
      ctx.report("schedule", building.connectionSchedule(ctx));
    });
    const check = report("check") as { ok: boolean; issues: { code: string; memberId: string; end: string; message: string }[] };
    expect(check.ok).toBe(false);
    expect(check.issues.map((i) => [i.code, i.memberId, i.end])).toEqual([["tension_over_capacity", "dt1", "end"], ["unconnected_end", "dt2", "end"]]);
    expect(check.issues[0]!.message).toBe("UT-1 at the end of DT-1: tension 14.4 kip is over its capacity of 12 kip (2 × 6 kip). Add pieces or choose a stronger type.");
    expect(report("after")).toEqual({ ok: true, issues: [] });
    const schedule = report("schedule") as { connections: { id: string; count: number; tensionDemand: unknown; tensionCapacity: unknown }[]; types: { mark: string; joints: number; pieceCount: number; detailView: string }[]; levels: unknown[] };
    expect(schedule.connections.find((r) => r.id === "c1e")).toMatchObject({ count: 3, tensionDemand: kip(14.4), tensionCapacity: kip(18) });
    expect(schedule.types).toEqual([expect.objectContaining({ mark: "UT-1", joints: 3, pieceCount: 7, detailView: "UT-1 DETAIL" })]);
    expect(schedule.levels).toEqual([{ levelId: "L2", level: "Level 2", joints: 3, pieces: { "UT-1": 7 } }]);
    // Stored in SI on the model.
    expect(model.elements.c1e).toMatchObject({ kind: "struct.connection", hostId: "dt1", end: "end", supportId: "it1", typeId: "ut1", count: 3 });
    expect((model.elements.ut1 as unknown as { components: { sizeMm?: number }[] }).components[1]!.sizeMm).toBeCloseTo(6.35, 3);
    expect(packSchedule(model).rows).toHaveLength(3);
    // The struct.connection lint rule reports the end still open on the saved model.
    const engine = new LintEngine(activeLintRules().filter((rule) => rule.id === "struct.connection"));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).map((f) => [f.rule, f.severity, f.elementIds])).toEqual([["struct.connection", "warning", ["dt2"]]]);
  });

  it("links a type to a detail later and reads the type by mark", async () => {
    const { model } = await run(start(), (ctx) => {
      bay(ctx);
      building.connectionType(ctx, { id: "ut2", mark: "UT-2" });
      building.setConnectionType(ctx, "UT-2", { detailView: "detail-ut1", capacity: { tension: kip(4) } });
    });
    expect(model.elements.ut2).toMatchObject({ mark: "UT-2", detailViewId: "detail-ut1" });
    expect((model.elements.ut2 as unknown as { capacity: { tensionN: number } }).capacity.tensionN).toBeCloseTo(17_792.89, 1);
  });

  it("refuses an unknown type, a force given as a length, and a read that would hide members", async () => {
    await expect(run(start(), (ctx) => {
      bay(ctx);
      building.connection(ctx, { member: "dt1", end: "start", support: "lb1", type: "UT-9" });
    })).rejects.toThrow(/No connection type UT-9.*UT-1/);
    await expect(run(start(), (ctx) => {
      bay(ctx);
      building.connection(ctx, { member: "dt1", end: "start", support: "lb1", type: "UT-1", tension: ft(2) });
    })).rejects.toThrow(/is a force/);
    await expect(run(start(), (ctx) => {
      building.connectionSchedule(ctx);
    }, { levels: true })).rejects.toThrow(/reads every connection.*"struct.connection"/);
  });
});
