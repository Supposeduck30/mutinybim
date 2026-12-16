/**
 * @jest-environment node
 *
 * A run joins two vertical ends that face each other, directly above one
 * another, straight up (or down): a riser's open top into a valve's inlet
 * that faces down onto it, or one riser's open end into another's. Before,
 * only a top/bottom trunk takeoff could do this; an open run end or a part
 * connector was sent down the elbow path and refused ("give the run a height",
 * then "has to be below it ... for a 90° elbow"), whatever height was given.
 *
 * Still refused: ends in the wrong order (the valve under the riser's top), a
 * gap too short for the shortest straight piece or for the reducer's length.
 * An end that is off to the side in plan still takes the elbow path.
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunFitting, type RunSegment, type RunSize } from "../src";

const IN = 25.4;
const FT = 304.8;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const VENT = { id: "vent-1", kind: "vent" as const, name: "Vent" };
/** The riser's open top, 2'-4 9/16" above the floor (as found on the model this was reported on). */
const TOP = 725.424;

/** A valve with one inlet on its underside, facing down. */
const VALVE: PartTypeDefinition = {
  familyName: "Valve",
  typeName: "1½ in.",
  category: "generic",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.5 * IN, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, 40], size: [80, 80, 80] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 40 }],
  source: { kind: "builtin", libraryVersion: "test" },
};

const run = (m: ModelState, c: Command) => withUpgradePolicy(() => true, () => executeCommand(m, c));
function commit(m: ModelState, c: Command): ModelState {
  const r = run(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}
function refused(m: ModelState, c: Command): { code: string; message: string } {
  const r = run(m, c);
  if (r.ok) throw new Error(`expected ${c.type} to be refused`);
  return { code: r.error.code, message: r.error.message };
}

/** A riser of `riserIn` pipe from 1 ft up to `TOP`, and the valve's inlet `valveZ` above the floor at plan (`dx`, 0). */
function riserAndValve(riserIn: number, valveZ: number, dx = 0): ModelState {
  let m: ModelState = { modelId: "straight-facing", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "riser", levelId: "lvl-1", domain: "pipe", size: PVC(riserIn), elevationMm: FT, system: VENT, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: TOP }] });
  m = commit(m, { type: "place_part", partId: "aav-1", typeId: "pt-valve", partType: VALVE, levelId: "lvl-1", position: { x: dx, y: 0 }, offsetMm: valveZ, rotationDeg: 0, mark: "AAV-1", values: {} });
  return m;
}

/** Up off the riser's open top into the valve, with no height and no points. */
const upIntoValve = (extra: Partial<Extract<Command, { type: "route_run" }>> = {}): Command => ({
  type: "route_run",
  idPrefix: "v",
  levelId: "lvl-1",
  domain: "pipe",
  size: PVC(1.5),
  system: VENT,
  from: { kind: "run_end", elementId: "riser-s1", port: "end" },
  to: { kind: "part", partId: "aav-1", connectorId: "vent_in" },
  points: [],
  ...extra,
});

const pieces = (m: ModelState, prefix: string) => Object.values(m.elements).filter((e) => e.id.startsWith(`${prefix}-`));

