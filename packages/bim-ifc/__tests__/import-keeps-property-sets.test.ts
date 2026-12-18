/**
 * @jest-environment node
 *
 * An object that converts to a native element keeps every property set and quantity set the file gives it, as the
 * file writes them: single values, lists, ranges, choices from an enumeration, tables, groups of properties
 * (`IfcComplexProperty`) and quantities (`IfcElementQuantity`), its type's sets merged under its own. Before, a
 * converted element kept only the values the model maps onto its fields; every other value, and every list, range,
 * table and quantity, was dropped. The sets come back through a native IFC export and re-import, and a quantity set
 * is no longer written once the element has been edited (it would describe a shape the element no longer has).
 * Synthetic STEP only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, keptSetsCurrent, keptSetsOf, landImport, type BimElement, type IfcKeptSet, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Kept sets", disciplines: ["architecture"] };
const STAMP = "2026-12-18T00:00:00Z";
const PROJECT = { id: "8a0c1d2e-3f40-4a5b-9c6d-7e8f90a1b2c3", name: "Kept sets" };

/** A wall with a type, and on the two every kind of property and quantity IFC has, in millimetres. */
function wallWithEverything(): string {
  const f = IfcText.start();
  // Area and volume units, so the quantities' units are settled by the project.
  f.storey("Level 1", 0);
  const wall = f.wall("Level 1", "Kept wall", [0, 0], 4000, 200, 3000);
  const type = f.type("IFCWALLTYPE", "Block 200", [wall], "STANDARD");
  const add = (entity: string, args: string) => `#${f.add(entity, args)}`;
  const label = (v: string) => `IFCLABEL('${v}')`;
  const length = (v: number) => `IFCLENGTHMEASURE(${v}.)`;
  const enumeration = f.add("IFCPROPERTYENUMERATION", `'PEnum_Finish',(${label("PAINTED")},${label("RAW")},${label("TILED")}),$`);
  const own = [
    add("IFCPROPERTYSINGLEVALUE", `'FireRating',$,${label("2 HR")},$`),
    add("IFCPROPERTYSINGLEVALUE", `'IsExternal',$,IFCBOOLEAN(.T.),$`),
    add("IFCPROPERTYLISTVALUE", `'Finishes',$,(${label("Paint")},${label("Sealer")}),$`),
    add("IFCPROPERTYBOUNDEDVALUE", `'Tolerance',$,${length(5)},${length(-3)},$,$`),
    add("IFCPROPERTYENUMERATEDVALUE", `'Finish',$,(${label("PAINTED")}),#${enumeration}`),
    add("IFCPROPERTYTABLEVALUE", `'AcousticLoss','Loss by band',(IFCFREQUENCYMEASURE(125.),IFCFREQUENCYMEASURE(500.)),(IFCREAL(33.),IFCREAL(41.)),$,$,$,.LINEAR.`),
    add("IFCCOMPLEXPROPERTY", `'Maker',$,'Manufacturer',(${add("IFCPROPERTYSINGLEVALUE", `'Name',$,${label("Acme Block")},$`)},${add("IFCPROPERTYSINGLEVALUE", `'Year',$,IFCINTEGER(2024),$`)})`),
  ];
  const ownSet = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_Survey',$,(${own.join(",")})`);
  const quantities = [
    add("IFCQUANTITYLENGTH", `'Length',$,$,4000.,$`),
    add("IFCQUANTITYAREA", `'NetSideArea',$,$,12.,$`),
    add("IFCQUANTITYVOLUME", `'NetVolume',$,$,2.4,$`),
    add("IFCQUANTITYWEIGHT", `'GrossWeight',$,$,4800.,'by density'`),
    add("IFCQUANTITYCOUNT", `'Blocks',$,$,300,$`),
  ];
  const qto = f.add("IFCELEMENTQUANTITY", `${f.guid()},$,'Qto_WallBaseQuantities',$,$,(${quantities.join(",")})`);
  f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${ownSet}`);
  f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${qto}`);
  // On the type: one set only the type has, and one the wall's own set of that name partly overrides.
  const typeOnly = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_TypeData',$,(${add("IFCPROPERTYSINGLEVALUE", `'Supplier',$,${label("Block Co")},$`)})`);
  const shared = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_Shared',$,(${add("IFCPROPERTYSINGLEVALUE", `'Colour',$,${label("Grey")},$`)},${add("IFCPROPERTYSINGLEVALUE", `'Grade',$,${label("A")},$`)})`);
  const sharedOwn = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_Shared',$,(${add("IFCPROPERTYSINGLEVALUE", `'Colour',$,${label("White")},$`)})`);
  f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${sharedOwn}`);
  // A type's HasPropertySets is its sixth attribute: rewrite the type line with the two sets.
  const text = f.text().replace(new RegExp(`#${type}=IFCWALLTYPE\\(('[^']*'),\\$,'Block 200',\\$,\\$,\\$,`), `#${type}=IFCWALLTYPE($1,$,'Block 200',$,$,(#${typeOnly},#${shared}),`);
  return text;
}

