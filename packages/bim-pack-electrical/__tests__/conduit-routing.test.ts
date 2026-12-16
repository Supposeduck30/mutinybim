/**
 * @jest-environment node
 *
 * Conduit routing: the kernel routes `domain: "conduit"` runs, and the
 * Electrical add-on makes their bends at the NEC Chapter 9 Table 2 radius
 * for the trade size, refuses sizes a type isn't listed in, refuses a
 * branch (conduit ends at a box) and a run bending more than 360° between
 * pull points.
 *
 * Worked example (needs licensed review): a 3/4" EMT run 20 ft east, then
 * 10 ft north. The 90° bend's radius is 5 in. (Table 2, other bends), so it
 * reaches tan(45°) x 5 in. = 5 in. into each leg.
 */
import { DEFAULT_SETTINGS, drawnWidth, executeCommand, fittingBody, len3, segmentRings, sizeWidth, tradeSizeEnvelope, legalRunAngles, planCommit, withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { exportGlb } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { conduitBendRadiusMm, conduitOutsideDiameterMm, conduitSizeIssue } from "@permitzip/bim-pack-electrical";

const FT = 304.8;
const IN = 25.4;
const ALL = PackSet.create(FIRST_PARTY_ADDONS);
const EMT34: RunSize = { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" };
const PVC4: RunSize = { shape: "conduit", tradeSizeMm: 4 * IN, conduitType: "pvc" };
const POWER = { id: "sys-pw", kind: "power" as const, name: "Power" };

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withPackSet(ALL, () =>
    withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `cdt-${++seq}`, baseRevision: model.revision, actor: { id: "eng", name: "Eng", kind: "human" }, command }, () => "2026-12-07T00:00:00.000Z")),
  );
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

function refusal(model: ModelState, command: Command): string {
  const r = withPackSet(ALL, () => executeCommand(model, command));
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
}

function site(): ModelState {
  const m: ModelState = { modelId: "cdt", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}

const run = (over: Partial<Extract<Command, { type: "route_run" }>> = {}): Command => ({
  type: "route_run", idPrefix: "c1", levelId: "lvl-1", domain: "conduit", size: EMT34, system: POWER, elevationMm: 9 * FT,
  points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 10 * FT }], ...over,
});

