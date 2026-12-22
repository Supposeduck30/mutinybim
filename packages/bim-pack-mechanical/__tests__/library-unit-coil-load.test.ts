// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A rooftop unit placed from the library has a coil load as shipped. The only
 * thing left to say is where its return air comes from: a duct to grilles, or
 * the rooms and ceiling plenum it is open to.
 */
import {
  asElementId, asRevision, builtinPartType, builtinPartTypes, DEFAULT_SETTINGS, executeCommand, resolveConnectors, withUpgradePolicy,
  type Command, type ModelState, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces } from "@permitzip/bim-pack-thermal";
import { evaluateUnitCoolingLoad, unitsServingSpaces, type UnitCoolingCheck } from "../src/calc/unit-cooling";

const id = asElementId;
const ROOF = id("roof");
const OPEN_TO_PLENUM: Command = { type: "set_parameters", id: "rtu", scope: "instance", connectorDispositions: { return: { status: "open_as_designed", reason: "Open to the ceiling plenum" } } };

function definitionOf(typeId: string): PartTypeDefinition {
  const entry = builtinPartType(typeId);
  if (!entry) throw new Error(`${typeId} is not in the library`);
  return entry.definition;
}

/** One 8 m x 8 m room below a rooftop unit. */
function building(partType: PartTypeDefinition, more: readonly Command[] = []): ModelState {
  let model: ModelState = { modelId: "unit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: id("L1"), name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: ROOF, name: "Roof", elevationMm: 4000 },
    {
      type: "set_site_location",
      location: { latitudeDeg: 37.5, longitudeDeg: -77.4, elevationMm: 0, timeZoneOffsetHours: -5, label: "Sample town" },
      designConditions: [{ id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 }],
    },
    { type: "create_space", spaces: [{ spaceId: id("sp"), levelId: id("L1"), number: "101", name: "Room", ceilingHeightMm: 3000, outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }] }] },
    { type: "place_part", partId: id("rtu"), typeId: id("test:rtu@1"), levelId: ROOF, position: { x: 0, y: 0 }, mark: "RTU-1", partType },
    { type: "create_zone", zoneId: id("z"), name: "Zone", purpose: "thermal", spaceIds: [id("sp")], servedBy: id("rtu") },
    ...more,
  ];
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    model = result.model;
  }
  return model;
}

function check(model: ModelState): UnitCoolingCheck {
  const served = unitsServingSpaces(model.elements, new Set(["sp"]))[0];
  if (!served) throw new Error("RTU-1 serves the room");
  return evaluateUnitCoolingLoad(model.elements, { served, spaces: evaluateAnalyticalDesignDaySpaces({ model }).spaces, multiZone: null });
}

const rooftopUnits = builtinPartTypes().filter((t) => t.id.startsWith("builtin:rtu-5-ton"));

it("offers the generic rooftop unit and its two products", () => {
  expect(rooftopUnits.map((t) => t.id).sort()).toEqual([
    "builtin:rtu-5-ton-carrier-48fcda06-5-ton-gas-heat@2",
    "builtin:rtu-5-ton-carrier-50fc-a06-5-ton-cooling-only@2",
    "builtin:rtu-5-ton@3",
  ]);
});

