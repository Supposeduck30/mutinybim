/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase A-1103: a section and a plan created with no crop frame what they
 * draw. The section reaches past the top deck 34'-6" up; the plan of a level
 * with nothing on it frames the grid lines passing through, far from the
 * project's origin.
 *
 * Fails on the previous code: the section stopped at 30 ft, through the top
 * storey, and the plan took a 60 x 60 ft box at the origin with none of the
 * decks' grid in it.
 */
import { buildSheetSceneFor, buildViewScene, isKind, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { DEFAULT_CROP_CENTRE, DEFAULT_CROP_GRIDS, DEFAULT_CROP_GRID_RADIUS_FT, DEFAULT_CROP_PLAN, DEFAULT_CROP_SECTION, DEFAULT_CROP_SHEET, DEFAULT_CROP_TOP_FT } from "../src/seed/showcase-default-crops";

const FT = 304.8;
const model: ModelState = createShowcaseDemoModel("showcase-a1103");

function crop(id: string) {
  const v = model.elements[id];
  if (!v || !isKind(v, "view")) throw new Error(`A-1103 has no ${id}`);
  return { min: v.cropMin, max: v.cropMax };
}

const texts = (id: string) => buildViewScene(model, id).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

it("frames the section from below Level 1 to past the top deck", () => {
  const c = crop(DEFAULT_CROP_SECTION);
  expect(c.min.y).toBeCloseTo(-0.5 * FT, 0);
  expect(c.max.y).toBeCloseTo((DEFAULT_CROP_TOP_FT + 10) * FT, 0);
  // Each grid line the cut crosses prints its head over the top deck.
  expect(texts(DEFAULT_CROP_SECTION)).toEqual(expect.arrayContaining(["R2", "R3", "R4"]));
});

it("frames the plan of an empty level around the grid lines passing through it", () => {
  const plan = model.elements[DEFAULT_CROP_PLAN];
  const level = plan && isKind(plan, "view") ? plan.props?.level : undefined;
  expect(Object.values(model.elements).filter((el) => el.partition?.level === level && el.partition?.zone !== "documents")).toEqual([]);
  const c = crop(DEFAULT_CROP_PLAN);
  const reach = (DEFAULT_CROP_GRID_RADIUS_FT + 10) * FT;
  expect(c.min.x).toBeCloseTo(DEFAULT_CROP_CENTRE.x - reach, 0);
  expect(c.max.y).toBeCloseTo(DEFAULT_CROP_CENTRE.y + reach, 0);
  // Every grid line has a head at both ends, inside the frame.
  const heads = texts(DEFAULT_CROP_PLAN).filter((t) => /^R\d$/.test(t));
  expect(heads).toHaveLength(DEFAULT_CROP_GRIDS.length * 2);
});

it("states both crops as they were saved, with its labels clear", () => {
  // Notes print their spaces as no-break spaces.
  const page = sceneToSvg(buildSheetSceneFor(model, DEFAULT_CROP_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(page).toContain("A-1103");
  expect(page).toContain("44'-6");
  expect(page).toContain("88'-0");
  expect(sheetProof(model, DEFAULT_CROP_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});