describe("conduit routing", () => {
  it("routes EMT with a bend at the Table 2 radius for its trade size", () => {
    const m = commit(site(), run());
    const segs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    const bends = Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
    expect(segs).toHaveLength(2);
    expect(segs.every((s) => s.domain === "conduit" && s.size.shape === "conduit")).toBe(true);
    expect(bends).toHaveLength(1);
    expect(bends[0]).toMatchObject({ fittingType: "elbow", family: "conduit.bend", angleDeg: 90 });
    // 5 in. radius over a 3/4 in. trade size.
    expect(bends[0]?.params?.["r_over_w"]).toBeCloseTo(5 / 0.75, 3);
    expect(conduitBendRadiusMm(0.75 * IN, "other")).toBeCloseTo(5 * IN, 6);
    expect(conduitBendRadiusMm(1 * IN, "one_shot")).toBeCloseTo(5.75 * IN, 6);
  });

  it("bends any angle up to 90° and heads any way in plan", () => {
    const legal = withPackSet(ALL, () => legalRunAngles({ domain: "conduit" }));
    expect(legal).toMatchObject({ allowsAnyAngle: true, maxTurnDeg: 90 });
    const m = commit(site(), run({ points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 30 * FT, y: 10 * FT * Math.tan(Math.PI / 6) }] }));
    const bend = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting");
    expect(bend?.angleDeg).toBeCloseTo(30, 1);
    expect(refusal(site(), run({ points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] }))).toMatch(/turns at most 90°/);
  });

  it("refuses a trade size the type isn't listed in", () => {
    expect(conduitSizeIssue({ shape: "conduit", tradeSizeMm: 6 * IN, conduitType: "emt" })).toMatch(/EMT is listed from 1\/2" to 4" \(NEC 358\.20\), not 6"/);
    expect(refusal(site(), run({ size: { shape: "conduit", tradeSizeMm: 6 * IN, conduitType: "emt" }, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] }))).toMatch(/EMT is listed from/);
    expect(refusal(site(), run({ size: { shape: "conduit", tradeSizeMm: 0.6 * IN, conduitType: "rmc" }, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] }))).toMatch(/isn't a conduit trade size/);
  });

  it("refuses a run bending more than 360° between pull points", () => {
    const pts = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 5], [10, 5]].map(([x, y]) => ({ x: (x ?? 0) * FT, y: (y ?? 0) * FT }));
    expect(refusal(site(), run({ points: pts.concat([{ x: 10 * FT, y: 15 * FT }]) }))).toMatch(/turns 450° in all, more than 360°.*pull box/);
    expect(() => commit(site(), run({ points: pts }))).not.toThrow();
  });

  it("refuses a branch: conduit ends at a box", () => {
    const m = commit(site(), run());
    expect(refusal(m, { type: "route_run", idPrefix: "c2", levelId: "lvl-1", domain: "conduit", size: EMT34, system: POWER, from: { kind: "run_branch", segmentId: "c1-s1" }, points: [{ x: 5 * FT, y: 0 }, { x: 5 * FT, y: -10 * FT }] })).toMatch(/Conduit doesn't branch.*End the run at a box/);
  });

  it("routes below grade, rising into the building at a 90° bend", () => {
    const m = commit(site(), run({ idPrefix: "db", size: PVC4, elevationMm: -3 * FT, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0, elevationMm: 1 * FT }] }));
    const segs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(segs.map((s) => [s.start.z, s.end.z])).toEqual([[-3 * FT, -3 * FT], [-3 * FT, 1 * FT]].map(([a, b]) => [expect.closeTo(a ?? 0, 3), expect.closeTo(b ?? 0, 3)]));
    expect(conduitOutsideDiameterMm(PVC4)).toBeCloseTo(4.5 * IN, 3);
  });

  it.each([
    { size: EMT34, od: 23.419, radius: 5 * IN },
    { size: PVC4, od: 114.3, radius: 24 * IN },
  ])("draws the $od mm outside diameter through the bend without changing its radius or port size", ({ size, od, radius }) => {
    const model = commit(site(), run({ size, capEnd: true }));
    const seg = model.elements["c1-s1"];
    const bend = model.elements["c1-f1"];
    const cap = Object.values(model.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "cap");
    if (seg?.kind !== "run_segment" || bend?.kind !== "run_fitting" || !cap) throw new Error("Missing run, bend or cap");
    withPackSet(ALL, () => {
      expect(drawnWidth(size)).toBeCloseTo(od, 4);
      const body = fittingBody(model.elements, bend);
      expect(body.radiusMm).toBeCloseTo(radius, 1);
      expect(body.faces.a?.size).toEqual(size);
      expect(sizeWidth(size)).toBeCloseTo(size.tradeSizeMm);
      const rings = body.tubes[0]?.rings ?? [];
      expect(rings.length).toBeGreaterThan(2);
      for (const r of [segmentRings(model.elements, seg).end, ...rings]) {
        expect(2 * len3(r.a)).toBeCloseTo(od, 4);
        expect(2 * len3(r.b)).toBeCloseTo(od, 4);
      }
      const sleeve = fittingBody(model.elements, cap).tubes[0]?.rings[0];
      if (!sleeve) throw new Error("Missing cap sleeve");
      expect(2 * len3(sleeve.a)).toBeCloseTo(1.02 * od, 4);

      // The exported straight stops at the tangent, leaving the bend to fill the corner.
      const straight = exportGlb(model).scene.nodes.find((node) => node.id === seg.id);
      if (!straight) throw new Error("Missing straight in GLB");
      const y = straight.positions.filter((_, i) => i % 3 === 1);
      expect(Math.max(...y) - Math.min(...y)).toBeCloseTo(od, 3);
      expect(Math.max(...straight.positions.filter((_, i) => i % 3 === 0))).toBeCloseTo(20 * FT - radius, 1);
    });
  });

  it("distinguishes a product, a clearance bound and unknown outside diameters", () => {
    withPackSet(ALL, () => {
      const size = { shape: "conduit", tradeSizeMm: 0.75 * IN } as const;
      expect(tradeSizeEnvelope({ ...size, conduitType: "rmc" })).toEqual({ diameterMm: 26.67, basis: "standard" });
      expect(tradeSizeEnvelope({ ...size, conduitType: "imc" })).toEqual({ diameterMm: 26.67, basis: "upper_bound" });
      for (const conduitType of ["fmc", "ser", "seu"] as const) {
        const unknown = { ...size, conduitType };
        expect(tradeSizeEnvelope(unknown)).toBeNull();
        expect(drawnWidth(unknown)).toBe(unknown.tradeSizeMm);
      }
      expect(tradeSizeEnvelope({ ...size, conduitType: "imc", tradeSizeMm: 6 * IN })).toBeNull();
    });
  });

  it("caps a spare conduit's end", () => {
    const m = commit(site(), run({ capEnd: true }));
    expect(Object.values(m.elements).some((e) => e.kind === "run_fitting" && e.family === "conduit.cap")).toBe(true);
  });
});
