/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { defineScript, routes, runScript, sliceModel, type ScriptDefinition } from "../src";

installFirstPartyAddOns();

function site(withTurn = false) {
  const b = referenceDistribution();
  for (const [idPrefix, y] of [["span", 0], ["other", 5000]] as const) b.ok({
    type: "route_run", idPrefix, levelId: "lvl-1", domain: "conduit",
    system: { id: "power", kind: "power", name: "Power" },
    size: { shape: "conduit", tradeSizeMm: 63.5, conduitType: "emt" },
    elevationMm: 2500, points: [{ x: 0, y }, { x: 5000, y }, ...(withTurn ? [{ x: 5000, y: y + 2500 }] : [])],
  });
  b.ok({ type: "edit_service_link", linkId: "f-h1", realizedBy: ["span-s1"] });
  return (def: ScriptDefinition) => runScript(def, {
    slice: sliceModel(b.head, def.manifest.reads), values: {}, scriptHash: "sha256:service-runs",
  });
}

test("a service script sees assignment changes immediately", async () => {
  const run = site();
  const result = await run(defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      routes.assignServiceRuns(ctx, "f-h1", []);
      routes.assignServiceRuns(ctx, "f-t1", ["span-s1"]);
      ctx.report("spans", [routes.serviceRuns(ctx, "f-h1"), routes.serviceRuns(ctx, "f-t1")]);
    },
  }));
  expect(result).toMatchObject({ kind: "edits", report: [{ label: "spans", value: [[], ["span-s1"]] }] });
});

test("an existing partial service edit keeps its assigned span", async () => {
  const run = site();
  const result = await run(defineScript({
    kind: "layout", reads: { kinds: ["part", "service_link"], levels: true }, parameters: {},
    run(ctx) {
      expect(ctx.model.find("other-s1")).toBeUndefined();
      ctx.edit({ type: "edit_service_link", linkId: "f-h1", description: "Panel H1" });
      ctx.report("retained", routes.serviceRuns(ctx, "f-h1"));
    },
  }));
  expect(result).toMatchObject({ kind: "edits", report: [{ label: "retained", value: ["span-s1"] }] });
});

test("a run-only preview refuses to delete an assigned span but allows a free one", async () => {
  const run = site();
  const remove = (prefix: string) => run(defineScript({
    kind: "layout", reads: { kinds: ["run_segment", "run_fitting", "mep_system"], levels: true }, parameters: {},
    run(ctx) { routes.deleteRun(ctx, { prefix }); },
  }));
  await expect(remove("span")).rejects.toThrow(/assignment on f-h1/);
  await expect(remove("other")).resolves.toMatchObject({ kind: "edits" });
});

test("a fitting-only preview checks assignments on the segments it brings in", async () => {
  const run = site(true);
  const remove = (prefix: string) => run(defineScript({
    kind: "layout", reads: { ids: [prefix + "-f1"] }, parameters: {},
    run(ctx) { routes.deleteRun(ctx, { prefix }); },
  }));
  await expect(remove("span")).rejects.toThrow(/assignment on f-h1/);
  await expect(remove("other")).resolves.toMatchObject({ kind: "edits" });
});