const setNamed = (sets: readonly IfcKeptSet[], name: string): IfcKeptSet | undefined => sets.find((s) => s.name === name);
const prop = (sets: readonly IfcKeptSet[], set: string, name: string) => setNamed(sets, set)?.properties.find((p) => p.name === name)?.value;

function convertedWall(text: string, model: ModelState = hostModel()): BimElement {
  const plan = importIfc(text, { ...opts, model });
  const walls = plan.records.filter((r) => r.kind === "wall");
  expect(walls).toHaveLength(1);
  return walls[0] as BimElement;
}

describe("a converted element keeps the file's property and quantity sets", () => {
  it("keeps every kind of property as the file writes it", () => {
    const sets = keptSetsOf(convertedWall(wallWithEverything()));
    expect(prop(sets, "Pset_Survey", "FireRating")).toEqual({ kind: "single", value: "2 HR", measure: "IFCLABEL" });
    expect(prop(sets, "Pset_Survey", "IsExternal")).toEqual({ kind: "single", value: true, measure: "IFCBOOLEAN" });
    expect(prop(sets, "Pset_Survey", "Finishes")).toEqual({ kind: "list", values: ["Paint", "Sealer"], measure: "IFCLABEL" });
    expect(prop(sets, "Pset_Survey", "Tolerance")).toEqual({ kind: "bounded", lower: -3, upper: 5, measure: "IFCLENGTHMEASURE", unit: "mm" });
    expect(prop(sets, "Pset_Survey", "Finish")).toEqual({ kind: "enumerated", values: ["PAINTED"], measure: "IFCLABEL", enumeration: { name: "PEnum_Finish", choices: ["PAINTED", "RAW", "TILED"] } });
    expect(setNamed(sets, "Pset_Survey")?.properties.find((p) => p.name === "AcousticLoss")).toEqual({
      name: "AcousticLoss",
      description: "Loss by band",
      value: { kind: "table", defining: [125, 500], defined: [33, 41], definingMeasure: { measure: "IFCFREQUENCYMEASURE", unit: "Hz" }, definedMeasure: { measure: "IFCREAL" }, interpolation: "LINEAR" },
    });
    expect(prop(sets, "Pset_Survey", "Maker")).toEqual({
      kind: "complex",
      usage: "Manufacturer",
      properties: [
        { name: "Name", value: { kind: "single", value: "Acme Block", measure: "IFCLABEL" } },
        { name: "Year", value: { kind: "single", value: 2024, measure: "IFCINTEGER" } },
      ],
    });
  });

  it("keeps the quantity set, each quantity in the unit the file settles", () => {
    const qto = setNamed(keptSetsOf(convertedWall(wallWithEverything())), "Qto_WallBaseQuantities");
    expect(qto?.kind).toBe("quantities");
    expect(qto?.properties.map((p) => [p.name, p.value])).toEqual([
      ["Length", { kind: "quantity", quantity: "length", value: 4000, unit: "mm" }],
      ["NetSideArea", { kind: "quantity", quantity: "area", value: 12, unit: "m2" }],
      ["NetVolume", { kind: "quantity", quantity: "volume", value: 2.4, unit: "m3" }],
      ["GrossWeight", { kind: "quantity", quantity: "weight", value: 4800, unit: "kg", formula: "by density" }],
      ["Blocks", { kind: "quantity", quantity: "count", value: 300, unit: "ea" }],
    ]);
  });

  it("keeps the type's sets, the wall's own values over the type's", () => {
    const sets = keptSetsOf(convertedWall(wallWithEverything()));
    expect(prop(sets, "Pset_TypeData", "Supplier")).toEqual({ kind: "single", value: "Block Co", measure: "IFCLABEL" });
    expect(setNamed(sets, "Pset_Shared")?.properties).toEqual([
      { name: "Grade", value: { kind: "single", value: "A", measure: "IFCLABEL" } },
      { name: "Colour", value: { kind: "single", value: "White", measure: "IFCLABEL" } },
    ]);
  });

  it("comes back through a native IFC export and re-import", () => {
    const plan = importIfc(wallWithEverything(), opts);
    const landed = landImport(opts.model, plan.records);
    expect(landed.dropped).toEqual([]);
    const before = keptSetsOf(Object.values(landed.model.elements).find((e) => e.kind === "wall"));
    const exported = exportIfc({ model: landed.model, project: PROJECT, timeStamp: STAMP });
    const again = keptSetsOf(convertedWall(exported.text, hostModel()));
    for (const set of before) {
      const back = again.find((s) => s.name === set.name && s.kind === set.kind);
      expect(back).toBeDefined();
      for (const p of set.properties) expect(back?.properties.find((q) => q.name === p.name)).toEqual(p);
    }
  });

  it("a temperature keeps its unit; a number in a unit whose parts don't make what it says is kept with no unit, and left out of an export", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const wall = f.wall("Level 1", "Units wall", [0, 0], 4000, 200, 3000);
    const celsius = f.add("IFCSIUNIT", "*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.");
    // Labelled a thermal transmittance, but built as W·K/m²: not W/(m²·K).
    const watt = f.add("IFCDERIVEDUNITELEMENT", `#${f.add("IFCSIUNIT", "*,.POWERUNIT.,$,.WATT.")},1`);
    const kelvin = f.add("IFCDERIVEDUNITELEMENT", `#${f.add("IFCSIUNIT", "*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.")},1`);
    const area = f.add("IFCDERIVEDUNITELEMENT", `#${f.add("IFCSIUNIT", "*,.AREAUNIT.,$,.SQUARE_METRE.")},-1`);
    const wrongU = f.add("IFCDERIVEDUNIT", `(#${watt},#${kelvin},#${area}),.THERMALTRANSMITTANCEUNIT.,$`);
    const props = [
      f.add("IFCPROPERTYSINGLEVALUE", `'DesignTemperature',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(21.),#${celsius}`),
      f.add("IFCPROPERTYSINGLEVALUE", `'Transmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(1.47),#${wrongU}`),
    ];
    const set = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_Units',$,(${props.map((p) => `#${p}`).join(",")})`);
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${set}`);
    const plan = importIfc(f.text(), opts);
    const sets = keptSetsOf(plan.records.find((r) => r.kind === "wall"));
    expect(prop(sets, "Pset_Units", "DesignTemperature")).toEqual({ kind: "single", value: 21, measure: "IFCTHERMODYNAMICTEMPERATUREMEASURE", unit: "degC" });
    expect(prop(sets, "Pset_Units", "Transmittance")).toEqual({ kind: "single", value: 1.47, measure: "IFCTHERMALTRANSMITTANCEMEASURE" });
    const landed = landImport(opts.model, plan.records);
    const exported = exportIfc({ model: landed.model, project: PROJECT, timeStamp: STAMP });
    expect(exported.text).not.toContain("'Transmittance'");
    expect(exported.report.warnings.join("\n")).toMatch(/1 value kept from imported files left out: the file didn't say what unit/);
    const again = keptSetsOf(convertedWall(exported.text));
    // Written in the project's kelvin; the same temperature.
    expect(prop(again, "Pset_Units", "DesignTemperature")).toEqual({ kind: "single", value: 294.15, measure: "IFCTHERMODYNAMICTEMPERATUREMEASURE", unit: "K" });
  });

  it("an edited element keeps its sets but no longer writes its quantities", () => {
    const plan = importIfc(wallWithEverything(), opts);
    const landed = landImport(opts.model, plan.records);
    const wall = Object.values(landed.model.elements).find((e) => e.kind === "wall");
    if (wall?.kind !== "wall") throw new Error("no wall");
    expect(keptSetsCurrent(wall)).toBe(true);
    const edited = executeCommand(landed.model, { type: "move_wall", wallId: wall.id, delta: { x: 500, y: 0 } });
    if (!edited.ok) throw new Error(JSON.stringify(edited.error));
    const now = edited.model.elements[wall.id] as BimElement;
    expect(keptSetsCurrent(now)).toBe(false);
    expect(keptSetsOf(now).map((s) => s.name)).toContain("Qto_WallBaseQuantities");
    const exported = exportIfc({ model: edited.model, project: PROJECT, timeStamp: STAMP });
    expect(exported.text).not.toContain("'Qto_WallBaseQuantities'");
    expect(exported.text).toContain("'Pset_Survey'");
    expect(exported.report.warnings.join("\n")).toMatch(/quantity set/);
  });
});
