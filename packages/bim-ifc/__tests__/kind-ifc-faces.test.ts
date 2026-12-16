/** @jest-environment node */
import { CLASS_POINT, ELEMENT_KIND_POINT, IFC_RELATION_POINT, type BimElement, type ElementKindItem } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { runPackConformance } from "@permitzip/bim-pack";
import type { IfcRelationEndpoint } from "@permitzip/bim-pack/runtime";
import { danglingReferences, exportIfc, readIfcSource, readStep } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const row: ElementKindItem = {
  kind: "sample.assembly", label: "Sample assembly", nature: "physical",
  ifcPredefinedType: () => ({ entity: "IfcBuildingElementProxy", predefinedType: "USERDEFINED" }),
};

const synthetic = (key: string): IfcRelationEndpoint => ({ synthetic: key });

function pack(kind = row, taggedEndpoints = false, missingSyntheticKey?: string) {
  return definePack({ id: "sample", name: "Sample", version: "1.0.0", kernel: "^1.14.0" }, [
    contribute(ELEMENT_KIND_POINT, [kind]),
    contribute(CLASS_POINT, [{ id: "sample.assembly", label: "Sample assembly", discipline: "general", recognize: { elementKinds: [row.kind] }, ifc: { entity: "IfcBuildingElementProxy", predefinedType: "NOTDEFINED" } }]),
    contribute(IFC_RELATION_POINT, [{ id: "sample.parts", label: "Assembly parts", kinds: [row.kind], relations: (el) => ({ objects: [
      { key: `placed:${el.id}`, entity: "IfcBuildingElementProxy", predefinedType: "NOTDEFINED", name: "Placed part", placement: { positionMm: { x: 100, y: 200, z: 50 }, rotationDeg: 30 } },
      { key: `legacy:${el.id}`, entity: "IfcBuildingElementProxy", predefinedType: "NOTDEFINED", name: "Part at owner" },
    ], relations: [
      { entity: "IfcRelAggregates", relating: el.id, related: [taggedEndpoints ? synthetic(`placed:${el.id}`) : `placed:${el.id}`, `legacy:${el.id}`] },
      ...(taggedEndpoints ? [{ entity: "IfcRelAggregates" as const, relating: synthetic(`placed:${el.id}`), related: [synthetic(`legacy:${el.id}`)] }] : []),
      ...(missingSyntheticKey ? [{ entity: "IfcRelAggregates" as const, relating: el.id, related: [synthetic(missingSyntheticKey)] }] : []),
    ] }) }]),
  ]);
}

