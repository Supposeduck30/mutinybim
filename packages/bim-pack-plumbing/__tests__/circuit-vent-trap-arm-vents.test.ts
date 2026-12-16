/**
 * @jest-environment node
 *
 * circuit-vent-check read a whole drainage network as one "branch" and counted a fixture as vented
 * only through a vent connector of its own. On a real model, two bathtubs each vented by an air
 * admittance valve teed into the top of the tub's own trap arm (IPC 918, 905.3) came out as a
 * "circuit battery" on the 6 in. building drain: "Circuit vent 1-1/2 in. is smaller than the 3 in.
 * minimum (half the 6 in. branch; IPC 914.3)" and "branch serves 20 fixtures (IPC 914.1)".
 *
 * Now a vent or valve on a fixture's own trap arm, upstream of the arm's first junction with
 * another drain, vents that fixture: it is not in a battery and its vent is no circuit vent. A
 * battery is one horizontal branch, up to the building drain or stack it joins.
 *
 * The numbers, by hand (IPC 2021):
 *  - 914.1: at most 8 fixtures on a circuit-vented horizontal branch.
 *  - 914.3: the circuit vent is at least half the branch drain and at least 2 in. here (the
 *    project default `circuitVentMinSizeIn`): a 4 in. branch needs 2 in.
 */
import { elementsOfKind, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { checkCircuitVenting, plumbingRules } from "../src";
import { FT, IN, PVC, SAN, VENT, VentBuilding, aavType, fixtureType } from "./issue-1128-fixtures";

const TUB = fixtureType("Bathtub", { dfu: 2, wasteIn: 1.5 });
const WC = fixtureType("Water Closet", { dfu: 4, wasteIn: 3 });
const SLOPE = 0.25;

/** The 6 in. building drain: 3 ft below Level 1, falling 1/8 in. per ft towards +x. */
const bdZ = (x: number): number => -36 * IN - (x / FT) * 0.125 * IN;

function buildingDrain(b: VentBuilding): void {
  b.ok({ type: "route_run", idPrefix: "bd", levelId: "lvl-1", domain: "pipe", size: PVC(6), elevationMm: bdZ(0), slopeInPerFt: 0.125, system: SAN, points: [{ x: 0, y: 0 }, { x: 60 * FT, y: 0 }] });
}

/** A horizontal branch at `x` running from `lengthFt` south of the building drain north into it (a tee on the drain). */
function branch(b: VentBuilding, id: string, x: number, lengthFt: number, sizeIn: number): void {
  b.ok({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: PVC(sizeIn), elevationMm: bdZ(x) + lengthFt * SLOPE * IN, slopeInPerFt: SLOPE, system: SAN, points: [{ x, y: -lengthFt * FT }, { x, y: 0 }], to: { kind: "run_branch", segmentId: "bd-s1" } });
}
/** A branch's centre line height `y` along it (y < 0). */
const branchZ = (x: number, y: number): number => bdZ(x) + (-y / FT) * SLOPE * IN;

const horizontalOf = (m: ModelState, prefix: string): RunSegment => {
  const seg = elementsOfKind(m.elements, "run_segment").find((s) => s.id.startsWith(`${prefix}-`) && Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 1 * FT);
  if (!seg) throw new Error(`no horizontal pipe for ${prefix}`);
  return seg;
};

/** A fixture `armFt` west of the branch at `branchX`, its trap arm running east into a tee on the branch. */
function fixtureOnBranch(b: VentBuilding, id: string, typeId: string, type: ReturnType<typeof fixtureType>, branchId: string, branchX: number, y: number, armFt: number, armIn: number): void {
  b.place(id, typeId, type, { x: branchX - armFt * FT, y }, 0);
  const host = horizontalOf(b.head, branchId);
  b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(armIn), elevationMm: branchZ(branchX, y) + armFt * SLOPE * IN, slopeInPerFt: SLOPE, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: branchX - armFt * FT, y }, { x: branchX, y }], to: { kind: "run_branch", segmentId: host.id } });
}

