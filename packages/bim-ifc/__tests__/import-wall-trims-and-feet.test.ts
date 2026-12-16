/**
 * @jest-environment node
 *
 * Revit clips a wall with half-spaces not only along its top. A plane square to the wall that takes a slab off it
 * right across (an end shortened, its foot raised, a layer taken off one face along its whole length and height)
 * leaves a smaller box, and the wall converts as that box. A plane cutting its foot (a wall standing on a stair or a
 * ramp) is kept as the foot of its body profile, as a wall bound to a sloped slab keeps it. A cut that leaves a step
 * or a notch, or a foot that isn't the same across the wall's thickness, still stays linked and says why. Synthetic
 * STEP only, shaped as the Medical-Dental Clinic sample writes these walls.
 *
 * Fails on main: every such wall stayed linked as "its shape is cut by another shape".
 */
import type { Wall } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P2 = readonly [number, number];
type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Trims", disciplines: ["architecture"] };

/**
 * A half-space through `at` whose normal `n` points into the part removed (AgreementFlag FALSE), bounded, when
 * `bound` is given, to the prism of a polygon in the plane of the frame `bound.at`/`bound.z`/`bound.x`.
 */
interface Cut {
  readonly at: P3;
  readonly n: P3;
  readonly bound?: { readonly at: P3; readonly z: P3; readonly x: P3; readonly poly: readonly P2[] };
}

/** A wall `length` x `thickness` (centred on its line, which runs along +x from the origin), `height` tall, clipped by `cuts` in turn. */
function clippedWall(t: IfcText, name: string, length: number, thickness: number, height: number, cuts: readonly Cut[]): number {
  let solid = t.extrude(t.rect(length, thickness, [length / 2, 0]), height);
  for (const cut of cuts) {
    const plane = t.add("IFCPLANE", `#${t.axis3(cut.at, cut.n)}`);
    const b = cut.bound;
    const half = b
      ? t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3(b.at, b.z, b.x)},#${t.add("IFCPOLYLINE", `(${[...b.poly, b.poly[0] as P2].map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`)}`)
      : t.add("IFCHALFSPACESOLID", `#${plane},.F.`);
    solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
  }
  return t.product("Level 1", "IFCWALL", name, [0, 0, 0], t.body([solid], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
}

/** A bound standing upright over the plan polygon `poly` (the frame's z up). */
const inPlan = (poly: readonly P2[]) => ({ at: [0, 0, 0] as P3, z: [0, 0, 1] as P3, x: [1, 0, 0] as P3, poly });

const wallsOf = (plan: ReturnType<typeof importIfc>) => plan.records.filter((r): r is Wall => r.kind === "wall");
const wallClass = (plan: ReturnType<typeof importIfc>) => plan.report.classes.find((c) => c.classId === "arch.wall");
/** A wall's body profile as [x, base, top] along +x, whichever end the wall starts from. */
const profile = (w: Wall | undefined) => {
  const rows = w?.bodyProfile?.map((p) => [w.start.x < w.end.x ? w.start.x + p.atMm : w.start.x - p.atMm, p.baseMm, p.topMm]);
  return rows && w && w.start.x > w.end.x ? rows.reverse() : rows;
};
const offsets = (w: Wall | undefined) => {
  const p = w?.placement?.kind === "line" ? w.placement : null;
  if (!p || !w) return null;
  return w.start.x < w.end.x ? [p.startOffsetMm, p.endOffsetMm] : [p.endOffsetMm, p.startOffsetMm];
};

function one(cuts: readonly Cut[], size: P3 = [4000, 200, 3500]) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  clippedWall(t, "Clipped", size[0], size[1], size[2], cuts);
  const plan = importIfc(t.text(), opts);
  return { plan, wall: wallsOf(plan)[0] };
}

describe("a wall clipped so a smaller box is left", () => {
  it("a level cut under it raises its foot", () => {
    const { plan, wall } = one([{ at: [1000, 0, 1000], n: [0, 0, -1] }]);
    expect(wallClass(plan)).toMatchObject({ converted: 1, linked: [] });
    expect(wall).toMatchObject({ thickness: 200, height: 2500 });
    expect(wall?.bodyProfile).toBeUndefined();
    expect(offsets(wall)).toEqual([1000, 1000]);
  });

  it("a cut square to its line shortens an end", () => {
    const { plan, wall } = one([{ at: [3500, 0, 0], n: [1, 0, 0] }]);
    expect(wallClass(plan)).toMatchObject({ converted: 1, linked: [] });
    expect(wall).toMatchObject({ thickness: 200, height: 3500 });
    expect([wall?.start.x, wall?.end.x].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 3500]);
  });

  it("a bounded cut taking a layer off one face along its whole length and height makes it thinner, its line moved", () => {
    // The plane 50 mm off the line, removing what lies beyond it; the bound covers the wall's whole face.
    const face = { at: [0, 50, 0] as P3, z: [0, 1, 0] as P3, x: [1, 0, 0] as P3, poly: [[0, 0], [4000, 0], [4000, -3500], [0, -3500]] as const };
    const { plan, wall } = one([{ at: [0, 50, 0], n: [0, 1, 0], bound: face }]);
    expect(wallClass(plan)).toMatchObject({ converted: 1, linked: [] });
    expect(wall).toMatchObject({ thickness: 150, height: 3500 });
    expect(wall?.start.y).toBeCloseTo(-25, 6);
    expect(wall?.end.y).toBeCloseTo(-25, 6);
  });

  it("the same cut bounded to part of the face leaves a step, and the wall stays linked", () => {
    const part = { at: [0, 50, 0] as P3, z: [0, 1, 0] as P3, x: [1, 0, 0] as P3, poly: [[0, 0], [1500, 0], [1500, -3500], [0, -3500]] as const };
    const { plan, wall } = one([{ at: [0, 50, 0], n: [0, 1, 0], bound: part }]);
    expect(wall).toBeUndefined();
    expect(wallClass(plan)?.linked).toEqual([expect.objectContaining({ reason: "its shape is cut by another shape" })]);
  });

  it("a notch out of one end, part of the way up, stays linked", () => {
    // Off the last 150 mm of the wall, between 1000 and 1600 up, right through.
    const notch = { at: [3850, 0, 0] as P3, z: [1, 0, 0] as P3, x: [0, 1, 0] as P3, poly: [[-100, 1000], [100, 1000], [100, 1600], [-100, 1600]] as const };
    const { plan, wall } = one([{ at: [3850, 0, 0], n: [1, 0, 0], bound: notch }]);
    expect(wall).toBeUndefined();
    expect(wallClass(plan)?.linked).toEqual([expect.objectContaining({ reason: "its shape is cut by another shape" })]);
  });
});

