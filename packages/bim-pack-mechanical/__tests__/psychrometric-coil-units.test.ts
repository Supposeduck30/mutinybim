// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */

import {
  asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy,
  type BimElement, type Command, type ModelState, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { renderPsychrometricCoilTable } from "../src/blocks/thermal-loads-table";
import { unitCoolingLoad, unitsServingSpaces } from "../src/calc/unit-cooling";

const WHEEL: PartTypeDefinition["sections"] = [
  { id: "wheel", name: "Wheel", role: "heat_recovery", params: { sensible_effectiveness: 0.72, latent_effectiveness: 0.65 } },
  { id: "fan", name: "Fan", role: "fan", params: { fan_pressure_rise_pa: 250, fan_total_efficiency: 0.5 } },
];

interface Unit { readonly tons?: number; readonly netBtuh?: number; readonly sections?: PartTypeDefinition["sections"] }

/** Two rooms on RTU-1 and a third no unit serves. Rooms named in `loads` have a cooling load saved by the design-day calculation. */
function building(unit: Unit = {}, loads: readonly string[] = ["sp-a", "sp-b"]): ModelState {
  let model: ModelState = { modelId: "coil", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command): void => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  const L1 = asElementId("L1");
  const rect = (x: number) => [{ x, y: 0 }, { x: x + 8000, y: 0 }, { x: x + 8000, y: 8000 }, { x, y: 8000 }];
  run({ type: "create_level", levelId: L1, name: "Level 1", elevationMm: 0 });
  run({
    type: "set_site_location",
    location: { latitudeDeg: 37.54, longitudeDeg: -77.436, elevationMm: 50_000, timeZoneOffsetHours: -5, label: "Richmond" },
    designConditions: [
      { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 },
      { id: "doas", label: "DOAS", season: "summer", basis: "peak_enthalpy", dryBulbC: 32, enthalpyKJPerKg: 80.2, month: 7, day: 21 },
    ],
  });
  run({
    type: "create_space",
    spaces: ["a", "b", "c"].map((id, i) => ({ spaceId: asElementId(`sp-${id}`), levelId: L1, number: `10${i + 1}`, name: `Room ${id.toUpperCase()}`, ceilingHeightMm: 3000, outline: rect(i * 10_000) })),
  });
  const partType: PartTypeDefinition = {
    familyName: "Rooftop unit", typeName: "RTU", category: "mechanical_equipment",
    typeParams: [
      { name: "supply_cfm", label: "Supply airflow", kind: "number", unit: "cfm" },
      { name: "outdoor_cfm", label: "Outdoor airflow", kind: "number", unit: "cfm" },
      { name: "cooling_tons", label: "Nominal tons", kind: "number", unit: "none" },
      { name: "cooling_capacity_btuh", label: "Net capacity", kind: "number", unit: "btuh" },
    ],
    typeValues: { supply_cfm: 2000, outdoor_cfm: 400, ...(unit.tons ? { cooling_tons: unit.tons } : {}), ...(unit.netBtuh ? { cooling_capacity_btuh: unit.netBtuh } : {}) },
    instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000] }], connectors: [],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000] }], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
    ...(unit.sections ? { sections: unit.sections } : {}),
  };
  run({ type: "place_part", partId: asElementId("rtu"), typeId: asElementId("test:rtu@1"), levelId: L1, position: { x: 0, y: 20_000 }, mark: "RTU-1", partType });
  run({ type: "create_zone", zoneId: asElementId("z"), name: "East and west", purpose: "thermal", spaceIds: [asElementId("sp-a"), asElementId("sp-b")], servedBy: asElementId("rtu") });
  if (loads.length > 0) {
    run({
      type: "create_load",
      loads: loads.map((id) => ({
        id: asElementId(`lp-${id}`), anchor: { kind: "space", id: asElementId(id) }, basis: "calc", source: { kind: "calc", ref: "thermal:energyplus_analytical:t" },
        values: { cfm: 500, custom: [
          { name: "hvac.cooling_sensible", value: 3000, unit: "W", add: "sum" },
          { name: "hvac.cooling_latent", value: 500, unit: "W", add: "sum" },
          { name: "hvac.cooling_total", value: 3500, unit: "W", add: "sum" },
        ] },
      })),
    });
  }
  return model;
}

const render = (model: ModelState, unitSystem: "metric" | "imperial" = "imperial") =>
  renderPsychrometricCoilTable({ elements: model.elements, settings: { ...model.settings, unitSystem } });
