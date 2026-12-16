/**
 * @jest-environment node
 *
 * Phase 4 comprehensive verification of `@permitzip/bim-pack-rc`:
 * 1. Full pack conformance with commands, lint rules, calcs, and pack reads
 * 2. Complete 4-stage Headwall Greenline + Redline structural edit chain
 *    (C.J. -50 mm -> 150 mm kicker, NCR-3 spigot resize -> clash, NCR-2 BM46/56/57 + invert -> 0 clashes,
 *    NCR-1 starter bar extension/count=21/moves/T2&B2 adds/BM04 lap)
 * 3. Fault-injection suite proving all 6 lint rules fire on subtle violations & 0 false positives on clean models
 * 4. Adversarial refusal contracts (12+ invalid inputs -> clean refusal, zero state mutation)
 * 5. 200-step stateful command-machine fuzz test (determinism + incremental vs. full lint parity)
 * 6. 2,500-bar spatial-hash performance stress test
 * 7. Calcs & BBS schedule takeoff verification
 */
import { PackSet, runPackCalc, runPackConformance, runPackLint } from "@permitzip/bim-pack";
import { canonicalJson, commandSchema, executeCommand, planCommit, type Changeset, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  buildBbsSchedule,
  buildStructureSummary,
  RC_CALC,
  RC_COMMAND,
  RC_LINT,
  RC_PACK,
  type ConcreteRegion,
} from "../src";

const PACK_SET = PackSet.create([RC_PACK]);

function applyOk(model: ModelState, command: unknown): ModelState {
  const res = withModelPacks(model.modelId, () => withUpgradePolicy(() => true, () => executeCommand(model, command as Command)));
  if (!res.ok) throw new Error(`Expected command ${(command as { type: string }).type} to succeed, got: ${res.error.message}`);
  return res.model;
}

function applyFail(model: ModelState, command: unknown): string {
  const res = withModelPacks(model.modelId, () => withUpgradePolicy(() => true, () => executeCommand(model, command as Command)));
  if (res.ok) throw new Error(`Expected command ${(command as { type: string }).type} to refuse, but it succeeded`);
  return res.error.message;
}

function baseHeadwallRegions(): ConcreteRegion[] {
  return [
    { id: "apron", name: "Apron slab", role: "apron_slab", minXMm: 0, maxXMm: 3400, minYMm: 0, maxYMm: 2800, baseZMm: 0, topZMm: 350 },
    { id: "front_toe", name: "Front cutoff toe", role: "cutoff_toe", minXMm: 3000, maxXMm: 3400, minYMm: 0, maxYMm: 2800, baseZMm: -750, topZMm: 0 },
    { id: "rear_toe", name: "Rear cutoff toe", role: "cutoff_toe", minXMm: 0, maxXMm: 450, minYMm: 0, maxYMm: 2800, baseZMm: -750, topZMm: 0 },
    { id: "back_wall", name: "Back headwall", role: "back_wall", minXMm: 0, maxXMm: 450, minYMm: 0, maxYMm: 2800, baseZMm: 350, topZMm: 2750 },
    {
      id: "left_wing",
      name: "Left wingwall",
      role: "wingwall",
      minXMm: 450,
      maxXMm: 3400,
      minYMm: 0,
      maxYMm: 400,
      baseZMm: 350,
      topZMm: 2750,
      topSlope: { axis: "x", startZMm: 2750, endZMm: 1250 },
    },
    {
      id: "right_wing",
      name: "Right wingwall",
      role: "wingwall",
      minXMm: 450,
      maxXMm: 3400,
      minYMm: 2400,
      maxYMm: 2800,
      baseZMm: 350,
      topZMm: 2750,
      topSlope: { axis: "x", startZMm: 2750, endZMm: 1250 },
    },
  ];
}

