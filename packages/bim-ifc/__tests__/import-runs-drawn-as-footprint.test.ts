/**
 * @jest-environment node
 *
 * A rectangular duct drawn as its plan footprint pushed up by its depth (Revit writes a level rectangular duct so: a
 * 14 m duct as a 14,425 by 300 rectangle pushed up 300) comes in level, along the footprint's long side, when the
 * length the file states for it is that side; a short upright piece wider than it is long (its stated length the
 * push) still stands up, as does one with no stated length (read as drawn, as before). A stated length that is
 * neither leaves it linked, with the reason, rather than coming in on its end.
 *
 * Fails before the fix: the level duct came in as a 300 mm riser 4,000 mm wide.
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import type { IfcText } from "./i9-fixtures";
import { linkedReasons, plan, start } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

/** A duct whose body is an `x` by `y` rectangle (centred at `centre` in plan) pushed up `up` from `z`, with its stated length. */
function boxDuct(t: IfcText, name: string, centre: readonly [number, number], z: number, x: number, y: number, up: number, lengthMm?: number): number {
  const shape = t.body([t.extrude(t.rect(x, y, centre), up, t.axis3([0, 0, z]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  if (lengthMm !== undefined) {
    const prop = t.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${lengthMm}.),$`);
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Dimensions',$,(#${prop})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
  }
  return id;
}

const runs = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: r.start, end: r.end, size: r.size }));

describe("a rectangular duct drawn as a box", () => {
  it("lies along its footprint when its stated length is the footprint's long side, and stands up when it is the push", () => {
    const t = start();
    boxDuct(t, "Level duct", [2000, 0], 3000, 4000, 400, 300, 4000);
    boxDuct(t, "Short riser", [0, 3000], 3000, 600, 400, 300, 300);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(runs(p)).toEqual([
      { start: { x: 0, y: 0, z: 3150 }, end: { x: 4000, y: 0, z: 3150 }, size: { shape: "rect", width: 400, height: 300 } },
      { start: { x: 0, y: 3000, z: 3000 }, end: { x: 0, y: 3000, z: 3300 }, size: expect.objectContaining({ shape: "rect" }) },
    ]);
  });

  it("with no stated length it stands up as drawn; with a stated length that is neither, it stays linked and says why", () => {
    const t = start();
    boxDuct(t, "Unsaid", [0, 0], 3000, 600, 400, 300);
    boxDuct(t, "Neither", [2000, 2000], 3000, 4000, 400, 300, 2500);
    const p = plan(t);
    expect(runs(p)).toEqual([{ start: { x: 0, y: 0, z: 3000 }, end: { x: 0, y: 0, z: 3300 }, size: expect.objectContaining({ shape: "rect" }) }]);
    expect(linkedReasons(p)).toEqual(["it is drawn as a box that could stand up or lie along its long side, and the length the file states is neither"]);
  });
});
