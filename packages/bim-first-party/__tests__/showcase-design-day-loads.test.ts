/**
 * @jest-environment node
 *
 * Sheet M-301: the loads and airflows of the rooms RTU-1 serves are the
 * design-day calculation's own output for the model, saved the way any run
 * saves them, and room airflow leaves the outdoor air's load on the coil.
 */
import { elementsOfKind, renderFieldBlock } from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces, savedAirflowBasis, savedAirflowIsOutOfDate } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_LOAD_ROOMS } from "../src/seed/showcase-design-day-loads";

describe("Showcase M-301: design-day loads worked from the model", () => {
  const model = createShowcaseDemoModel("showcase-design-day-loads");
  const saved = elementsOfKind(model.elements, "load_point").filter((lp) => lp.id.startsWith("lp-thermal-"));
  const block = (id: string): string => {
    const item = model.elements[id];
    if (item?.kind !== "drawing_item" || !item.block) throw new Error(`Missing ${id}`);
    return renderFieldBlock(model, item.block).text;
  };

  it("saves each room's calculated airflow with how it was sized", () => {
    const solved = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set(SHOWCASE_LOAD_ROOMS) }).spaces;
    expect(saved).toHaveLength(SHOWCASE_LOAD_ROOMS.length);
    for (const room of solved) {
      const lp = saved.find((l) => l.anchor?.kind === "space" && l.anchor.id === room.spaceId);
      if (!lp) throw new Error(`no saved load for ${room.spaceId}`);
      expect(lp.values.cfm).toBeCloseTo(convert(room.supplyAirflowM3PerS, "m3/s", "cfm"), 1);
      expect(savedAirflowIsOutOfDate(lp)).toBe(false);
      expect(savedAirflowBasis(lp)?.coolingSupplyDeltaTC).toBeCloseTo(11.1, 5);
    }
  });

  it("prints what the airflow assumes and no out-of-date mark", () => {
    const loads = block("blk-m301-loads");
    expect(loads).toContain("Assumes supply air 20 °F below the room in cooling and 34 °F above it in heating");
    expect(loads).not.toContain("out of date");
    expect(block("blk-m301-psych")).not.toContain("out of date");
    const note = model.elements["note-m301-basis"];
    if (note?.kind !== "drawing_item") throw new Error("Missing the M-301 basis note");
    expect(JSON.stringify(note.note?.paragraphs)).toMatch(/201 CONFERENCE COOLING AIRFLOW: ROOM SENSIBLE [\d,]+ BTU\/H ÷ \(1\.05 × 20°F\) = \d+ CFM WITH 55°F SUPPLY AIR, OR \d+ CFM WITH 60°F/);
  });

  it("gives RTU-1 a size that carries its rooms' own peak hour, not the sum of the room peaks", () => {
    const coil = block("blk-m301-psych");
    expect(coil).toMatch(/^PASS: RTU-1 [\d.]+ tons rated >= [\d.]+ tons at its own peak hour/m);
    expect(coil).not.toMatch(/FAIL|CAN'T CHECK/);
    const peak = Number(coil.match(/^Coil Total Load \| ([\d,]+)/m)?.[1]?.replaceAll(",", ""));
    const solved = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set(SHOWCASE_LOAD_ROOMS) }).spaces;
    const rooms = solved.reduce((sum, r) => sum + convert(r.coolingTotalW ?? 0, "W", "Btu/h"), 0);
    expect(peak).toBeGreaterThan(50_000);
    expect(peak).toBeLessThan(rooms);
    expect(block("blk-m301-loads")).toContain("SUM OF ROOM PEAKS");
  });
});
