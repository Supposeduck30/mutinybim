/**
 * @jest-environment node
 *
 * What keeping an imported file's property and quantity sets costs in the stored model. A file the way design tools
 * commonly write one: many walls of one type, the type carrying large property sets, each wall a few of its own and
 * its base quantities. Measured as the JSON of the landed records, with the kept sets and without them.
 * Synthetic STEP only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { canonicalJson, landImport, type BimElement } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const WALLS = 40;
const TYPE_PROPERTIES = 40;

function typedWalls(): string {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const walls = Array.from({ length: WALLS }, (_, i) => f.wall("Level 1", `Wall ${i + 1}`, [0, i * 1000], 4000, 200, 3000));
  const type = f.type("IFCWALLTYPE", "Basic Wall: Block 200", walls, "STANDARD");
  const single = (name: string, value: string) => `#${f.add("IFCPROPERTYSINGLEVALUE", `'${name}',$,${value},$`)}`;
  const typeSets = ["PSet_Revit_Type_Construction", "PSet_Revit_Type_Identity Data"].map((setName, s) => {
    const props = Array.from({ length: TYPE_PROPERTIES / 2 }, (_, i) => single(`Type property ${s * 100 + i}`, `IFCLABEL('Type value ${i} of ${setName}')`));
    return f.add("IFCPROPERTYSET", `${f.guid()},$,'${setName}',$,(${props.join(",")})`);
  });
  for (const [i, wall] of walls.entries()) {
    const own = f.add("IFCPROPERTYSET", `${f.guid()},$,'Pset_WallCommon',$,(${single("Reference", "IFCIDENTIFIER('Block 200')")},${single("IsExternal", "IFCBOOLEAN(.F.)")},${single("FireRating", "IFCLABEL('1 HR')")})`);
    const quantities = [
      f.add("IFCQUANTITYLENGTH", "'Length',$,$,4000.,$"),
      f.add("IFCQUANTITYLENGTH", "'Width',$,$,200.,$"),
      f.add("IFCQUANTITYLENGTH", "'Height',$,$,3000.,$"),
      f.add("IFCQUANTITYAREA", `'NetSideArea',$,$,${12 - i * 0.01},$`),
      f.add("IFCQUANTITYVOLUME", `'NetVolume',$,$,${2.4 - i * 0.002},$`),
    ];
    const qto = f.add("IFCELEMENTQUANTITY", `${f.guid()},$,'Qto_WallBaseQuantities',$,$,(${quantities.map((q) => `#${q}`).join(",")})`);
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${own}`);
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${wall}),#${qto}`);
  }
  return f.text().replace(new RegExp(`#${type}=IFCWALLTYPE\\(('[^']*'),\\$,('[^']*'),\\$,\\$,\\$,`), `#${type}=IFCWALLTYPE($1,$,$2,$,$,(${typeSets.map((s) => `#${s}`).join(",")}),`);
}

/** The record without the kept sets: what the model stored before it kept them. */
function withoutKept(el: BimElement): unknown {
  if (!("provenance" in el) || !el.provenance) return el;
  const { ifcSets: _sets, ifcSetsOf: _stamp, ...provenance } = el.provenance;
  return { ...el, provenance };
}

it("measures how much heavier the stored records are with the kept sets", () => {
  const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Size", disciplines: ["architecture"] };
  const landed = landImport(opts.model, importIfc(typedWalls(), opts).records);
  expect(landed.dropped).toEqual([]);
  const imported = Object.values(landed.model.elements).filter((el) => !opts.model.elements[el.id]);
  expect(imported.filter((el) => el.kind === "wall")).toHaveLength(WALLS);
  const bytes = (records: readonly unknown[]) => canonicalJson(records).length;
  const kept = bytes(imported);
  const plain = bytes(imported.map(withoutKept));
  const factor = kept / plain;
  // Stated in the PR as the cost of keeping the sets: each wall carries a copy of its type's sets.
  console.log(`kept sets: ${plain} → ${kept} bytes, ${factor.toFixed(1)}×`);
  expect(factor).toBeGreaterThan(1);
});