describe("a run straight between two vertical ends that face each other", () => {
  it("rises from a riser's open top into a valve directly above it, with no height given", () => {
    const m = commit(riserAndValve(1.5, TOP + 4 * IN), upIntoValve());
    expect(pieces(m, "v").map((e) => e.id)).toEqual(["v-s1"]);
    const s = m.elements["v-s1"] as RunSegment;
    expect(s.start).toEqual({ x: 0, y: 0, z: TOP });
    expect(s.end).toEqual({ x: 0, y: 0, z: TOP + 4 * IN });
    expect(s.links).toEqual({ start: { elementId: "riser-s1", port: "end" }, end: { elementId: "aav-1", port: "vent_in" } });
    expect((m.elements["riser-s1"] as RunSegment).links.end).toEqual({ elementId: "v-s1", port: "start" });
    expect(validateModel(m)).toEqual([]);
  });

  it("goes through a reducer when the riser is larger than the run (2 in. to 1½ in.)", () => {
    const m = commit(riserAndValve(2, TOP + 4 * IN), upIntoValve());
    const reducer = m.elements["v-f1"] as RunFitting;
    expect(reducer).toMatchObject({ kind: "run_fitting", fittingType: "transition", position: { x: 0, y: 0, z: TOP } });
    expect(reducer.ports.map((p) => [p.size, p.link])).toEqual([
      [PVC(2), { elementId: "riser-s1", port: "end" }],
      [PVC(1.5), { elementId: "v-s1", port: "start" }],
    ]);
    expect(m.elements["v-s1"]).toMatchObject({ size: PVC(1.5), start: { z: TOP }, end: { z: TOP + 4 * IN }, links: { start: { elementId: "v-f1", port: "b" }, end: { elementId: "aav-1", port: "vent_in" } } });
    expect(validateModel(m)).toEqual([]);
  });

  it("takes a given height between the ends as the same straight run", () => {
    const m = commit(riserAndValve(2, TOP + 4 * IN), upIntoValve({ elevationMm: TOP + 2 * IN }));
    expect(pieces(m, "v").map((e) => e.id).sort()).toEqual(["v-f1", "v-s1"]);
    expect(m.elements["v-s1"]).toMatchObject({ start: { z: TOP }, end: { z: TOP + 4 * IN } });
  });

  it("joins one riser's open end to another's straight", () => {
    let m = riserAndValve(1.5, TOP + 4 * IN);
    m = commit(m, { type: "route_run", idPrefix: "upper", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 5 * FT, system: VENT, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 4 * FT }] });
    const upperBottom = (m.elements["upper-s1"] as RunSegment).end;
    expect(upperBottom.z).toBeCloseTo(4 * FT, 3);
    m = commit(m, upIntoValve({ to: { kind: "run_end", elementId: "upper-s1", port: "end" } }));
    expect(m.elements["v-s1"]).toMatchObject({ start: { z: TOP }, end: { z: 4 * FT }, links: { start: { elementId: "riser-s1", port: "end" }, end: { elementId: "upper-s1", port: "end" } } });
  });

  it("refuses when the valve sits below the riser's top (the wrong order)", () => {
    const m = riserAndValve(1.5, TOP - 6 * IN, 0);
    expect(refused(m, upIntoValve()).message).toMatch(/faces up, so AAV-1's vent inlet has to sit above it/);
    expect(pieces(m, "v")).toEqual([]);
  });

  it("refuses a gap too short for the shortest straight piece, in a sentence about the gap", () => {
    const err = refused(riserAndValve(1.5, TOP + 1 * IN), upIntoValve());
    expect(err.code).toBe("min_straight_length");
    expect(err.message).toMatch(/AAV-1's vent inlet is 0'-1" above the end of .*so the straight piece joining them is too short/);
    expect(err.message).not.toMatch(/elbow/);
  });

  it("refuses a gap too short for the reducer's own length", () => {
    const err = refused(riserAndValve(4, TOP + 3 * IN), upIntoValve());
    expect(err.code).toBe("min_straight_length");
    expect(err.message).toMatch(/the transition there needs/);
  });

  it("still takes the elbow path when the valve is off to the side in plan", () => {
    const m = riserAndValve(1.5, TOP + 2 * FT, 3 * FT);
    // No single height to take: still asked for one.
    expect(refused(m, upIntoValve()).message).toMatch(/give the run a height/);
    const made = commit(m, upIntoValve({ elevationMm: TOP + FT, points: [{ x: 0, y: 0 }, { x: 3 * FT, y: 0 }] }));
    expect(pieces(made, "v").filter((e) => e.kind === "run_fitting" && (e as RunFitting).fittingType === "elbow")).toHaveLength(2);
  });
});