/** An air admittance valve 1 ft along a tub's trap arm, on a 1-1/2 in. riser off the top of the arm (IPC 918). */
function aavOnArm(b: VentBuilding, tubId: string, branchX: number, y: number, armFt: number): void {
  const arm = horizontalOf(b.head, `${tubId}-d`);
  const valveAt = { x: branchX - (armFt - 1) * FT, y };
  b.place(`${tubId}-aav`, "pt-aav", aavType(), valveAt, 6 * IN);
  b.ok({ type: "route_run", idPrefix: `${tubId}-av`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 6 * IN, system: VENT, points: [], from: { kind: "run_branch", segmentId: arm.id, face: "top" }, to: { kind: "part", partId: `${tubId}-aav`, connectorId: "vent_in" } });
}

/** Two bathrooms, each a 3 in. branch teed into the 6 in. building drain with two tubs vented by valves on their own trap arms. */
function bathroomsOnBuildingDrain(b: VentBuilding): void {
  for (const [room, x] of [["ba", 10 * FT], ["bb", 25 * FT]] as const) {
    branch(b, room, x, 20, 3);
    for (const [n, y] of [[1, -15 * FT], [2, -8 * FT]] as const) {
      const tub = `${room}-tub-${n}`;
      fixtureOnBranch(b, tub, "pt-tub", TUB, room, x, y, 4, 1.5);
      aavOnArm(b, tub, x, y, 4);
    }
  }
}

/** A 4 in. branch at x = 45 ft with `count` water closets teed into it 4 ft apart, the most upstream 38 ft out. */
function waterClosetBattery(b: VentBuilding, count: number): void {
  branch(b, "bc", 45 * FT, 40, 4);
  for (let i = 0; i < count; i++) fixtureOnBranch(b, `wc-${i + 1}`, "pt-wc", WC, "bc", 45 * FT, -(38 - 4 * i) * FT, 3, 3);
}

/** A circuit vent off the top of the battery branch between the two most upstream water closets (IPC 914.2). */
function circuitVent(b: VentBuilding, sizeIn: number): void {
  const host = horizontalOf(b.head, "bc");
  b.ok({ type: "route_run", idPrefix: "cv", levelId: "lvl-1", domain: "pipe", size: PVC(sizeIn), elevationMm: 8 * FT, system: VENT, from: { kind: "run_branch", segmentId: host.id, face: "top" }, points: [{ x: 45 * FT, y: -36 * FT }, { x: 47 * FT, y: -36 * FT }] });
}

const circuitFindings = (m: ModelState) => checkCircuitVenting(m).map((f) => ({ code: f.code, message: f.message }));
function lintCircuit(m: ModelState) {
  const engine = new LintEngine(plumbingRules);
  engine.build(m);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === "circuit-vent-check");
}