describe("a wall whose foot is cut", () => {
  it("a foot sloping along its length is kept as its body profile", () => {
    // The foot rises from 0 at x = 2500 to 1500 at x = 0 (a wall over a stair's flight).
    const l = Math.hypot(0.6, 1);
    const { plan, wall } = one([{ at: [0, 0, 1500], n: [-0.6 / l, 0, -1 / l] }], [6000, 200, 3000]);
    expect(wallClass(plan)).toMatchObject({ converted: 1, linked: [] });
    expect(wall).toMatchObject({ thickness: 200, height: 3000 });
    expect(profile(wall)).toEqual([[0, 1500, 3000], [2500, 0, 3000], [6000, 0, 3000]]);
    expect(offsets(wall)).toEqual([1500, 0]);
  });

  it("a foot stepped up under part of it, and a top sloping along it, are both kept", () => {
    // Top from 3000 at x = 0 to 3600 at x = 6000; foot raised to 500 over x 0..2000.
    const up = Math.hypot(600, 6000);
    const { plan, wall } = one(
      [
        { at: [0, 0, 3000], n: [-600 / up, 0, 6000 / up] },
        { at: [0, 0, 500], n: [0, 0, -1], bound: inPlan([[0, -100], [2000, -100], [2000, 100], [0, 100]]) },
      ],
      [6000, 200, 3600],
    );
    expect(wallClass(plan)).toMatchObject({ converted: 1, linked: [] });
    expect(profile(wall)).toEqual([[0, 500, 3000], [2000, 500, 3200], [2000, 0, 3200], [6000, 0, 3600]]);
    expect(wall?.height).toBe(3600);
  });

  it("a foot cut bounded to a strip inside its thickness stays linked, though no probe across it lies in the strip", () => {
    // 300 thick; raised 300 over y 50..120 only, between the lines the foot is read along.
    const { plan, wall } = one([{ at: [0, 0, 300], n: [0, 0, -1], bound: inPlan([[500, 50], [3500, 50], [3500, 120], [500, 120]]) }], [4000, 300, 3000]);
    expect(wall).toBeUndefined();
    expect(wallClass(plan)?.linked).toEqual([expect.objectContaining({ reason: "its foot isn't the same across its thickness (sloped across it, or cut under part of it)" })]);
  });

  it("a thin middle layer lower than the layers cut to the roof beside it stays linked", () => {
    // Three layer solids; the outer two cut by a sloping plane, the middle 40 mm one stopping at 2000.
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const layer = (y0: number, y1: number, h: number, cut: boolean) => {
      const solid = t.extrude(t.rect(4000, y1 - y0, [2000, (y0 + y1) / 2]), h);
      if (!cut) return solid;
      const plane = t.add("IFCPLANE", `#${t.axis3([0, 0, 2800], [0.1, 0, 0.995])}`);
      return t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${t.add("IFCHALFSPACESOLID", `#${plane},.F.`)}`);
    };
    const body = t.body([layer(-150, -20, 3000, true), layer(-20, 20, 2000, false), layer(20, 150, 3000, true)], "Body", "Clipping");
    t.product("Level 1", "IFCWALL", "Layers", [0, 0, 0], body, ".STANDARD.", { axis: [1, 0, 0] });
    const plan = importIfc(t.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(wallClass(plan)?.linked).toEqual([expect.objectContaining({ reason: "its top isn't the same across its thickness (sloped across it, or cut over part of it)" })]);
  });

  it("a foot sloping across its thickness stays linked and says why", () => {
    const l = Math.hypot(0.5, 1);
    const { plan, wall } = one([{ at: [0, 0, 100], n: [0, -0.5 / l, -1 / l] }]);
    expect(wall).toBeUndefined();
    expect(wallClass(plan)?.linked).toEqual([expect.objectContaining({ reason: "its foot isn't the same across its thickness (sloped across it, or cut under part of it)" })]);
  });
});