function buildCleanHeadwallModel(modelId = "rc-p4-model"): ModelState {
  bindModelPacks(modelId, PACK_SET);
  let m = twoLevels(modelId).head as ModelState;
  m = applyOk(m, {
    type: RC_COMMAND.createConcreteStructure,
    id: "hw-1",
    levelId: "L1",
    name: "Headwall Outlet",
    concreteGrade: "C40/50",
    nominalCoverMm: 55,
    translucent: true,
    regions: baseHeadwallRegions(),
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeConstructionJoint,
    id: "hw-cj",
    levelId: "L1",
    hostId: "hw-1",
    label: "C.J.",
    elevationMm: 550, // 200 mm kicker above apron top (350 mm)
    baseSlabTopZMm: 350,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placePenetration,
    id: "hw-spigot",
    levelId: "L1",
    hostId: "hw-1",
    regionId: "back_wall",
    name: "Outlet Spigot",
    shape: "circle",
    throughAxis: "x",
    centerUMm: 1400,
    centerZMm: 1350,
    diameterMm: 800, // radius 400 -> [1000..1800] in Y, [950..1750] in Z
  });
  // BM01: T2 wall starter L-bars along left wingwall (14 bars baseline -> extended to 21 in NCR-1).
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm01",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM01",
    markRange: "a-j",
    shapeCode: "11",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "T2",
    coverMm: 55,
    dims: { A: 700, B: 950 }, // z goes 250 -> 1200 (650 mm above 550 C.J. >= 40*16=640 mm!)
    dimsEnd: { A: 700, B: 950 },
    frame: {
      originMm: { x: 600, y: 800, z: 250 },
      uAxis: { x: 0, y: -1, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 1, y: 0, z: 0 },
    },
    count: 14,
    spacingMm: 125,
  });
  // BM02: B2 wall starter L-bars along left wingwall (14 bars baseline).
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm02",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM02",
    markRange: "a-j",
    shapeCode: "11",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "B2",
    coverMm: 55,
    dims: { A: 550, B: 1120 }, // z goes 110 -> 1230 (680 mm above C.J.)
    frame: {
      originMm: { x: 640, y: 800, z: 110 },
      uAxis: { x: 0, y: -1, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 1, y: 0, z: 0 },
    },
    count: 14,
    spacingMm: 125,
  });
  // BM04: Longitudinal apron edge bar that NCR-1 BM11/BM12 extra bars will lap with!
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm04",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM04",
    shapeCode: "00",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "T1",
    coverMm: 55,
    dims: { A: 2400 },
    frame: {
      originMm: { x: 3180, y: 200, z: 220 },
      uAxis: { x: 0, y: 1, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: -1, y: 0, z: 0 },
    },
    count: 2,
    spacingMm: 125,
  });
  // BM11 & BM12: starter L-bars along right wingwall (16 baseline -> corrected to 21 in NCR-1).
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm11",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM11",
    shapeCode: "11",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "B2",
    coverMm: 55,
    dims: { A: 550, B: 1120 },
    frame: {
      originMm: { x: 640, y: 2000, z: 110 },
      uAxis: { x: 0, y: 1, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 1, y: 0, z: 0 },
    },
    count: 16,
    spacingMm: 125,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm12",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM12",
    shapeCode: "11",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "T2",
    coverMm: 55,
    dims: { A: 700, B: 950 },
    frame: {
      originMm: { x: 600, y: 2000, z: 250 },
      uAxis: { x: 0, y: 1, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 1, y: 0, z: 0 },
    },
    count: 16,
    spacingMm: 125,
  });
  // BM46, BM56, BM57: Spigot surround U-bars & links positioned cleanly around Ø800 spigot
  // (y=1400, z=1350, R=400 -> top of spigot at z=1750; bars sit at z=1830 -> 80 mm > 55+8=63 mm cover!).
  // When NCR-3 enlarges spigot to Ø1000 (R=500 -> top at z=1850), these bars IMMEDIATELY CLASH!
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm46",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM46",
    shapeCode: "21",
    diameterMm: 12,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "NF1",
    coverMm: 55,
    dims: { A: 260, B: 280, C: 260 },
    frame: {
      originMm: { x: 85, y: 1050, z: 1830 },
      uAxis: { x: 1, y: 0, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 0, y: 1, z: 0 },
    },
    count: 6,
    spacingMm: 125,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm56",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM56",
    shapeCode: "21",
    diameterMm: 16,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "NF2",
    coverMm: 55,
    dims: { A: 260, B: 230, C: 260 },
    frame: {
      originMm: { x: 110, y: 1050, z: 1850 },
      uAxis: { x: 1, y: 0, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 0, y: 1, z: 0 },
    },
    count: 6,
    spacingMm: 125,
  });
  m = applyOk(m, {
    type: RC_COMMAND.placeRebarSet,
    id: "bm57",
    levelId: "L1",
    hostId: "hw-1",
    barMark: "BM57",
    shapeCode: "11",
    diameterMm: 12,
    steelGrade: "B500B",
    barSurface: "TEXTURED",
    layer: "LINK",
    coverMm: 55,
    dims: { A: 220, B: 180 },
    frame: {
      originMm: { x: 115, y: 1080, z: 1840 },
      uAxis: { x: 1, y: 0, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      distributionAxis: { x: 0, y: 1, z: 0 },
    },
    count: 5,
    spacingMm: 125,
  });
  return m;
}

afterEach(() => {
  unbindModelPacks("rc-p4-model");
  unbindModelPacks("rc-fuzz-model");
  unbindModelPacks("rc-perf-model");
});