describe("optional IFC kind and synthetic-object faces", () => {
  it("an outside add-on can supply a subtype and part placement without exporter kind checks", () => {
    const addon = pack();
    expect(runPackConformance(addon)).toEqual({ ok: true, problems: [] });
    const m = twoLevels("generic-ifc-faces").head;
    const assembly = { id: "assembly", kind: row.kind, levelId: "L1", position: { x: 1000, y: 2000, z: 300 }, rotationDeg: 90, version: 0, authoredRev: {} } as unknown as BimElement;
    const out = withPackSet(PackSet.create([addon]), () => exportIfc({ model: { ...m, elements: { ...m.elements, assembly } }, project: { id: "sample-stair", name: "Sample Stair" }, timeStamp: "2026-01-01T00:00:00Z" }));
    const file = readStep(out.text);
    expect(danglingReferences(file)).toEqual([]);
    const proxies = ofType(file, "IFCBUILDINGELEMENTPROXY");
    const parent = proxies.find((p) => text(p, 0) === out.report.globalIds.assembly)!;
    expect(text(parent, 8)).toBe("USERDEFINED");
    expect(text(parent, 4)).toBe("Sample assembly");
    for (const [name, coordinates, direction] of [["Placed part", [100, 200, 50], [Math.cos(Math.PI / 6), 0.5, 0]], ["Part at owner", [0, 0, 0], null]] as const) {
      const part = proxies.find((p) => text(p, 2) === name)!;
      const placement = file.entities.get(ref(part, 5))!;
      expect(ref(placement, 0)).toBe(ref(parent, 5));
      const axis = file.entities.get(ref(placement, 1))!;
      const point = file.entities.get(ref(axis, 0))!.args[0];
      expect(point).toEqual({ kind: "list", items: coordinates.map((value) => ({ kind: "number", value })) });
      if (direction === null) expect(ref(axis, 2)).toBe(-1);
      else {
        const values = file.entities.get(ref(axis, 2))!.args[0];
        if (values?.kind !== "list") throw new Error("no direction");
        values.items.forEach((v, i) => expect(v.kind === "number" ? v.value : NaN).toBeCloseTo(direction[i]!, 6));
      }
    }
  });

  it("exports kind-derived occurrence parameters through the usual property set without editing the record", () => {
    const addon = pack({
      ...row,
      solid: () => ({ form: "prism", outline: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 500 }], z0: 0, z1: 300, category: "structure", role: "equipment" }),
      ifcParameters: (el) => ({ "sample.variant": el.id, "sample.enabled": true }),
    });
    expect(runPackConformance(addon)).toEqual({ ok: true, problems: [] });
    const m = twoLevels("derived-fields").head;
    const values = Object.freeze({ "sample.variant": "stale", "sample.batch": "A" });
    const assembly = { id: "assembly", kind: row.kind, levelId: "L1", position: { x: 0, y: 0, z: 0 }, values, version: 0, authoredRev: {} } as unknown as BimElement;
    const out = withPackSet(PackSet.create([addon]), () => exportIfc({ model: { ...m, elements: { ...m.elements, assembly } }, project: { id: "sample", name: "Sample" }, timeStamp: "2026-01-01T00:00:00Z" }));
    const source = readIfcSource(out.text, { sourceId: "sample", label: "Sample", disciplines: ["architecture"] });
    expect(source.products.map((p) => p.properties.MutinyBIM_Parameters)).toContainEqual(expect.objectContaining({
      "sample.variant": "assembly", "sample.batch": "A", "sample.enabled": true,
    }));
    expect(values["sample.variant"]).toBe("stale");
  });

  it("an older contract refuses a pack requiring the new faces", () => {
    expect(runPackConformance(pack(), { contractVersion: "1.13.0" }).problems).toContain("pack sample 1.0.0 was written for contract ^1.14.0; this release is 1.13.0");
  });

  it("tagged endpoints select only synthetic objects while strings keep their product-first meaning", () => {
    const addon = pack(row, true);
    expect(runPackConformance(addon)).toEqual({ ok: true, problems: [] });
    const m = twoLevels("synthetic-endpoints").head;
    const model = { ...m, elements: { ...m.elements } };
    for (const id of ["assembly", "placed:assembly", "legacy:assembly"]) {
      model.elements[id] = { id, kind: row.kind, levelId: "L1", position: { x: 0, y: 0, z: 0 }, version: 0, authoredRev: {} } as unknown as BimElement;
    }
    const out = withPackSet(PackSet.create([addon]), () => exportIfc({ model, project: { id: "sample-stair", name: "Sample Stair" }, timeStamp: "2026-01-01T00:00:00Z" }));
    expect(out.report.warnings).toEqual([]);
    const file = readStep(out.text);
    expect(danglingReferences(file)).toEqual([]);
    const proxies = ofType(file, "IFCBUILDINGELEMENTPROXY");
    const product = (id: string) => proxies.find((p) => text(p, 0) === out.report.globalIds[id])!;
    const owner = product("assembly");
    const children = proxies.filter((p) => ref(file.entities.get(ref(p, 5))!, 0) === ref(owner, 5));
    const placed = children.find((p) => text(p, 2) === "Placed part")!;
    const legacy = children.find((p) => text(p, 2) === "Part at owner")!;
    const members = (id: number) => ofType(file, "IFCRELAGGREGATES").filter((r) => ref(r, 4) === id).flatMap((r) => refs(r, 5));
    // Tagged `related` chooses the synthetic object despite the identically named real product.
    // The untagged second endpoint deliberately retains its existing product-first resolution.
    expect(members(owner.id)).toEqual([placed.id, product("legacy:assembly").id]);
    expect(members(owner.id)).not.toContain(product("placed:assembly").id);
    // Tagged `relating` also chooses only the synthetic map.
    expect(members(placed.id)).toEqual([legacy.id]);
  });

  it("conformance names a malformed IFC subtype face", () => {
    const bad = { ...row, ifcPredefinedType: "USERDEFINED", ifcParameters: {} } as unknown as ElementKindItem;
    const problems = runPackConformance(pack(bad)).problems;
    expect(problems).toContain("element kind sample.assembly: ifcPredefinedType must be a function");
    expect(problems).toContain("element kind sample.assembly: ifcParameters must be a function");
  });

  it("a missing tagged synthetic endpoint never falls back to an existing real record", () => {
    const addon = pack(row, true, "real-only");
    expect(runPackConformance(addon)).toEqual({ ok: true, problems: [] });
    const m = twoLevels("missing-synthetic-endpoint").head;
    const model = { ...m, elements: { ...m.elements } };
    for (const id of ["assembly", "real-only"]) {
      model.elements[id] = { id, kind: row.kind, levelId: "L1", position: { x: 0, y: 0, z: 0 }, version: 0, authoredRev: {} } as unknown as BimElement;
    }
    const out = withPackSet(PackSet.create([addon]), () => exportIfc({ model, project: { id: "sample-stair", name: "Sample Stair" }, timeStamp: "2026-01-01T00:00:00Z" }));
    expect(out.report.warnings).toContain("assembly: a IfcRelAggregates names something not in the file");
    const file = readStep(out.text);
    const records = ofType(file, "IFCBUILDINGELEMENTPROXY");
    const owner = records.find((p) => text(p, 0) === out.report.globalIds.assembly)!;
    const real = records.find((p) => text(p, 0) === out.report.globalIds["real-only"])!;
    const members = ofType(file, "IFCRELAGGREGATES").filter((r) => ref(r, 4) === owner.id).flatMap((r) => refs(r, 5));
    expect(members).not.toContain(real.id);
  });
});
