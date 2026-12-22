// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-309: the ceiling space over rooms 102 and 103 is RTU-1's return plenum.
 * It is under Level 2 rooms, so its top is their floors as its bottom is the
 * two rooms' ceilings, and it is no room in the load tables.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces, extractThermalEnvelopeAndAssumptions } from "@permitzip/bim-pack-thermal";
import { createShowcaseDemoModel } from "../src/seed";
import { RETURN_PLENUM_SHEET, RETURN_PLENUM_SPACE, returnPlenumStudy } from "../src/seed/showcase-return-plenum";

describe("Showcase M-309 ceiling return plenum", () => {
  const model = createShowcaseDemoModel("showcase-return-plenum");
  const study = returnPlenumStudy(model);

  it("returns rooms 102 and 103 through the plenum and the unit's other rooms straight to it", () => {
    expect(study.airLoopName).toBe("RTU_RTU-1");
    expect(study.rooms.filter((r) => r.through === "plenum").map((r) => r.label.slice(0, 3))).toEqual(["102", "103"]);
    expect(study.rooms.length).toBeGreaterThan(2);
  });

  it("has the rooms' ceilings under it, the upper rooms' floors over it, and faces outdoors only over outside walls", () => {
    const facing = (side: string): string[] => study.sides.filter((s) => s.side === side).map((s) => s.faces.slice(0, 3));
    expect(facing("Floor").sort()).toEqual(["102", "103"]);
    expect(facing("Top").sort()).toEqual(["202", "203"]);
    expect(facing("Roof")).toEqual([]);
    expect(facing("Wall").sort()).toEqual(["Cei", "Cei", "Cei", "Out", "Out", "Out"]);
    expect(new Set(study.sides.filter((s) => s.faces === "Ceiling space beyond").map((s) => s.boundary))).toEqual(new Set(["Adiabatic"]));
  });

  it("is no room in the envelope's assumptions, and adds no floor area", () => {
    const envelope = extractThermalEnvelopeAndAssumptions(model);
    expect(envelope.spaceAssumptions.map((r) => r.spaceId)).not.toContain(RETURN_PLENUM_SPACE);
    expect(envelope.spaceAssumptions.reduce((sum, r) => sum + r.areaM2, 0)).toBeCloseTo(envelope.totals.conditionedFloorM2, 0);
    expect(evaluateAnalyticalDesignDaySpaces({ model }).spaces.map((s) => s.spaceId)).not.toContain(RETURN_PLENUM_SPACE);
  });

  it("prints on the sheet and fits it", () => {
    const text = sceneToSvg(buildSheetSceneFor(model, RETURN_PLENUM_SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/[\u00a0\s]+/g, " ").toLowerCase();
    for (const words of ["through pl-1", "straight to the unit", "adiabatic", "needs licensed review"]) expect(text).toContain(words);
    expect(sheetProof(model, RETURN_PLENUM_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
