/**
 * @jest-environment node
 *
 * A wall whose body is one closed set of faces (IfcFaceBasedSurfaceModel, as Revit writes some "Basic Wall"
 * partitions and panels cut to a roof) reads as a brep wall's body does: a wall whose top isn't level along its
 * length (sloped, stepped, arched in straight pieces) converts with that top kept as its body profile. A face set
 * that isn't closed says nothing honest about a solid, so it stays linked as a mesh. Synthetic STEP only.
 *
 * Fails on main: a surface-model wall was only read when it was a plain prism; one with its top cut stayed linked as
 * "its shape is a mesh".
 */
import type { Wall } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P2 = readonly [number, number];
type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Walls", disciplines: ["architecture"] };

/** A face-based surface model of the given faces, its corners shared between faces as Revit writes them. */
function surfaceModel(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const points = new Map<string, number>();
  const pt = ([x, y, z]: P3): number => {
    const key = `${x},${y},${z}`;
    const id = points.get(key) ?? f.pt(x, y, z);
    points.set(key, id);
    return id;
  };
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map((p) => `#${pt(p)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  const set = f.add("IFCCONNECTEDFACESET", `(${ids.map((id) => `#${id}`).join(",")})`);
  return f.add("IFCFACEBASEDSURFACEMODEL", `(#${set})`);
}

function surfaceWall(f: IfcText, name: string, faces: readonly (readonly P3[])[]): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body([surfaceModel(f, faces)], "Body", "SurfaceModel"), ".STANDARD.", { axis: [1, 0, 0] });
}

/**
 * The faces of a wall along +x, `thickness` thick (centred on y = 0), whose elevation is `outline` (points [x, z],
 * in order round it): its two faces and one face per edge of the outline across the thickness.
 */
function elevationFaces(outline: readonly P2[], thickness: number): P3[][] {
  const [y0, y1] = [-thickness / 2, thickness / 2];
  const at = (y: number) => outline.map(([x, z]): P3 => [x, y, z]);
  const across = outline.map(([x, z], i): P3[] => {
    const [nx, nz] = outline[(i + 1) % outline.length] as P2;
    return [[x, y0, z], [nx, y0, nz], [nx, y1, nz], [x, y1, z]];
  });
  return [at(y0), at(y1).reverse(), ...across];
}

const wallsOf = (plan: ReturnType<typeof importIfc>) => plan.records.filter((r): r is Wall => r.kind === "wall");
const classOf = (plan: ReturnType<typeof importIfc>, classId: string) => plan.report.classes.find((c) => c.classId === classId);
/** A wall's body profile as [x, base, top] along +x, whichever end the wall starts from. */
const profile = (w: Wall | undefined) => {
  const rows = w?.bodyProfile?.map((p) => [w.start.x < w.end.x ? w.start.x + p.atMm : w.start.x - p.atMm, p.baseMm, p.topMm]);
  return rows && w && w.start.x > w.end.x ? rows.reverse() : rows;
};

describe("a wall written as a closed surface model, its top cut", () => {
  it("a top that falls along the wall in straight pieces converts with that top", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Like the Clinic's insulated panels under a curved roof: the top in three straight pieces, 3200 down to 2900.
    surfaceWall(f, "Panel", elevationFaces([[0, 0], [1500, 0], [1500, 2900], [1000, 3050], [500, 3150], [0, 3200]], 267));
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ thickness: 267, height: 3200 });
    expect(profile(wall)).toEqual([[0, 0, 3200], [500, 0, 3150], [1000, 0, 3050], [1500, 0, 2900]]);
  });

  it("a top stepped down over part of its length converts with the step", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    surfaceWall(f, "Partition", elevationFaces([[0, 0], [4000, 0], [4000, 3400], [2700, 3400], [2700, 4600], [0, 4600]], 124));
    const [wall] = wallsOf(importIfc(f.text(), opts));
    expect(wall).toMatchObject({ height: 4600 });
    expect(profile(wall)).toEqual([[0, 0, 4600], [2700, 0, 4600], [2700, 0, 3400], [4000, 0, 3400]]);
  });

  it("a face set that isn't closed stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The same panel with one end face left out.
    const faces = elevationFaces([[0, 0], [1500, 0], [1500, 2900], [1000, 3050], [500, 3150], [0, 3200]], 267);
    surfaceWall(f, "Open panel", faces.slice(0, -1));
    const plan = importIfc(f.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its shape is a mesh", count: 1 }] });
  });
});