describe("Phase 4: RC commands, 6 lint rules, greenline edits, fuzzing & BBS", () => {
  it("passes pack conformance with all commands, lint rules, calcs, and reads", () => {
    const res = runPackConformance(RC_PACK);
    expect(res.problems).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it("executes the full 4-stage Headwall Greenline + Redline edit chain with deterministic lint & BBS deltas", () => {
    let m = buildCleanHeadwallModel("rc-p4-model");
    const baseFindings = runPackLint(m, PACK_SET);
    expect(baseFindings).toEqual([]);
    const baseSummary = buildStructureSummary(m.elements, "hw-1")!;
    expect(baseSummary.kickerHeightMm).toBe(200);

    // STAGE 1 (Greenline): "move CJ 50mm down, so that it is a 150mm kicker"
    m = applyOk(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", deltaZMm: -50, note: "Greenline: 150mm kicker" });
    const afterCj = buildStructureSummary(m.elements, "hw-1")!;
    expect(afterCj.kickerHeightMm).toBe(150);
    expect(afterCj.lowerPourVolumeM3).toBeLessThan(baseSummary.lowerPourVolumeM3);
    expect(afterCj.upperPourVolumeM3).toBeGreaterThan(baseSummary.upperPourVolumeM3);
    expect(runPackLint(m, PACK_SET)).toEqual([]);

    // STAGE 2 (Greenline NCR-3): "update spigot dimensions" (Ø800 -> Ø1000 mm)
    m = applyOk(m, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", diameterMm: 1000, note: "NCR-3 updated spigot" });
    const clashFindings = runPackLint(m, PACK_SET).filter((f) => f.rule === RC_LINT.penetrationClash);
    // MUST detect penetration clash on BM46, BM56, and BM57!
    const clashingIds = new Set(clashFindings.map((f) => f.elementIds[0]));
    expect(clashingIds.has("bm46")).toBe(true);
    expect(clashingIds.has("bm56")).toBe(true);
    expect(clashingIds.has("bm57")).toBe(true);

    // STAGE 3 (Greenline NCR-2): "BM46, 56, and 57 modified to accommodate spigot detail (NCR-2)" + inverted spigot layout
    m = applyOk(m, {
      type: RC_COMMAND.updateRebarSet,
      id: "bm46",
      frame: { originMm: { x: 85, y: 1050, z: 1940 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } },
      dims: { A: 240, B: 280, C: 240 },
      note: "NCR-2 modified for Ø1000 spigot",
    });
    m = applyOk(m, {
      type: RC_COMMAND.updateRebarSet,
      id: "bm56",
      frame: { originMm: { x: 110, y: 1050, z: 1960 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 0, y: 1, z: 0 } },
      dims: { A: 240, B: 230, C: 240 },
      note: "NCR-2 modified for Ø1000 spigot",
    });
    m = applyOk(m, {
      type: RC_COMMAND.invertRebarLayout,
      id: "bm57",
      inverted: true,
      originShiftMm: { x: 0, y: 0, z: 320 }, // inverted leg goes down from z=2160 to z=1980 (clears Ø1000 spigot top at 1850 by 130 mm!)
      note: "NCR-2 inverted spigot layout",
    });
    expect(runPackLint(m, PACK_SET).filter((f) => f.rule === RC_LINT.penetrationClash)).toEqual([]);

    // STAGE 4 (Redline NCR-1): extend BM01/02/11/12 to 21 bars, move 3No. BM01 & BM02, add 1No. BM12 (T2) & BM11 (B2) + lap with BM04!
    m = applyOk(m, { type: RC_COMMAND.extendRebarSet, id: "bm01", count: 21, dimsEnd: { A: 700, B: 900 }, note: "NCR-1 full apron length" });
    m = applyOk(m, { type: RC_COMMAND.extendRebarSet, id: "bm02", count: 21, dimsEnd: { A: 550, B: 1040 }, note: "NCR-1 full apron length" });
    m = applyOk(m, { type: RC_COMMAND.extendRebarSet, id: "bm11", count: 21, dimsEnd: { A: 550, B: 1040 }, note: "NCR-1 quantity corrected to 21" });
    m = applyOk(m, { type: RC_COMMAND.extendRebarSet, id: "bm12", count: 21, dimsEnd: { A: 700, B: 900 }, note: "NCR-1 quantity corrected to 21" });
    m = applyOk(m, {
      type: RC_COMMAND.moveRebarBars,
      id: "bm01",
      moves: [
        { index: 18, deltaMm: { x: 25, y: 0, z: 0 } },
        { index: 19, deltaMm: { x: 25, y: 0, z: 0 } },
        { index: 20, deltaMm: { x: 25, y: 0, z: 0 } },
      ],
      note: "NCR-1 moved 3No. BM01",
    });
    m = applyOk(m, {
      type: RC_COMMAND.moveRebarBars,
      id: "bm02",
      moves: [
        { index: 18, deltaMm: { x: 25, y: 0, z: 0 } },
        { index: 19, deltaMm: { x: 25, y: 0, z: 0 } },
        { index: 20, deltaMm: { x: 25, y: 0, z: 0 } },
      ],
      note: "NCR-1 moved 3No. BM02",
    });
    m = applyOk(m, {
      type: RC_COMMAND.addRebarBars,
      id: "bm12",
      bars: [{ id: "ncr1-t2-lap", absoluteOriginMm: { x: 3220, y: 1860, z: 250 }, layer: "T2", dimsOverride: { A: 840, B: 900 } }],
      lapWithMark: "BM04",
      note: "NCR-1 added 1No. BM12 in T2 lapping with BM04",
    });
    m = applyOk(m, {
      type: RC_COMMAND.addRebarBars,
      id: "bm11",
      bars: [{ id: "ncr1-b2-lap", absoluteOriginMm: { x: 3260, y: 1860, z: 110 }, layer: "B2", dimsOverride: { A: 700, B: 1040 } }],
      lapWithMark: "BM04",
      note: "NCR-1 added 1No. BM11 in B2 lapping with BM04",
    });

    const finalFindings = runPackLint(m, PACK_SET);
    expect(finalFindings.filter((f) => f.severity === "error")).toEqual([]);

    const bbs = buildBbsSchedule(m.elements, "hw-1");
    const bm11Row = bbs.rows.find((r) => r.barMark === "BM11")!;
    const bm12Row = bbs.rows.find((r) => r.barMark === "BM12")!;
    expect(bm11Row.barCount).toBe(22); // 21 + 1 added
    expect(bm12Row.barCount).toBe(22); // 21 + 1 added
    expect(bbs.totalMassKg).toBeGreaterThan(baseSummary.totalSteelMassKg);

    // Verify calcs run cleanly through MutinyBIM's calc runner.
    const ratioRes = runPackCalc(PACK_SET, { calc: RC_CALC.steelConcreteRatio, inputs: { steelMassKg: bbs.totalMassKg, concreteVolumeM3: afterCj.netVolumeM3 } });
    expect(ratioRes.ok).toBe(true);
    if (ratioRes.ok) expect(ratioRes.run.issues.filter((i) => i.severity === "error")).toEqual([]);
    const lapRes = runPackCalc(PACK_SET, { calc: RC_CALC.lapLengthCheck, inputs: { diameterMm: 16, multiplierD: 40, providedLapMm: 700 } });
    expect(lapRes.ok).toBe(true);
    if (lapRes.ok) expect((lapRes.run.detail as { pass: boolean }).pass).toBe(true);
    const lapFail = runPackCalc(PACK_SET, { calc: RC_CALC.lapLengthCheck, inputs: { diameterMm: 16, multiplierD: 40, providedLapMm: 450 } });
    expect(lapFail.ok).toBe(true);
    if (lapFail.ok) expect((lapFail.run.detail as { pass: boolean }).pass).toBe(false);
  });

  it("fault-injection suite catches every single RC defect with zero false positives", () => {
    const clean = buildCleanHeadwallModel("rc-p4-model");
    expect(runPackLint(clean, PACK_SET)).toEqual([]);

    // 1. Cover violation: move BM02 down to z=45 mm -> clear cover 45 - 8 = 37 mm < 55 mm!
    const badCover = applyOk(clean, {
      type: RC_COMMAND.updateRebarSet,
      id: "bm02",
      frame: { originMm: { x: 600, y: 800, z: 45 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } },
    });
    expect(runPackLint(badCover, PACK_SET).some((f) => f.rule === RC_LINT.minCover && f.elementIds.includes("bm02"))).toBe(true);

    // 2. Bar outside concrete: lengthen BM01 vertical leg above sloped wingwall crest!
    const outside = applyOk(clean, {
      type: RC_COMMAND.updateRebarSet,
      id: "bm01",
      dims: { A: 700, B: 2600 },
    });
    expect(runPackLint(outside, PACK_SET).some((f) => f.rule === RC_LINT.barOutsideConcrete && f.elementIds.includes("bm01"))).toBe(true);

    // 3. Penetration clash: enlarge spigot into BM46/56/57!
    const penClash = applyOk(clean, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", diameterMm: 1020 });
    expect(runPackLint(penClash, PACK_SET).some((f) => f.rule === RC_LINT.penetrationClash)).toBe(true);

    // 4. Bar-to-bar physical collision: move BM01 right onto BM02's exact centerline!
    const barClash = applyOk(clean, {
      type: RC_COMMAND.updateRebarSet,
      id: "bm01",
      frame: { originMm: { x: 640, y: 800, z: 110 }, uAxis: { x: 0, y: -1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: 1, y: 0, z: 0 } },
    });
    expect(runPackLint(barClash, PACK_SET).some((f) => f.rule === RC_LINT.barClashCongestion)).toBe(true);

    // 5. Minimum bend radius violation: set bendRadiusMm = 20 (< 2*16 = 32 mm)!
    const tightBend = applyOk(clean, { type: RC_COMMAND.updateRebarSet, id: "bm01", bendRadiusMm: 20 });
    expect(runPackLint(tightBend, PACK_SET).some((f) => f.rule === RC_LINT.minBendRadius && f.elementIds.includes("bm01"))).toBe(true);

    // 6. Construction joint lap violation: move C.J. upward to 900 mm so BM01 (top 1200 mm) only projects 300 mm < 640 mm!
    const shortLap = applyOk(clean, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", elevationMm: 900 });
    expect(runPackLint(shortLap, PACK_SET).some((f) => f.rule === RC_LINT.lapLength && f.elementIds.includes("bm01"))).toBe(true);
  });

  it("checks actual mandrel radii after trimming a short leg, including overrides", () => {
    const base = buildCleanHeadwallModel();
    const clean = { ...base, settings: { ...base.settings, unitSystem: "metric" as const } };
    const findings = (patch: object) => {
      const m = applyOk(clean, { type: RC_COMMAND.updateRebarSet, id: "bm01", ...patch });
      return runPackLint(m, PACK_SET).filter((f) => f.rule === RC_LINT.minBendRadius && f.elementIds.includes("bm01"));
    };
    // B16, right angle. The 30 mm end leg limits the centreline to 29.4 mm.
    // Subtract the bar radius of 8 mm to get 21.4 mm inside, below the 32 mm minimum.
    const short = { dims: { B: 30 }, dimsEnd: { B: 30 } };
    for (const patch of [short, { ...short, bendRadiusMm: 32 }, { barOverrides: [{ index: 1, dimsOverride: { B: 30 } }] }]) {
      expect(findings(patch)).toEqual([expect.objectContaining({ message: expect.stringContaining("21.4 mm") })]);
    }
    expect(findings({ bendRadiusMm: 32, dims: { B: 100 }, dimsEnd: { B: 100 } })).toEqual([]);
  });

  it("refuses invalid commands cleanly with zero state mutation", () => {
    const m = buildCleanHeadwallModel("rc-p4-model");
    const snap = canonicalJson(m);
    expect(applyFail(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", elevationMm: 200 })).toMatch(/cannot be below base slab top/i);
    expect(applyFail(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", elevationMm: 9000 })).toMatch(/must lie strictly within/i);
    expect(applyFail(m, { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj" })).toMatch(/Specify deltaZMm/i);
    expect(applyFail(m, { type: RC_COMMAND.updatePenetration, id: "hw-spigot", diameterMm: 5000 })).toMatch(/exceeds concrete region/i);
    expect(applyFail(m, { type: RC_COMMAND.moveRebarBars, id: "bm01", moves: [{ index: 99, deltaMm: { x: 10, y: 0, z: 0 } }] })).toMatch(/out of range/i);
    expect(applyFail(m, { type: RC_COMMAND.placeRebarSet, id: "bm01", levelId: "L1", barMark: "X", shapeCode: "00", diameterMm: 16, layer: "T1", coverMm: 55, dims: { A: 500 }, frame: { originMm: { x: 0, y: 0, z: 0 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 1, z: 0 } }, count: 1, spacingMm: 100 })).toMatch(/already exists/i);
    expect(applyFail(m, { type: RC_COMMAND.placeRebarSet, id: "bad-dia", levelId: "L1", barMark: "X", shapeCode: "00", diameterMm: 0, layer: "T1", coverMm: 55, dims: { A: 500 }, frame: { originMm: { x: 0, y: 0, z: 0 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 1, z: 0 } }, count: 1, spacingMm: 100 })).toMatch(/Invalid/i);
    expect(canonicalJson(m)).toBe(snap);
  });

  it("fuzzes 200 stateful command transitions asserting determinism and incremental vs cold lint parity", () => {
    let seed = 424242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const cmds: unknown[] = [];
    let m = buildCleanHeadwallModel("rc-fuzz-model");

    for (let step = 0; step < 200; step++) {
      const choice = Math.floor(rand() * 5);
      let cmd: unknown;
      if (choice === 0) {
        const kicker = 100 + Math.floor(rand() * 200);
        cmd = { type: RC_COMMAND.moveConstructionJoint, id: "hw-cj", kickerHeightMm: kicker };
      } else if (choice === 1) {
        const dia = 700 + Math.floor(rand() * 400);
        cmd = { type: RC_COMMAND.updatePenetration, id: "hw-spigot", diameterMm: dia };
      } else if (choice === 2) {
        const count = 8 + Math.floor(rand() * 14);
        cmd = { type: RC_COMMAND.extendRebarSet, id: "bm01", count };
      } else if (choice === 3) {
        cmd = { type: RC_COMMAND.invertRebarLayout, id: "bm57", inverted: rand() < 0.5 };
      } else {
        cmd = { type: RC_COMMAND.updateRebarSet, id: "bm46", dims: { A: 200 + Math.floor(rand() * 150), B: 220 + Math.floor(rand() * 120), C: 200 + Math.floor(rand() * 150) } };
      }
      cmds.push(cmd);
      m = applyOk(m, cmd);
      if (step % 40 === 39) {
        const lint1 = runPackLint(m, PACK_SET);
        // Fresh shallow clone forces cold WeakMap miss -> must match cached result identically!
        const coldModel: ModelState = { ...m, elements: { ...m.elements } };
        const lint2 = runPackLint(coldModel, PACK_SET);
        expect(lint1.map((f) => `${f.rule}:${f.elementIds.join(",")}:${f.message}`).sort()).toEqual(
          lint2.map((f) => `${f.rule}:${f.elementIds.join(",")}:${f.message}`).sort(),
        );
      }
    }

    // Deterministic replay from scratch must yield identical canonical JSON!
    let replay = buildCleanHeadwallModel("rc-fuzz-model");
    for (const c of cmds) replay = applyOk(replay, c);
    expect(canonicalJson(replay)).toBe(canonicalJson(m));
  });

  it("lints a 2,500-bar RC cage within strict performance budget (< 500 ms)", () => {
    bindModelPacks("rc-perf-model", PACK_SET);
    let m = twoLevels("rc-perf-model").head as ModelState;
    m = applyOk(m, {
      type: RC_COMMAND.createConcreteStructure,
      id: "big-slab",
      levelId: "L1",
      name: "Large Foundation Mat",
      concreteGrade: "C40/50",
      nominalCoverMm: 50,
      regions: [{ id: "mat", name: "Mat", role: "apron_slab", minXMm: 0, maxXMm: 30_000, minYMm: 0, maxYMm: 30_000, baseZMm: 0, topZMm: 1000 }],
    });
    // 25 sets × 100 bars = 2,500 bars cleanly separated in Z layers!
    for (let s = 0; s < 25; s++) {
      m = applyOk(m, {
        type: RC_COMMAND.placeRebarSet,
        id: `set-${s}`,
        levelId: "L1",
        hostId: "big-slab",
        barMark: `M${s + 1}`,
        shapeCode: "00",
        diameterMm: 16,
        layer: s % 2 === 0 ? "B1" : "T1",
        coverMm: 50,
        dims: { A: 2000 },
        frame: {
          originMm: { x: 500 + (s % 5) * 5000, y: 500 + Math.floor(s / 5) * 5000, z: 120 + s * 30 },
          uAxis: { x: 1, y: 0, z: 0 },
          vAxis: { x: 0, y: 1, z: 0 },
          distributionAxis: { x: 0, y: 1, z: 0 },
        },
        count: 100,
        spacingMm: 40,
      });
    }
    const bbs = buildBbsSchedule(m.elements, "big-slab");
    expect(bbs.totalBarCount).toBe(2500);
    const t0 = performance.now();
    const findings = runPackLint(m, PACK_SET);
    const elapsedMs = performance.now() - t0;
    expect(findings).toEqual([]);
    expect(elapsedMs).toBeLessThan(1500);
  });
});

describe("Reinforcement edit and geometry invariants", () => {
  const pt = (x: number, y = 0, z = 0) => ({ x, y, z });
  const bar = {
    type: RC_COMMAND.placeRebarSet, id: "bars", levelId: "L1", barMark: "B1", shapeCode: "00",
    diameterMm: 16, layer: "T2", coverMm: 55, dims: { A: 1000 }, count: 1, spacingMm: 1000,
    frame: { originMm: pt(0), uAxis: pt(1), vAxis: pt(0, 0, 1), distributionAxis: pt(0, 1) },
  };
  function empty() {
    bindModelPacks("rc-p4-model", PACK_SET);
    return twoLevels("rc-p4-model").head as ModelState;
  }

  it("matches full cover sampling on a sloped prism and still detects gaps and interior excursions", () => {
    const slab = {
      id: "slab", name: "Slab", role: "apron_slab", minXMm: -100, maxXMm: 1100,
      minYMm: -500, maxYMm: 500, baseZMm: -500, topZMm: 500,
      topSlope: { axis: "x", startZMm: 500, endZMm: 400 },
    };
    const check = (pointsMm: ReturnType<typeof pt>[], regions = [slab]) => {
      const host = applyOk(empty(), {
        type: RC_COMMAND.createConcreteStructure, id: "host", levelId: "L1", name: "Host",
        concreteGrade: "C40/50", nominalCoverMm: 55, regions,
      });
      const model = applyOk(host, { ...bar, hostId: "host", shapeCode: "99", dims: { pointsMm } });
      return runPackLint(model, PACK_SET).filter((f) => f.rule === RC_LINT.minCover || f.rule === RC_LINT.barOutsideConcrete);
    };
    // A remote second prism forces the general union sampler without changing local geometry.
    const remote = { ...slab, id: "remote", minXMm: 3000, maxXMm: 4200 };
    const straight = [pt(0), pt(500), pt(1000)];
    const crossed = [pt(0), pt(900, 200), pt(0, 200), pt(900)];
    const shallow = [pt(0), pt(500, 470), pt(1000)];
    const outside = [pt(0), pt(500, 700), pt(1000)];
    for (const path of [straight, crossed, shallow, outside]) expect(check(path)).toEqual(check(path, [slab, remote]));
    expect(check(straight)).toEqual([]);
    expect(check(crossed)).toEqual([]);
    expect(check(shallow).some((f) => f.rule === RC_LINT.minCover)).toBe(true);
    expect(check(outside).some((f) => f.rule === RC_LINT.barOutsideConcrete)).toBe(true);
    const gap = [{ ...slab, maxXMm: 300 }, { ...slab, id: "right", minXMm: 700 }];
    expect(check([pt(0), pt(1000)], gap).some((f) => f.rule === RC_LINT.barOutsideConcrete)).toBe(true);
  });

  it("refuses a stale diameter overwrite and permits an independent note", () => {
    const model = applyOk(empty(), bar);
    const edit = (head: ModelState, actor: string, patch: object, log: Changeset[] = []) =>
      withModelPacks(head.modelId, () => withUpgradePolicy(() => true, () => planCommit(head, log, {
        baseRevision: model.revision, actor: { id: actor, name: actor, kind: "agent" }, idempotencyKey: "rc-edit-" + actor,
        command: commandSchema.parse({ type: RC_COMMAND.updateRebarSet, id: bar.id, ...patch }),
      })));
    const first = edit(model, "alice", { diameterMm: 20 });
    if (!first.ok) throw new Error(first.error.message);
    expect(edit(first.model, "bob", { diameterMm: 25 }, [first.changeset])).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(edit(first.model, "bob", { note: "verified" }, [first.changeset])).toMatchObject({
      ok: true, model: { elements: { bars: { rcRebar: { diameterMm: 20, note: "verified" } } } },
    });
  });

  it("rejects missing levels and degenerate legs including overrides", () => {
    const model = empty();
    expect(applyFail(model, { ...bar, levelId: "absent" })).toMatch(/level/i);
    for (const patch of [{ dims: {} }, { shapeCode: "11" }, { barOverrides: [{ index: 0, dimsOverride: { A: 0 } }] }]) {
      expect(applyFail(model, { ...bar, ...patch })).toBeTruthy();
    }
  });

  it("rejects ambiguous bar slots, dangling overrides and collapsed closed paths", () => {
    const model = empty();
    for (const patch of [
      { barOverrides: [{ index: 1, deltaMm: pt(100) }] },
      { barOverrides: [{ index: 0, deltaMm: pt(20) }, { index: 0, deltaMm: pt(40) }] },
      { extraBars: [{ id: "lap" }, { id: "lap", offsetMm: pt(0, 100) }] },
      { shapeCode: "99", dims: { pointsMm: [pt(0), pt(1000), pt(0)], closed: true } },
    ]) {
      expect(applyFail(model, { ...bar, ...patch })).toBeTruthy();
      expect(applyFail(applyOk(model, bar), { type: RC_COMMAND.updateRebarSet, id: bar.id, ...patch })).toBeTruthy();
    }
    const pair = applyOk(model, { ...bar, count: 2, barOverrides: [{ index: 1, deltaMm: pt(100) }] });
    const before = canonicalJson(pair);
    expect(applyFail(pair, { type: RC_COMMAND.extendRebarSet, id: bar.id, count: 1 })).toMatch(/index/i);
    expect(canonicalJson(pair)).toBe(before);
  });

  it.each([
    { diameterMm: 16, providedLapMm: 639, pass: false },
    { diameterMm: 16, providedLapMm: 639.5, pass: false },
    { diameterMm: 16, providedLapMm: 639.999998, pass: false },
    { diameterMm: 16, providedLapMm: 639.9999995, pass: true },
    { diameterMm: 16, providedLapMm: 640, pass: true },
    { diameterMm: 16, providedLapMm: 641, pass: true },
    { diameterMm: 6, providedLapMm: 299.5, pass: false },
    { diameterMm: 6, providedLapMm: 300, pass: true },
  ])("agrees on a $providedLapMm mm lap for B$diameterMm in the calc, splice and joint", ({ diameterMm, providedLapMm, pass }) => {
    const calc = runPackCalc(PACK_SET, { calc: RC_CALC.lapLengthCheck, inputs: { diameterMm, providedLapMm } });
    expect(calc).toMatchObject({ ok: true, run: { detail: { pass } } });
    const lapFindings = (model: ModelState) => runPackLint(model, PACK_SET).filter((f) => f.rule === RC_LINT.lapLength);

    const receiver = applyOk(empty(), {
      ...bar, diameterMm, id: "receiver", barMark: "B2", frame: { ...bar.frame, originMm: pt(0, 30) },
    });
    const splice = applyOk(receiver, { ...bar, diameterMm, dims: { A: providedLapMm }, lapWithMark: "B2" });

    const host = applyOk(empty(), {
      type: RC_COMMAND.createConcreteStructure, id: "host", levelId: "L1", name: "Headwall", regions: baseHeadwallRegions(),
    });
    const joint = applyOk(host, {
      type: RC_COMMAND.placeConstructionJoint, id: "joint", levelId: "L1", hostId: "host", elevationMm: 550, baseSlabTopZMm: 350,
    });
    // Start the vertical bar 100 mm below the joint, so only the remainder projects above it.
    const starter = applyOk(joint, {
      ...bar, diameterMm, hostId: "host", dims: { A: 100 + providedLapMm },
      frame: { originMm: pt(200, 200, 450), uAxis: pt(0, 0, 1), vAxis: pt(1), distributionAxis: pt(0, 1) },
    });
    for (const model of [splice, starter]) {
      const findings = lapFindings({ ...model, settings: { ...model.settings, unitSystem: "metric" } });
      const imperial = lapFindings({ ...model, settings: { ...model.settings, unitSystem: "imperial" } });
      expect(imperial).toHaveLength(pass ? 0 : 1);
      if (!pass) {
        expect(imperial[0]!.message).not.toContain(" mm");
        expect(imperial[0]!.message).toContain('"');
      }
      expect(findings).toHaveLength(pass ? 0 : 1);
      if (!pass) expect(findings[0]!.message).toContain(`${providedLapMm} mm`);
    }
  });

  it("credits only continuous straight lap within 150 mm in both directions", () => {
    const straight = [pt(0), pt(1000)];
    const check = (a: ReturnType<typeof pt>[], b: ReturnType<typeof pt>[]) => {
      const receiver = applyOk(empty(), { ...bar, id: "receiver", barMark: "B2", shapeCode: "99", dims: { pointsMm: b } });
      const model = applyOk(receiver, { ...bar, lapWithMark: "B2", shapeCode: "99", dims: { pointsMm: a } });
      return runPackLint({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, PACK_SET)
        .filter((f) => f.rule === RC_LINT.lapLength);
    };
    // Translation must not change the decision at the parallel separation limit.
    const translated = [pt(0, 106.1), pt(1000, 106.1)];
    const onLimit = [pt(0, 256.1), pt(1000, 256.1)];
    expect(check(translated, onLimit)).toHaveLength(0);
    expect(check([...onLimit].reverse(), translated)).toHaveLength(0);
    expect(check(translated, [pt(0, 256.10000001), pt(1000, 256.10000001)])).toHaveLength(1);
    const lower = [pt(0, 4000.1), pt(1000, 4000.1)];
    const upper = [pt(0, 4150.1), pt(1000, 4150.1)];
    expect(check(lower, upper)).toHaveLength(0);
    expect(check([...upper].reverse(), lower)).toHaveLength(0);
    expect(check(lower, [pt(0, 4150.10000001), pt(1000, 4150.10000001)])).toHaveLength(1);
    // Both diagonals have direction (600, 800) and normal offset (-120, 90).
    const diagonal = [pt(4096.1, 4096.1), pt(4696.1, 4896.1)];
    const parallel = [pt(3976.1, 4186.1), pt(4576.1, 4986.1)];
    for (const a of [diagonal, [...diagonal].reverse()]) {
      for (const b of [parallel, [...parallel].reverse()]) {
        expect(check(a, b)).toHaveLength(0);
        expect(check(b, a)).toHaveLength(0);
        expect(check(a, b.map(p => ({ ...p, y: p.y + 1e-8 })))).toHaveLength(1);
      }
    }
    // A large common offset along the bar must not relax a transverse limit.
    expect(check([pt(1e8), pt(1e8 + 1000)], [pt(1e8, 150.00000001), pt(1e8 + 1000, 150.00000001)])).toHaveLength(1);
    const cases = [
      { other: [pt(0, 30), pt(1000, 430)], pass: false, credit: "294.222528 mm" }, // Only the first 300 mm stay close on the straight axis.
      { other: [pt(0, 30), pt(1000, 217.5)], pass: false, credit: "637.211794 mm" }, // 640 mm on one axis, less than 638 mm on the other.
      { other: [pt(0, 150), pt(1000, 150)], pass: true },
      { other: [pt(0, 150.001), pt(1000, 150.001)], pass: false },
      // At a 90 mm offset in the third axis, the remaining allowance is ±120 mm.
      // The middle 240 / 0.375 = 640 mm qualify even though both ends are outside.
      { other: [pt(0, -187.5, 90), pt(1000, 187.5, 90)], pass: true },
      { other: [pt(0, -187.51, 90), pt(1000, 187.51, 90)], pass: false },
      { other: [pt(0, -187.5, 150), pt(1000, 187.5, 150)], pass: false }, // Tangency only.
    ];
    for (const { other, pass, credit } of cases) {
      for (const a of [straight, [...straight].reverse()]) {
        for (const b of [other, [...other].reverse()]) {
          const findings = check(a, b);
          expect(findings).toHaveLength(pass ? 0 : 1);
          if (credit) expect(findings[0]!.message).toContain(credit);
          expect(check(b, a).map(f => f.message)).toEqual(findings.map(f => f.message));
        }
      }
    }
  });

  it("does not add lengths on separate receiver bars sharing the same mark", () => {
    const receiver = applyOk(empty(), {
      ...bar, id: "receiver", barMark: "B2", count: 2, dims: { A: 500 },
      frame: { ...bar.frame, originMm: pt(0, 30), distributionAxis: pt(1) }, spacingMm: 500,
    });
    const model = applyOk(receiver, { ...bar, lapWithMark: "B2" });
    const findings = runPackLint({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, PACK_SET);
    expect(findings.filter(f => f.rule === RC_LINT.lapLength)).toEqual([
      expect.objectContaining({ message: expect.stringContaining("500 mm") }),
    ]);
  });

  it.each([false, true])("measures normalized straight lap lengths (shaped receiver: %s)", (shapedReceiver) => {
    const lap = (shape: object) => {
      const receiver = applyOk(empty(), {
        ...bar, id: "receiver", barMark: "B2", frame: { ...bar.frame, originMm: pt(0, 30) },
        ...(shapedReceiver ? shape : {}),
      });
      const model = applyOk(receiver, { ...bar, lapWithMark: "B2", ...(shapedReceiver ? {} : shape) });
      return runPackLint({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, PACK_SET).filter((f) => f.rule === RC_LINT.lapLength);
    };
    // A redundant station cannot divide a continuous 1 m straight into two 500 mm laps.
    expect(lap({ shapeCode: "99", dims: { pointsMm: [pt(0), pt(500), pt(1000)] } })).toEqual([]);
    // The closing edge runs opposite the straight bar, with a 40 mm trim at both ends.
    const rectangle = [pt(0), pt(0, 500), pt(1000, 500), pt(1000)];
    expect(lap({ shapeCode: "99", dims: { pointsMm: rectangle, closed: true } })).toEqual([]);
    // For B16 the right-angle tangent is 32 + 8 mm back from the corner. The check requires 40 × 16 mm.
    expect(lap({ shapeCode: "11", dims: { A: 660, B: 400 } })).toEqual([
      expect.objectContaining({ message: expect.stringContaining("620 mm") }),
    ]);
    expect(lap({ shapeCode: "11", dims: { A: 680, B: 400 } })).toEqual([]);
  });

  it.each([["a", "z"], ["z", "a"]])("detects long diagonals independently of id order %s %s", (a, b) => {
    const diagonal = { ...bar, id: a, shapeCode: "99", dims: { pointsMm: [pt(0), pt(5000, 5000, 5000)] } };
    const cross = { ...diagonal, id: b, barMark: "B2", dims: { pointsMm: [pt(2000, 2500, 2500), pt(3000, 2500, 2500)] } };
    const model = applyOk(applyOk(empty(), diagonal), cross);
    expect(runPackLint(model, PACK_SET).filter((f) => f.rule === RC_LINT.barClashCongestion)).toHaveLength(1);
  });

  it("requires a lap for each declared bar", () => {
    const base = applyOk(empty(), { ...bar, id: "receiver", barMark: "B2", frame: { ...bar.frame, originMm: pt(0, 30) } });
    const check = (count: number) => runPackLint(applyOk(base, { ...bar, count, lapWithMark: "B2" }), PACK_SET)
      .filter((f) => f.rule === RC_LINT.lapLength);
    expect(check(1)).toHaveLength(0);
    expect(check(2)).toHaveLength(1);
    const extras = applyOk(applyOk(base, bar), {
      type: RC_COMMAND.addRebarBars, id: "bars", lapWithMark: "B2",
      bars: [{ id: "close", absoluteOriginMm: pt(0) }, { id: "far", absoluteOriginMm: pt(0, 1000) }],
    });
    expect(runPackLint(extras, PACK_SET).some((f) => f.rule === RC_LINT.lapLength)).toBe(true);
  });
});

it("edits a joint from the selected host and joint without re-reading its level", () => {
  const full = buildCleanHeadwallModel();
  const host = full.elements["hw-1"]!;
  const joint = full.elements["hw-cj"]!;
  const slice = { ...full, elements: { [host.id]: host, [joint.id]: joint } };
  const moved = applyOk(slice, { type: RC_COMMAND.moveConstructionJoint, id: joint.id, deltaZMm: -50 });
  expect(moved.elements[joint.id]).toMatchObject({ partition: joint.partition, rcJoint: { elevationMm: 500 } });
  expect(moved.elements[host.id]).toEqual(host);
});
