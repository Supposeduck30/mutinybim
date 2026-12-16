/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { canonicalJson } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checks, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const { mm } = units;
const rectangle = (x = 0, end = x + 600) => [{ x, y: 0 }, { x: end, y: 0 }, { x: end, y: 2000 }, { x, y: 2000 }];
const patch = (from = 0, to = 600) => rectangle(from, to).map(({ x, y }) => ({ x: mm(x), y: mm(y) }));
const pair = { insulationId: "layer", counterpartId: "lining" };
const fit = { insulationId: "layer", liningId: "lining", interface: { face: "underside", outline: patch() }, tolerance: mm(1) } as const;

function roof(m: Log, elementId: string, base: number, rise = 0, direction = 0) {
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId, levelId: "L2",
    placement: { kind: "area", outline: rectangle() }, size: { thicknessMm: 100 },
    values: {
      "architecture.roof_form": rise ? "shed" : "flat", "architecture.base_offset_mm": base,
      "architecture.slope_rise": rise, "architecture.slope_direction_deg": direction,
    },
  });
}

function layers(gap: number, shift = 0) {
  const m = twoLevels();
  roof(m, "layer", 0);
  m.ok({
    type: "create_element", kind: "slab", elementId: "lining", levelId: "L2", baseOffsetMm: -gap,
    placement: { kind: "area", outline: rectangle(shift) }, size: { thicknessMm: 15 },
  });
  return m;
}

async function inspect(m: Log, read: (ctx: ScriptContext) => unknown) {
  const before = canonicalJson(m.head);
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) { ctx.report("Inspection", read(ctx)); },
  });
  const slice = sliceModel(m.head, script.manifest.reads);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:insulation" });
  expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
  expect(canonicalJson(m.head)).toBe(before);
  return out.report?.[0]?.value;
}

function member(material: string) {
  const m = twoLevels();
  roof(m, "layer", -12);
  m.ok({
    type: "create_element", kind: "beam", elementId: "member", levelId: "L2",
    placement: { kind: "line", start: { x: 300, y: 100 }, end: { x: 300, y: 1900 } },
    size: { widthMm: 50, depthMm: 80 }, values: { "material.id": `architecture.${material}` },
  });
  return m;
}

it.each(["wood_oak", "steel", "gypsum_partition"])("measures penetration independently of the selected %s material", async material => {
  const ids = { insulationId: "layer", counterpartId: "member" };
  expect(await inspect(member(material), ctx => checks.insulationPenetration(ctx, ids)))
    .toMatchObject({ ...ids, status: "collision", penetrationMm: 12, toleranceMm: 1 });
});

it("uses a legacy beam's named partition level and refuses an unresolved elevation", async () => {
  const m = member("steel");
  const beam = m.head.elements.member;
  if (beam?.kind !== "beam" || !beam.partition) throw new Error("Missing beam partition");
  for (const [level, status] of [["Level 2", "collision"], ["unknown", "not_verified"]] as const) {
    const legacy = { ...beam, placement: undefined, partition: { ...beam.partition, level } };
    m.head = { ...m.head, elements: { ...m.head.elements, member: legacy } };
    expect(await inspect(m, ctx => checks.insulationPenetration(ctx, { ...pair, counterpartId: "member" })))
      .toMatchObject({ status });
  }
});

it("accepts shared faces and treats the penetration tolerance as inclusive", async () => {
  expect(await inspect(layers(0), ctx => [
    checks.insulationPenetration(ctx, { ...pair, tolerance: mm(0) }),
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(0) }),
  ])).toMatchObject([{ status: "clear", penetrationMm: 0 }, { status: "fit", minGapMm: 0, maxGapMm: 0 }]);
  expect(await inspect(layers(-2), ctx => [
    checks.insulationPenetration(ctx, { ...pair, tolerance: mm(2) }),
    checks.insulationPenetration(ctx, pair),
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(0) }),
  ])).toMatchObject([
    { status: "clear", penetrationMm: 2 }, { status: "collision", penetrationMm: 2 },
    { status: "mismatch", minGapMm: -2, maxGapMm: -2 },
  ]);
});

it("separates overlapping bounds and measures a pitched air gap along the insulation normal", async () => {
  const m = twoLevels();
  roof(m, "layer", 0, 0.5);
  // 20 mm normal to a 1:2 pitch is 22.36 mm vertically. Allow for the horizontal shift.
  roof(m, "lining", -100 - 20 * Math.hypot(1, 0.5), 0.5);
  expect(await inspect(m, ctx => [
    checks.insulationPenetration(ctx, pair),
    checks.insulationFit(ctx, { ...fit, interface: { face: "underside", outline: patch(10, 590) }, expectedGap: mm(20) }),
  ])).toMatchObject([
    { status: "clear", penetrationMm: 0 },
    { status: "fit", minGapMm: expect.closeTo(20), maxGapMm: expect.closeTo(20) },
  ]);
});

