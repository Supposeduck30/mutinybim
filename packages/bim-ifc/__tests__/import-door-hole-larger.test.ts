/**
 * @jest-environment node
 *
 * A door or window whose stated size (OverallWidth, OverallHeight: its leaf or frame) is smaller than the opening
 * element it fills comes in at its own size, cutting the file's hole: its values say how far the hole reaches past it
 * on each side (`OPENING_CUT_KEYS`). One the file draws a little off its hole, with a size that fits it, goes in the
 * hole. A hole smaller than the door or window stays linked, with the reason. One whose hole matches it comes in as
 * before, with no such values. A model door with a larger hole goes out as an opening element of the hole's size and
 * comes back the same. Synthetic STEP only.
 *
 * Fails before this change: the hole was always the door's own size, so a leaf in a larger opening cut too small a
 * hole, a window drawn 10 mm off its opening came in 10 mm off, a door larger than its hole came in anyway, and the
 * export wrote the door's own size as its opening.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { hostVoidsOf, landImport, OPENING_CUT_KEYS, openingSillMm, type BimElement, type ModelState, type Opening } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exported, ofType } from "./a13a-ifc-support";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const CUT = OPENING_CUT_KEYS;
const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Holes", disciplines: ["architecture"] };
const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

interface Box {
  /** Centre along the wall (x), mm. */
  readonly at: number;
  readonly width: number;
  readonly bottom: number;
  readonly height: number;
}

/**
 * A wall along x from 0, 6000 long, 200 thick and 2800 tall, with a door or window filling an opening element: the
 * opening and the door's body are boxes through the wall; the door states `stated` as its OverallWidth and Height.
 */
function file(kind: "door" | "window", opening: Box, body: Box, stated: { readonly width: number; readonly height: number }): string {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const wall = f.wall("Level 1", "Wall", [0, 0], 6000, 200, 2800);
  const rel = f.storeyPlacements.get("Level 1") ?? null;
  const openingShape = f.body([f.extrude(f.rect(opening.width, 400), opening.height)]);
  const hole = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Opening',$,$,#${f.place(rel, f.axis3([opening.at, 0, opening.bottom]))},#${openingShape},$,.OPENING.`);
  f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${hole}`);
  const shape = f.body([f.extrude(f.rect(body.width, 50), body.height)]);
  const rest = kind === "door" ? `${num(stated.height)},${num(stated.width)},.DOOR.,.SINGLE_SWING_LEFT.,$` : `${num(stated.height)},${num(stated.width)},.WINDOW.,.SINGLE_PANEL.,$`;
  const product = f.product("Level 1", kind === "door" ? "IFCDOOR" : "IFCWINDOW", kind === "door" ? "Door" : "Window", [body.at, 0, body.bottom], shape, rest, { tag: "D1" });
  f.add("IFCRELFILLSELEMENT", `${f.guid()},$,$,$,#${hole},#${product}`);
  return f.text();
}

function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

function cutValues(el: BimElement | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries((el as Opening | undefined)?.values ?? {}).filter(([k]) => k.startsWith("opening.cut_")));
}

/** The hole an opening cuts: [from, to] along its wall and [bottom, top] above the wall's base. */
function hole(model: ModelState, opening: Opening): number[] {
  const p = hostVoidsOf(model.elements, opening.hostId).find((v) => v.elementId === opening.id)?.profile ?? [];
  const xs = p.map((q) => q.x), ys = p.map((q) => q.y);
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}

function imported(text: string) {
  const plan = importIfc(text, opts);
  const landed = landImport(opts.model, plan.records);
  const door = Object.values(landed.model.elements).find((e): e is Opening => e.kind === "opening");
  return { plan, model: landed.model, door };
}