describe.each(rooftopUnits.map((t) => t.id))("%s", (typeId) => {
  const definition = definitionOf(typeId);

  it("returns the supply less the outdoor air", () => {
    const flow = (values?: Record<string, number>) => Object.fromEntries(resolveConnectors({ ...definition, typeValues: { ...definition.typeValues, ...values } }).map((c) => [c.id, c.flow]));
    expect(flow()).toMatchObject({ supply: 2000, outdoor_air: 400, return: 1600 });
    expect(flow({ supply_cfm: 1750, outdoor_cfm: 350 })).toMatchObject({ supply: 1750, outdoor_air: 350, return: 1400 });
  });

  it("asks where the return air comes from, then has a coil load once it is open to the plenum", () => {
    const placed = check(building(definition));
    expect(placed.reason).toBe("Connect the return duct, or mark the return port as open if it takes air from the rooms or the ceiling plenum.");
    expect(placed.roomPeak?.totalW).toBeGreaterThan(0);

    const open = check(building(definition, [OPEN_TO_PLENUM]));
    expect(open.reason).toBeNull();
    expect(open.load).toMatchObject({ supplyCfm: 2000, outdoorAirCfm: 400 });
    expect(open.load?.peak.totalW).toBeGreaterThan(open.roomPeak?.totalW ?? Infinity);
  });

  it("has the same coil load with the return ducted to a grille", () => {
    const outlet = resolveConnectors(definition).find((c) => c.id === "return");
    const ducted = check(building(definition, [
      { type: "place_part", partId: id("rg"), typeId: id("test:grille@1"), levelId: id("L1"), position: { x: 4000, y: 0 }, mark: "RG-1", partType: definitionOf("builtin:return-grille-24@1") },
      {
        type: "route_run", idPrefix: "ra", levelId: id("L1"), domain: "duct", size: { shape: "rect", width: outlet?.width ?? 600, height: outlet?.height ?? 300 }, elevationMm: 2000, insulation: null,
        system: { id: id("sys-ra"), kind: "return_air", name: "Return" }, from: { kind: "part", partId: id("rtu"), connectorId: "return" }, points: [], to: { kind: "part", partId: id("rg"), connectorId: "neck" },
      },
    ]));
    expect(ducted.reason).toBeNull();
    expect(ducted.load?.peak.totalW).toBeCloseTo(check(building(definition, [OPEN_TO_PLENUM])).load?.peak.totalW ?? 0, 6);
  });
});

it("takes a type whose return is always open to the plenum, and refuses a capped one", () => {
  const definition = definitionOf("builtin:rtu-5-ton@3");
  const withReturn = (patch: object): PartTypeDefinition => ({ ...definition, connectors: definition.connectors.map((c) => (c.id === "return" ? { ...c, ...patch } : c)) });
  const plenum = withReturn({ openAsDesigned: true, endType: "mechanical.plenum" });
  expect(check(building(plenum)).reason).toBeNull();
  const capped: Command = { type: "set_parameters", id: "rtu", scope: "instance", connectorDispositions: { return: { status: "capped" } } };
  expect(check(building(plenum, [capped])).load).toBeNull();
  // A capped intake brings in nothing, even where the type is open to the outdoors.
  const noIntake: Command = { type: "set_parameters", id: "rtu", scope: "instance", connectorDispositions: { outdoor_air: { status: "capped" } } };
  expect(check(building(plenum, [noIntake])).reason).toContain("Verify the outdoor air source");
  // Outdoor air is never taken from a plenum.
  const indoors = { ...definition, connectors: definition.connectors.map((c) => (c.id === "outdoor_air" ? { ...c, intake: undefined, openAsDesigned: true, endType: "mechanical.plenum" } : c)) };
  expect(check(building(indoors, [OPEN_TO_PLENUM])).reason).toContain("Verify the outdoor air source");
});

it("says when the return airflow is not the supply less the outdoor air", () => {
  const definition = definitionOf("builtin:rtu-5-ton@3");
  const full = { ...definition, connectors: definition.connectors.map((c) => (c.id === "return" ? { ...c, flow: 2000 } : c)) };
  expect(check(building(full, [OPEN_TO_PLENUM])).reason).toBe("Correct the return airflow. It must be the supply airflow minus the outdoor airflow.");
});

it("keeps the earlier versions for the models that hold them", () => {
  for (const old of ["builtin:rtu-5-ton@1", "builtin:rtu-5-ton@2", "builtin:rtu-5-ton-carrier-48fcda06-5-ton-gas-heat@1", "builtin:rtu-5-ton-carrier-50fc-a06-5-ton-cooling-only@1"]) {
    const definition = definitionOf(old);
    expect(definition.sections).toBeUndefined();
    expect(resolveConnectors(definition).find((c) => c.id === "return")?.flow).toBe(2000);
  }
});
