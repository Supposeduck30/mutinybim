// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The load assumptions sheet prints what the solvers used: the same outdoor
 * air, the same assumed site, and the engine that produced the saved loads.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, SITE_ID, type LoadPointElement, type ModelState } from "@permitzip/bim-kernel";
import { renderLoadAssumptionsTable } from "@permitzip/bim-pack-mechanical";
import { extractThermalEnvelopeAndAssumptions, thermalSpaceUseRates } from "../src";

const whole = { kind: "model" } as const;
const model = createShowcaseDemoModel("load-basis");

const withSavedLoads = (refs: readonly string[]): ModelState => {
  const rest = Object.fromEntries(Object.entries(model.elements).filter(([, e]) => e.kind !== "load_point"));
  const spaces = Object.values(model.elements).filter((e) => e.kind === "space").slice(0, refs.length);
  const loads = refs.map((ref, i): [string, LoadPointElement] => {
    const id = asElementId(`lp:thermal:${i}`);
    return [id, { kind: "load_point", id, mark: `TH-${i}`, basis: "calc", service: "heat_gain", source: { kind: "calc", ref }, anchor: { kind: "space", id: spaces[i]!.id }, values: { cfm: 100 } } as unknown as LoadPointElement];
  });
  return { ...model, elements: { ...rest, ...Object.fromEntries(loads) } } as ModelState;
};

describe("load assumptions match the solve", () => {
  it("reports the outdoor air written into the solver input, with its source", () => {
    const report = extractThermalEnvelopeAndAssumptions(model);
    expect(report.spaceAssumptions.length).toBeGreaterThan(0);
    for (const row of report.spaceAssumptions) {
      const solved = report.compiled.designOutdoorAir.get(row.spaceId)!;
      expect(row.oaSource).toBe(solved.source);
      // 1 m3/s = 2118.88 cfm; the report rounds to 0.1 cfm.
      expect(row.totalOaCfm).toBeCloseTo(solved.m3PerS * 2118.88, 0);
    }
    const governed = report.spaceAssumptions.filter((row) => row.oaSource === "ventilation_calc");
    expect(governed.length).toBeGreaterThan(0);
    expect(governed.every((row) => row.oaStandardLabel)).toBe(true);
    const text = renderLoadAssumptionsTable(model, whole).text;
    expect(text).toContain("[Vent]");
    expect(text).toContain("[Vent]=Ventilation calculation");
  });

  it("prints the coordinates the solvers assume when the site has none, and says so", () => {
    const site = model.elements[SITE_ID as never] as unknown as Record<string, unknown>;
    const { location: _location, ...unplaced } = site;
    const nowhere = { ...model, elements: { ...model.elements, [SITE_ID]: unplaced } } as unknown as ModelState;
    const report = extractThermalEnvelopeAndAssumptions(nowhere);
    const doc = report.compiled.epJson as Record<string, Record<string, Record<string, unknown>>>;
    const solved = Object.values(doc["Site:Location"]!)[0]!;
    expect(report.simulationBasis.locationAssumed).toBe(true);
    expect(report.simulationBasis.latitudeDeg).toBeCloseTo(solved.latitude as number, 3);
    expect(report.simulationBasis.longitudeDeg).toBeCloseTo(solved.longitude as number, 3);
    expect(renderLoadAssumptionsTable(nowhere, whole).text).toContain("ASSUMED: the site has no location");
    expect(renderLoadAssumptionsTable(model, whole).text).not.toContain("ASSUMED: the site has no location");
  });

  it.each([
    [["thermal:energyplus_native:a", "thermal:energyplus_native:b"], "energyplus_native", /^EnergyPlus/],
    [["thermal:ashrae_design_day_reference:a"], "ashrae_design_day_reference", /^Design-day reference, instant gains/],
    [["thermal:ashrae_design_day_reference:a", "thermal:energyplus_native:b"], "mixed", /^Mixed engines: .*EnergyPlus.* \(1\).*Design-day reference.* \(1\)/],
    // The loads panel used to save EnergyPlus and preview results alike under this source.
    [["thermal-loads:summer"], "unknown", /^Engine not recorded/],
    [["thermal:energyplus_native:a", "thermal-loads:summer"], "mixed", /engine not recorded \(1\)/i],
  ])("names the engine of every saved load: %j", (refs, mode, label) => {
    const { solverProvenance } = extractThermalEnvelopeAndAssumptions(withSavedLoads(refs)).simulationBasis;
    expect(solverProvenance.mode).toBe(mode);
    expect(solverProvenance.label).toMatch(label);
    expect(solverProvenance.loadPointCount).toBe(refs.length);
  });

  it("does not present built-in defaults as code values", () => {
    const text = renderLoadAssumptionsTable(model, whole).text;
    expect(text).toContain("[Def]=MutinyBIM default, confirm");
    expect(text).not.toContain("[Def]=ASHRAE");
    // 0.64 W/ft2 is the whole-building office value (Table 9.5.1), not an open-plan room value (Table 9.6.1).
    expect(thermalSpaceUseRates("office_space")?.lpdCite).toContain("Table 9.5.1");
  });
});