it("compares the same gap against explicit contact, a specified gap and a missing expectation", async () => {
  expect(await inspect(layers(20), ctx => [
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(0) }),
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(19) }),
    checks.insulationFit(ctx, {
      ...fit, insulationId: "lining", liningId: "layer", interface: { face: "top", outline: patch() }, expectedGap: mm(20),
    }),
    checks.insulationFit(ctx, fit),
  ])).toMatchObject([
    { insulationId: "layer", liningId: "lining", status: "mismatch", minGapMm: 20, maxGapMm: 20, expectedGapMm: 0 },
    { status: "fit", expectedGapMm: 19, toleranceMm: 1 },
    { insulationId: "lining", liningId: "layer", status: "fit", minGapMm: 20, maxGapMm: 20 },
    { status: "not_verified", minGapMm: 20, maxGapMm: 20, reason: expect.any(String) },
  ]);
});

it("rejects a single touching corner despite complete coverage", async () => {
  const m = twoLevels();
  roof(m, "layer", 0);
  // Top rises by 0.1 mm per mm in both x and y. Only (600, 2000) reaches the underside.
  roof(m, "lining", -360, Math.SQRT2 / 10, 45);
  expect(await inspect(m, ctx => checks.insulationFit(ctx, { ...fit, expectedGap: mm(0) })))
    .toMatchObject({ status: "mismatch", coverage: 1, minGapMm: expect.closeTo(0), maxGapMm: expect.closeTo(260) });
});

it("rejects full contact when a 550 mm shift leaves only a 50 mm strip in contact", async () => {
  expect(await inspect(layers(0, 550), ctx => [
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(0) }),
    checks.insulationFit(ctx, { ...fit, interface: { face: "underside", outline: patch(550, 600) }, expectedGap: mm(0) }),
  ])).toMatchObject([
    { status: "mismatch", fullCoverage: false, coverage: expect.closeTo(1 / 12, 6), interfaceAreaM2: 1.2, coveredAreaM2: expect.closeTo(0.1) },
    { status: "fit", fullCoverage: true, coverage: 1 },
  ]);
});

it("keeps missing, unsupported and degenerate inputs unverified", async () => {
  const m = layers(0);
  m.ok({
    type: "create_element", kind: "slab", elementId: "cut", levelId: "L2", size: { thicknessMm: 15 },
    placement: { kind: "area", outline: rectangle(), holes: [rectangle(100, 500).map(({ x, y }) => ({ x, y: 500 + y / 2 }))] },
  });
  const results = await inspect(m, ctx => [
    checks.insulationPenetration(ctx, { ...pair, insulationId: "absent" }),
    checks.insulationPenetration(ctx, { ...pair, counterpartId: "cut" }),
    checks.insulationPenetration(ctx, { ...pair, tolerance: mm(-1) }),
    checks.insulationFit(ctx, { ...fit, liningId: "absent", expectedGap: mm(0) }),
    checks.insulationFit(ctx, { ...fit, liningId: "cut", expectedGap: mm(0) }),
    checks.insulationFit(ctx, { ...fit, expectedGap: units.acFt(1) }),
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(0), interface: { face: "underside", outline: patch().slice(0, 2) } }),
    checks.insulationFit(ctx, { ...fit, expectedGap: mm(-1) }),
  ]);
  expect(results).toMatchObject(Array(8).fill({ status: "not_verified", reason: expect.any(String) }));
});

it("does not certify a fallback section or malformed roof", async () => {
  const m = member("steel");
  const beam = m.head.elements.member;
  const layer = m.head.elements.layer;
  if (beam?.kind !== "beam" || !layer) throw new Error("Missing synthetic beam or roof");
  const ids = { insulationId: "layer", counterpartId: "member" };
  const unconfirmed = { ...beam, classId: "struct.beam_steel", sectionName: "unknown", widthMm: undefined, depthMm: undefined };
  m.head = { ...m.head, elements: { ...m.head.elements, member: unconfirmed } };
  expect(await inspect(m, ctx => checks.insulationPenetration(ctx, ids))).toMatchObject({ status: "not_verified" });
  // Simulate an incomplete stored record, missing the slope direction.
  const malformed = { ...layer };
  Object.assign(malformed, { slope: { rise: 0.4 } });
  m.head = { ...m.head, elements: { ...m.head.elements, member: beam, layer: malformed } };
  expect(await inspect(m, ctx => checks.insulationPenetration(ctx, ids))).toMatchObject({ status: "not_verified" });
});
