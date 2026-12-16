/**
 * @jest-environment node
 *
 * A pipe the file associates no IFC material with, whose own Revit property sets name one ("Material" in
 * "Mechanical", or in "PSet_Revit_Type_Mechanical" from an older export), comes in in that material: Revit's words
 * ("PVC", "Carbon Steel", "Copper") as this model's material, and the report says which word became which. A word
 * this model has no material for stays linked and names it; a material the file does associate wins.
 *
 * Fails before the fix: every such pipe stayed linked as "the file doesn't say what material it is made of".
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

/** 1½ in: a PVC schedule 40 pipe's outside diameter is 48.26 mm; a steel one's too. */
const R_1_5 = 48.26 / 2;
const SANITARY = { "System Classification": "Sanitary", "System Name": "Sanitary 1" };

const sizes = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => r.size);

describe("a pipe's material from its Revit properties", () => {
  it("Revit's words become this model's materials, and the report says so", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Waste", [0, 0, 3000], [3000, 0, 3000], { r: R_1_5 });
    t.pset("Mechanical", [a.id], { ...SANITARY, Material: "PVC", "Pipe Segment": "PVC - Schedule 40" });
    const b = segment(t, "IFCPIPESEGMENT", "Heating", [0, 2000, 3000], [3000, 2000, 3000], { r: R_1_5 });
    t.pset("PSet_Revit_Mechanical", [b.id], { "System Type": "Hydronic Supply", "System Name": "Unit A Hydronic Supply In" });
    t.pset("PSet_Revit_Type_Mechanical", [b.id], { Material: "Carbon Steel", Class: "Schedule 40" });
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(sizes(p)).toEqual([
      expect.objectContaining({ shape: "pipe", material: "pvc", nominalMm: 38.1 }),
      expect.objectContaining({ shape: "pipe", material: "steel", nominalMm: 38.1 }),
    ]);
    expect(p.report.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Pipes the file says are "PVC" came in as PVC DWV, schedule 40; check their material$/),
      expect.stringMatching(/^Pipes the file says are "Carbon Steel" came in as Steel pipe, schedule 40; check their material$/),
    ]));
  });

  it("keeps generic plastic linked even with schedule and correct outside diameter", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Waste", [0, 0, 3000], [3000, 0, 3000], { r: R_1_5 });
    t.pset("Mechanical", [a.id], { ...SANITARY, Material: "Plastic", "Pipe Segment": "Plastic - Schedule 40" });
    const p = plan(t);
    expect(sizes(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual(['no material or product in this model matches its material "Plastic"']);
  });

  it("a word this model has no material for stays linked and names it; a material the file associates wins", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Odd", [0, 0, 3000], [3000, 0, 3000], { r: R_1_5 });
    t.pset("Mechanical", [a.id], { ...SANITARY, Material: "Unobtainium" });
    const b = segment(t, "IFCPIPESEGMENT", "Associated", [0, 2000, 3000], [3000, 2000, 3000], { r: R_1_5 });
    t.pset("Mechanical", [b.id], { ...SANITARY, Material: "Copper" });
    material(t, "ABS", [b.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual(['no material or product in this model matches its material "Unobtainium"']);
    expect(sizes(p)).toEqual([expect.objectContaining({ shape: "pipe", material: "abs" })]);
    expect(p.report.notes.filter((n) => n.startsWith("Pipes the file says"))).toEqual([]);
  });
});