describe("a door or window smaller than the opening it fills", () => {
  it("a leaf smaller than its opening: the leaf's size, cutting the file's opening", () => {
    // A 930 × 2620 leaf in a 1045 × 2710 opening, as one exporter writes its doors: the frame fills the rest.
    const { plan, model, door } = imported(file("door", { at: 2000, width: 1045, bottom: 0, height: 2710 }, { at: 2000, width: 930, bottom: 0, height: 2620 }, { width: 930, height: 2620 }));
    expect(linkedReasons(plan)).toEqual([]);
    expect(door).toMatchObject({ width: 930, height: 2620, offset: 2000 });
    expect(cutValues(door)).toEqual({ [CUT.start]: 57.5, [CUT.end]: 57.5, [CUT.above]: 90 });
    expect(hole(model, door!)).toEqual([1477.5, 2522.5, 0, 2710]);
  });

  it("an opening the same size as the door: no hole values, the record as before", () => {
    const { plan, model, door } = imported(file("door", { at: 2000, width: 900, bottom: 0, height: 2100 }, { at: 2000, width: 900, bottom: 0, height: 2100 }, { width: 900, height: 2100 }));
    expect(linkedReasons(plan)).toEqual([]);
    expect(cutValues(door)).toEqual({});
    expect(door?.values?.["opening.sill_mm"]).toBeUndefined();
    expect(hole(model, door!)).toEqual([1550, 2450, 0, 2100]);
  });

  it("a leaf off-centre in its opening: the hole reaches further on one side", () => {
    const { door, model } = imported(file("door", { at: 2050, width: 1100, bottom: 0, height: 2100 }, { at: 2000, width: 900, bottom: 0, height: 2100 }, { width: 900, height: 2100 }));
    expect(door).toMatchObject({ width: 900, offset: 2000 });
    expect(cutValues(door)).toEqual({ [CUT.start]: 50, [CUT.end]: 150 });
    expect(hole(model, door!)).toEqual([1500, 2600, 0, 2100]);
  });

  it("an opening below a window: the window keeps its sill and the hole reaches down", () => {
    const { door, model } = imported(file("window", { at: 3000, width: 1200, bottom: 870, height: 1330 }, { at: 3000, width: 1200, bottom: 1000, height: 1200 }, { width: 1200, height: 1200 }));
    expect(door).toMatchObject({ openingType: "window", width: 1200, height: 1200 });
    expect(door?.values?.["opening.sill_mm"]).toBe(1000);
    expect(cutValues(door)).toEqual({ [CUT.below]: 130 });
    expect(hole(model, door!)).toEqual([2400, 3600, 870, 2200]);
  });

  it("an opening below a window at the usual sill: no sill value, as before, and the hole reaches down", () => {
    const { door, model } = imported(file("window", { at: 3000, width: 1200, bottom: 870, height: 1230 }, { at: 3000, width: 1200, bottom: 900, height: 1200 }, { width: 1200, height: 1200 }));
    expect(door?.values?.["opening.sill_mm"]).toBeUndefined();
    expect(cutValues(door)).toEqual({ [CUT.below]: 30 });
    expect(hole(model, door!)).toEqual([2400, 3600, 870, 2100]);
  });

  it("a window whose stated size is its opening's, its frame drawn 10 mm up inside it: goes in the opening", () => {
    // The frame is 20 narrower and 20 shorter than the opening and centred in it; its bottom is 10 above the opening's.
    const { door, model } = imported(file("window", { at: 3000, width: 1200, bottom: 890, height: 1200 }, { at: 3000, width: 1180, bottom: 900, height: 1180 }, { width: 1200, height: 1200 }));
    expect(door).toMatchObject({ width: 1200, height: 1200 });
    expect(door?.values?.["opening.sill_mm"]).toBe(890);
    expect(cutValues(door)).toEqual({});
    expect(hole(model, door!)).toEqual([2400, 3600, 890, 2090]);
  });

  it("an opening smaller than the door: stays linked, with the reason, and its wall with the opening it can't fill", () => {
    const { plan } = imported(file("door", { at: 2000, width: 900, bottom: 0, height: 2000 }, { at: 2000, width: 900, bottom: 0, height: 2100 }, { width: 900, height: 2100 }));
    expect(plan.records.filter((r) => r.kind === "opening")).toEqual([]);
    expect(linkedReasons(plan)).toContain("the hole the file cuts for it is 0'-3 15/16\" shorter than it is, and a door or window here always sits wholly inside the hole it cuts");
  });
});

describe("a model door in a larger hole, through IFC and back", () => {
  function model(): ModelState {
    const m = twoLevels("door-hole-round-trip");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: 2800 } });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 2000, side: 1, mark: "D1", size: { widthMm: 930, heightMm: 2100 }, values: { [CUT.start]: 40, [CUT.end]: 75, [CUT.above]: 90 } });
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w", s: 4000, side: 1, mark: "W1", size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 900, [CUT.below]: 30 } });
    return m.head;
  }

  it("writes the opening element at the hole's size and the door at its own", () => {
    const { file } = exported(model());
    const door = ofType(file, "IFCDOOR")[0];
    expect(door?.args[8]).toEqual({ kind: "number", value: 2100 });
    expect(door?.args[9]).toEqual({ kind: "number", value: 930 });
    expect(ofType(file, "IFCOPENINGELEMENT")).toHaveLength(2);
  });

  it("reads back the same door, window and holes", () => {
    const source = model();
    const { text } = exported(source);
    const back = importIfc(text, { ...opts, model: hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 4000 }]) });
    expect(linkedReasons(back).filter((r) => /hole/.test(r))).toEqual([]);
    const landed = landImport(back.records.length ? hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 4000 }]) : opts.model, back.records).model;
    const openings = Object.values(landed.elements).filter((e): e is Opening => e.kind === "opening").sort((a, b) => a.offset - b.offset);
    const original = [source.elements.d, source.elements.win] as Opening[];
    expect(openings.map((o) => [o.openingType, o.width, o.height, o.offset, cutValues(o), openingSillMm(o, landed.elements)])).toEqual(
      original.map((o) => [o.openingType, o.width, o.height, o.offset, cutValues(o), openingSillMm(o, source.elements)]),
    );
    expect(openings.map((o) => hole(landed, o))).toEqual(original.map((o) => hole(source, o)));
  });
});
