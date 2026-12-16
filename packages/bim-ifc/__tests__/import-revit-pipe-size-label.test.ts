/**
 * @jest-environment node
 *
 * A pipe's nominal size from the size label Revit writes in its "Dimensions" set ("15 mmø" in a metric project, the
 * DN; `1 1/2"ø` in an imperial one; IFC2X3 files may leave the ø as the escape `\X\F8`). It settles a body that is
 * both a listed outside diameter and a listed nominal size: Revit's "Copper - A" draws a ½ in pipe 12.7 mm across,
 * which is exactly the outside diameter of ⅜ in copper tube.
 *
 * With no label, the body is read as the outside diameter IFC says it is: 12.7 mm copper is ⅜ in. A label of several
 * sizes (a fitting's) or a DN with no inch size settles nothing. A label is another tool's words, so it is kept only
 * when its size is listed for the material and the body is drawn at that size's outside diameter (or at the nominal
 * size): else the pipe would be drawn here at another width than the file's, and it stays linked.
 *
 * Fails before the fix: the ½ in pipes came in as ⅜ in.
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" };
const nominals = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => (r.size.shape === "pipe" ? r.size.nominalMm : null));

describe("a pipe's Revit size label", () => {
  it("settles a body that is both a listed outside diameter and a listed nominal size", () => {
    const t = start();
    const labels = ["15 mmø", "15 mm\\X\\F8", '1/2"ø'];
    const ids = labels.map((label, i) => {
      const a = segment(t, "IFCPIPESEGMENT", `½ in ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: 6.35 });
      t.pset("Dimensions", [a.id], { Size: label });
      return a.id;
    });
    // No label: the body is its outside diameter, as IFC says.
    const bare = segment(t, "IFCPIPESEGMENT", "⅜ in", [0, 5000, 3000], [3000, 5000, 3000], { r: 6.35 });
    t.pset("Mechanical", [...ids, bare.id], COLD);
    material(t, "Copper", [...ids, bare.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(nominals(p)).toEqual([12.7, 12.7, 12.7, 9.525]);
  });

  it("reads an imperial label with a whole and a fraction, and leaves a fitting's label of several sizes and an unknown DN unread", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "1½ in", [0, 0, 3000], [3000, 0, 3000], { r: 41.275 / 2 });
    t.pset("PSet_Revit_Dimensions", [a.id], { Size: '1 1/2"ø' });
    // Neither label says anything: the outside diameter (¾ in copper, 22.225) does.
    const b = segment(t, "IFCPIPESEGMENT", "Several", [0, 1000, 3000], [3000, 1000, 3000], { r: 22.225 / 2 });
    t.pset("Dimensions", [b.id], { Size: "20 mmø-15 mmø" });
    const c = segment(t, "IFCPIPESEGMENT", "DN 13", [0, 2000, 3000], [3000, 2000, 3000], { r: 22.225 / 2 });
    t.pset("Dimensions", [c.id], { Size: "13 mmø" });
    t.pset("Mechanical", [a.id, b.id, c.id], COLD);
    material(t, "Copper", [a.id, b.id, c.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(nominals(p)).toEqual([38.1, 19.05, 19.05]);
  });

  it("keeps a pipe linked when its label names a size its material doesn't list, or one the body isn't drawn at", () => {
    // Revit's DN 6 is ⅛ in, and ⅛ in copper tube is 6.35 outside, as drawn; but this model lists no ⅛ in copper, so
    // here it would be drawn at 3.175. A 1 in plastic (PVC) pipe drawn 33.4 across: PVC here starts at 1¼ in. A ¾ in
    // copper label on a body 28.575 across (1 in copper) is neither the listed outside diameter nor the nominal size.
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "⅛ in", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 / 2 });
    t.pset("PSet_Revit_Dimensions", [a.id], { Size: "6 mm\\X\\F8" });
    const b = segment(t, "IFCPIPESEGMENT", "¾ in", [0, 1000, 3000], [3000, 1000, 3000], { r: 28.575 / 2 });
    t.pset("Dimensions", [b.id], { Size: "20 mmø" });
    material(t, "Copper", [a.id, b.id]);
    const c = segment(t, "IFCPIPESEGMENT", "1 in", [0, 2000, 3000], [3000, 2000, 3000], { r: 33.4 / 2 });
    t.pset("Dimensions", [c.id], { Size: "25 mmø" });
    material(t, "PVC", [c.id]);
    t.pset("Mechanical", [a.id, b.id, c.id], COLD);
    const p = plan(t);
    expect(nominals(p)).toEqual([]);
    expect(linkedReasons(p).sort()).toEqual([
      "the size its label gives doesn't match how wide the file draws it",
      "the size its label gives isn't one this model lists for Copper tube, type L",
      "the size its label gives isn't one this model lists for PVC DWV, schedule 40",
    ]);
  });
});