const load = (model: ModelState) => {
  const served = unitsServingSpaces(model.elements, new Set(["sp-a", "sp-b"]))[0];
  if (!served) throw new Error("RTU-1 serves two rooms");
  const result = unitCoolingLoad(model.elements, { served, spaces: evaluateAnalyticalDesignDaySpaces({ model }).spaces, multiZone: null });
  if (!result) throw new Error("RTU-1 has worked rooms");
  return result;
};

it("prints a state per site condition and no coil load when no unit serves a room", () => {
  const { elements } = building();
  const none = render({ ...building(), elements: Object.fromEntries(Object.entries(elements).filter(([, el]: [string, BimElement]) => el.kind !== "zone")) });
  expect(none.text).toContain("DB (°F) | WB (°F) | DP (°F) | W (gr/lb) | h (Btu/lb)");
  expect(none.text).not.toContain("Coil Total Load");
  expect(none.text).toContain("CAN'T CHECK: no unit serves");
  expect(none.unresolved).toContain("hvac_unit");
});

it("uses the SI state datum and SI loads, with the same load in either system", () => {
  const model = building({ tons: 10 });
  const ip = render(model).text;
  const si = render(model, "metric").text;
  // A direct conversion of the 0 °F datum would give about 98 kJ/kg instead of the authored 80.2.
  expect(si).toMatch(/^OA — Peak Enthalpy \(DOAS\) \| DOAS \| 32\.0 .* \| 80\.2$/m);
  expect(si).toContain("ASHRAE SI datum at 0 °C");
  expect(si).toContain("23.9°C / 50% RH Design");
  expect(si).toContain("189 L/s");
  expect(si).not.toMatch(/°F|gr\/lb|Btu|CFM|tons?\b|lb\/h/);
  const kw = Number(si.match(/^Coil Total Load \| ([\d.]+) \| kW/m)?.[1]);
  const btuh = Number(ip.match(/^Coil Total Load \| ([\d,]+) \| Btu\/h/m)?.[1]?.replaceAll(",", ""));
  expect(kw).toBeCloseTo(convert(btuh, "Btu/h", "W") / 1000, 1);
});

it.each([[10, "PASS"], [1, "FAIL"]] as const)("checks a %i-ton unit against its own peak hour, in either system", (tons, verdict) => {
  const model = building({ tons });
  expect(render(model).text).toContain(`${verdict}: RTU-1 ${tons}.00 tons rated`);
  expect(render(model, "metric").text).toContain(`${verdict}: RTU-1 ${tons === 10 ? "35.17" : "3.52"} kW rated`);
});

it("does not check a unit until every room on it has a cooling load", () => {
  const partial = render(building({ tons: 1 }, ["sp-a"]));
  expect(partial.text).toContain("CAN'T CHECK: the capacity of RTU-1: not every room served has a cooling load");
  expect(partial.text).not.toMatch(/tons rated/);
  expect(partial.unresolved).toContain("hvac_loads");
});

it("names a loaded room that no unit serves", () => {
  expect(render(building({ tons: 10 }, ["sp-a", "sp-b", "sp-c"])).text).toMatch(/CAN'T CHECK: no unit serves .*103/);
});

it("prefers the net rating, with the unit's own fan heat put back on it", () => {
  const { ratedW, ratedFrom, peak } = load(building({ tons: 6, netBtuh: 70_000, sections: WHEEL }));
  expect(ratedFrom).toBe("net_rating");
  // 2,000 cfm = 0.9439 m³/s × 250 Pa ÷ 0.5 = 472 W. 70,000 Btu/h = 20,515 W.
  expect(peak.fanHeatW).toBeCloseTo(472, 0);
  expect(ratedW).toBeCloseTo(20_515 + 472, 0);
  expect(load(building({ tons: 6 })).ratedW).toBeCloseTo(6 * 3516.85, 0);
  expect(load(building()).ratedW).toBeNull();
});

it("reads the recovery wheel and the fan from the unit's sections", () => {
  const plain = load(building({ sections: WHEEL?.slice(1) }));
  const wheel = load(building({ sections: WHEEL }));
  expect(plain.recovery).toBeNull();
  expect(wheel.recovery).toEqual({ sensible: 0.72, latent: 0.65 });
  expect(wheel.fanAssumed).toBe(false);
  expect(wheel.peak.totalW).toBeLessThan(plain.peak.totalW);
  expect(load(building()).fanAssumed).toBe(true);
  expect(render(building({ tons: 10, sections: WHEEL })).text).toContain("(65% recovered)");
});
