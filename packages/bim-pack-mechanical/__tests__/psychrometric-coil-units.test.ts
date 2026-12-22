// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */

import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { renderPsychrometricCoilTable } from "../src/blocks/thermal-loads-table";

function designDay(): ModelState {
  const empty: ModelState = { modelId: "coil", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = withUpgradePolicy(() => true, () => executeCommand(empty, {
    type: "set_site_location",
    location: { latitudeDeg: 37.54, longitudeDeg: -77.436, elevationMm: 50000, timeZoneOffsetHours: -5, label: "Richmond" },
    designConditions: [
      { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 },
      { id: "doas", label: "DOAS", season: "summer", basis: "peak_enthalpy", dryBulbC: 32.2, enthalpyKJPerKg: 92, month: 7, day: 21 },
    ],
  }));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function render(model: ModelState, unitSystem: "metric" | "imperial") {
  return renderPsychrometricCoilTable({ elements: model.elements, settings: { ...model.settings, unitSystem } });
}

function served(values: Record<string, number>): ModelState {
  let model = designDay();
  const levelId = asElementId("L1"), spaceId = asElementId("room"), id = asElementId("unit");
  const run = (command: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  run({ type: "create_level", levelId, name: "Level 1", elevationMm: 0 });
  run({ type: "create_space", spaces: [{
    spaceId, levelId, number: "101", name: "Studio", ceilingHeightMm: 3000,
    outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }],
  }] });
  run({ type: "create_load", loads: [{
    id: asElementId("air"), anchor: { kind: "space", id: spaceId }, basis: "lump",
    values: { custom: [{ name: "hvac.supply_airflow", value: 2000, unit: "cfm", add: "sum" }] },
  }] });
  const unit: BimElement = {
    id, kind: "part", version: 1, authoredRev: {}, typeId: asElementId("rtu-type"), levelId,
    position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "RTU-1", values,
  };
  const zone: BimElement = { id: asElementId("zone"), kind: "zone", version: 1, authoredRev: {}, name: "Zone", purpose: "thermal", spaceIds: [spaceId], servedBy: id };
  return { ...model, elements: { ...model.elements, [id]: unit, [zone.id]: zone } };
}

it("prints site states alone without inventing a mixing scenario", () => {
  const block = render(designDay(), "imperial");
  expect(block.text).toContain("Summer");
  expect(block.text).toContain("Coil Total Load | —");
  expect(block.text).not.toMatch(/MA→LA|Mixed Air|2,000 CFM|DOAS alternate|PASS:|FAIL:/);
});

it("uses the SI state datum, dry-air mass flow and SI loads while leaving imperial coil values intact", () => {
  const model = served({ supply_cfm: 2000, outdoor_cfm: 400 });
  const ip = render(model, "imperial");
  const si = render(model, "metric");
  expect(renderPsychrometricCoilTable({ elements: model.elements })).toEqual(ip);
  expect(si.dependsOn).toEqual(ip.dependsOn);
  expect(si.unresolved).toEqual(ip.unresolved);
  expect(ip.text).toContain("DB (°F) | WB (°F) | DP (°F) | W (gr/lb) | h (Btu/lb)");
  expect(ip.text).toContain("75°F / 50% RH assumed");
  expect(ip.text).toContain("MA→LA @ 2,000 CFM");
  expect(ip.text).toContain("tons (1.08→");
  expect(si.text).toContain("DB (°C) | WB (°C) | DP (°C) | W (g/kg) | h (kJ/kg)");
  expect(si.text).toContain("ASHRAE SI datum at 0 °C");
  // A direct conversion of the 0 °F datum would give ~110 kJ/kg instead of the authored 92.
  expect(si.text).toMatch(/^OA — Peak Enthalpy \(DOAS\) \| DOAS \| 32\.2 .* \| 92\.0$/m);
  expect(si.text).toContain("23.9°C / 50% RH assumed");
  expect(si.text).toContain("MA→LA @ 944 L/s");
  expect(si.text).toContain("189 L/s OA");
  expect(si.text).toMatch(/Condensate [\d.]+ kg\/h/);
  expect(si.text).not.toMatch(/°F|gr\/lb|Btu|CFM|tons?|lb\/h/);
  const total = si.text.match(/^Coil Total Load \| ([\d.]+) \| kW \| ([\d.]+) kg\/s × ([\d.]+) kJ\/kg$/m);
  expect(total).not.toBeNull();
  const kw = Number(total?.[1]);
  expect(Math.abs(kw - Number(total?.[2]) * Number(total?.[3]))).toBeLessThan(0.025);
  const btuh = ip.text.match(/^Coil Total Load \| ([\d,]+) \| Btu\/h/m)?.[1];
  expect(kw).toBeCloseTo(Number(btuh?.replaceAll(",", "")) * 0.000293071, 1);
});

it.each([1, 10])("never turns a mixed-air illustration into a verdict on a %i-ton unit", (cooling_tons) => {
  const model = served({ cooling_tons, outdoor_cfm: 400, supply_cfm: 2000 });
  for (const system of ["metric", "imperial"] as const) {
    const { text } = render(model, system);
    expect(text).toContain("HYPOTHETICAL COIL");
    expect(text).toContain("Do not add to coil");
    expect(text).not.toMatch(/PASS:|FAIL:|MEETS|EXCEEDS|reserve|Capacity Check/);
  }
});

it("holds absent or impossible schedules without assuming a fraction, minimum, maximum or clipped OA", () => {
  const cases: Record<string, number>[] = [
    { supply_cfm: 2000, min_oa_cfm: 400 },
    { max_cfm: 2000, outdoor_cfm: 400 },
    { supply_cfm: 2000, outdoor_cfm: -1 },
    { supply_cfm: 2000, outdoor_cfm: 400, min_oa_cfm: 600 },
    { supply_cfm: 1000, outdoor_cfm: 1500 },
    { supply_cfm: 3000, outdoor_cfm: 2500 },
  ];
  for (const values of cases) {
    const block = render(served(values), "imperial");
    expect(block.unresolved).toContain("hvac_loads.supply_airflow");
    expect(block.text).toContain("Verify scheduled supply and outdoor air");
    expect(block.text).not.toMatch(/DOAS alternate|Mixed Air|MA→LA/);
  }
});

it("accepts an explicit zero outdoor air scenario with no implied DOAS", () => {
  const { text } = render(served({ supply_cfm: 2000, oa_cfm: 0 }), "imperial");
  expect(text).toContain("0% OA (0 CFM) / 100% RA");
  expect(text).not.toContain("DOAS alternate");
});