describe("circuit-vent-check credits fixtures vented on their own trap arm", () => {
  it("two tubs per bathroom, each with an air admittance valve on its trap arm, on branches joined to a 6 in. building drain: no circuit-vent findings", () => {
    const b = new VentBuilding();
    buildingDrain(b);
    bathroomsOnBuildingDrain(b);
    // Each valve's riser leaves the top of its own tub's arm, upstream of the tee into the branch.
    for (const tub of ["ba-tub-1", "ba-tub-2", "bb-tub-1", "bb-tub-2"]) {
      expect(b.head.elements[`${tub}-av-f1`]).toMatchObject({ kind: "run_fitting", systemId: VENT.id, host: { segmentId: horizontalOf(b.head, `${tub}-d`).id, face: "top" } });
    }
    expect(circuitFindings(b.head)).toEqual([]);
    expect(lintCircuit(b.head)).toEqual([]);
  });

  it("still flags a real circuit-vented battery of 9 water closets, counting only that branch's fixtures", () => {
    const b = new VentBuilding();
    buildingDrain(b);
    bathroomsOnBuildingDrain(b);
    waterClosetBattery(b, 9);
    circuitVent(b, 2);
    const found = circuitFindings(b.head);
    // Nine on the battery branch; the four valve-vented tubs on the same building drain are not in it.
    expect(found).toEqual([{ code: "circuit_vent_too_many_fixtures", message: expect.stringMatching(/serves 9 fixtures, exceeding the 8-fixture limit .*IPC 914\.1/) }]);
    expect(lintCircuit(b.head)).toEqual([expect.objectContaining({ message: expect.stringMatching(/serves 9 fixtures/) })]);
  });

  it("still flags an undersized circuit vent: 1-1/2 in. on a 4 in. battery branch (2 in. minimum)", () => {
    const b = new VentBuilding();
    buildingDrain(b);
    bathroomsOnBuildingDrain(b);
    waterClosetBattery(b, 4);
    circuitVent(b, 1.5);
    const found = circuitFindings(b.head);
    expect(found).toEqual([{ code: "circuit_vent_undersized", message: expect.stringMatching(/is 1\.5", smaller than the 2" minimum .*half the 4" branch.*IPC 914\.3/) }]);
    // Sized to 2 in., the battery passes.
    const ok = new VentBuilding();
    buildingDrain(ok);
    bathroomsOnBuildingDrain(ok);
    waterClosetBattery(ok, 4);
    circuitVent(ok, 2);
    expect(circuitFindings(ok.head)).toEqual([]);
  });

  it("a vent past the arm's first junction is shared, not the fixture's own: the battery still counts that fixture", () => {
    // The circuit vent stands on the branch beside the most upstream water closet's tee, not on any arm.
    const b = new VentBuilding();
    buildingDrain(b);
    waterClosetBattery(b, 9);
    circuitVent(b, 2);
    expect(circuitFindings(b.head).map((f) => f.code)).toEqual(["circuit_vent_too_many_fixtures"]);
  });
});

/**
 * Lavatories whose trap arms tee into their own 2 in. drain riser, the riser going on up dry above the tee
 * to an air admittance valve (a continuous vent, IPC 909 / 918), the riser's foot teed into a level 6 in. main.
 * As on the live model: "Circuit vent 1-1/2 in. is smaller than the 3 in. minimum (half the 6 in. branch)".
 */
const LAV = fixtureType("Lavatory", { dfu: 1, wasteIn: 1.25, waste: "side", sideZMm: 0, rimMm: 150 });
const MAIN_Z = -36 * IN;

function lavsOnOwnRisers(b: VentBuilding): void {
  b.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC(6), elevationMm: MAIN_Z, system: SAN, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }] });
  for (const i of [1, 2, 3]) {
    const x = i * 8 * FT;
    // The 2 in. riser: its open top 2 ft above the floor, down 5 ft to under the floor, then north into the main.
    b.ok({ type: "route_run", idPrefix: `r${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 2 * FT, system: SAN, points: [{ x, y: -3 * FT, elevationMm: 2 * FT }, { x, y: -3 * FT, elevationMm: MAIN_Z }, { x, y: 0, elevationMm: MAIN_Z }], to: { kind: "run_branch", segmentId: "main-s1" } });
    const riser = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith(`r${i}-`) && Math.abs(s.end.z - s.start.z) > 3 * FT);
    if (!riser) throw new Error(`no riser r${i}`);
    b.place(`lav-${i}`, "pt-lav", LAV, { x, y: -5 * FT }, 18 * IN);
    b.ok({ type: "route_run", idPrefix: `l${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 18 * IN, system: SAN, from: { kind: "part", partId: `lav-${i}`, connectorId: "waste" }, points: [{ x, y: -5 * FT }, { x, y: -3 * FT }], to: { kind: "run_branch", segmentId: riser.id } });
    // A 1-1/2 in. vent straight up off the riser's open top to the valve.
    b.place(`lav-${i}-aav`, "pt-aav", aavType(), { x, y: -3 * FT }, 3 * FT);
    b.ok({ type: "route_run", idPrefix: `v${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 2 * FT, system: VENT, from: { kind: "run_end", elementId: riser.id, port: "start" }, points: [], to: { kind: "part", partId: `lav-${i}-aav`, connectorId: "vent_in" } });
  }
}

describe("circuit-vent-check: a vent going on up a fixture's own drain riser above its trap-arm tee", () => {
  // Each riser is a fixture drain teed into the main, not part of the main's battery: its vent is no circuit vent of the main.
  it("three lavatories on their own risers into a 6 in. main: no circuit-vent findings", () => {
    const b = new VentBuilding();
    lavsOnOwnRisers(b);
    expect(circuitFindings(b.head)).toEqual([]);
  });
});
