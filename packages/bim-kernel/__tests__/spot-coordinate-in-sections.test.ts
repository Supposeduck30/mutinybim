/**
 * @jest-environment node
 *
 * A spot coordinate prints a point's northing and easting. A section's points
 * are (along the cut, height), and those two numbers used to print as the
 * coordinates. Away from a plan it now prints where the element it is tied to
 * stands, or says it has none.
 */
import { asElementId, dimensionLabels, dimensionValues, type DrawingItem, type ModelState, type ViewElement } from "../src";
import { commit, FT, officeModel, rect } from "./c7c-fixtures";

const cut = { start: { x: 0, y: 5 * FT }, end: { x: 40 * FT, y: 5 * FT }, depthMm: 20 * FT, direction: 1 };
/** An office with a 10 x 6 ft ceiling centred at 15 ft, 5 ft, and one view of each kind. */
const model = (["floor_plan", "ceiling_plan", "section", "elevation", "detail"] as const).reduce<ModelState>(
  (m, viewType) => commit(m, {
    type: "create_view", viewId: viewType, name: viewType, viewType, crop: { min: { x: 0, y: -1000 }, max: { x: 40 * FT, y: 15 * FT } },
    props: { scale: 48, ...(viewType === "section" || viewType === "elevation" ? { section: cut } : viewType === "detail" ? {} : { level: "Level 1" }) },
  }),
  commit(officeModel(), { type: "create_ceiling", ceilings: [{ ceilingId: "c1", levelId: "lvl-1", outline: rect(10 * FT, 2 * FT, 20 * FT, 8 * FT), heightMm: 9 * FT }] }),
);
const spot = (elementId?: string): DrawingItem =>
  ({ id: "s", dim: { kind: "spot_coordinate", offsetMm: 0, ...(elementId ? { refs: [{ elementId, anchor: "center" }] } : {}) }, points: [{ x: 2000, y: 3000 }, { x: 2500, y: 3600 }] }) as unknown as DrawingItem;
function read(viewId: string, item: DrawingItem) {
  const view = model.elements[asElementId(viewId)];
  if (view?.kind !== "view") throw new Error(`Missing ${viewId}`);
  return { values: dimensionValues(model, view as ViewElement, item), prints: dimensionLabels(model, view as ViewElement, item) };
}

describe("a spot coordinate", () => {
  const onPlan = read("floor_plan", spot("c1"));

  it.each(["ceiling_plan", "section", "elevation", "detail"])("tied to an element, prints the same in a %s as on the floor plan", (viewId) => {
    expect(onPlan.values.map(Math.round)).toEqual([15 * FT, 5 * FT]);
    expect(read(viewId, spot("c1")).prints).toEqual(onPlan.prints);
  });

  it.each(["section", "elevation", "detail"])("tied to nothing in a %s, says it has none", (viewId) => {
    expect(read(viewId, spot())).toEqual({ values: [], prints: ["N ?", "E ?"] });
    expect(read(viewId, spot("deleted-element"))).toEqual({ values: [], prints: ["N ?", "E ?"] });
  });

  it.each(["floor_plan", "ceiling_plan"])("tied to nothing on a %s, reads its own point", (viewId) => {
    expect(read(viewId, spot()).values).toEqual([2000, 3000]);
  });
});
