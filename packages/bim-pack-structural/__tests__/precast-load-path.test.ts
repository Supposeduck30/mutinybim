/**
 * @jest-environment node
 *
 * The gravity load path through precast framing (#1214): a double tee's end
 * bears on a girder's ledge, the girder on its column's top, the next column
 * on that girder over the column below, and the bottom column on its footing.
 * Fixture: precast-garage.ts (two storeys of one 36 × 62 ft bay).
 *
 * Hand check, lbf (one service-level case, unreduced live load; 150 pcf):
 *
 *   12DT34: 1,011 in² → 1,053.125 plf × 60 ft = 63,187.5; 31,593.75 each end.
 *   Deck, struct.parking_garage 40 psf (ASCE 7-22 Table 4.3-1, passenger vehicles)
 *   and 5 psf superimposed dead, spanning east-west across the tees at x = 6,
 *   18, 30: each tee's strip is 12 ft wide × 60 ft.
 *     live 40 × 720 = 28,800 → 14,400 each end; SDL 5 × 720 = 3,600 → 1,800 each end.
 *   Each tee end: dead P_D = 31,593.75 + 1,800 = 33,393.75; live P_L = 14,400.
 *   L42/24 (1,080 in², 1,125 plf) × 36 ft = 40,500; IT42/24 (1,152 in², 1,200 plf) = 43,200.
 *   Tees at 6, 18, 30 ft of 36 are symmetric: each girder end takes 1.5 tees.
 *     L-beam end:   dead 20,250 + 1.5 × 33,393.75 = 70,340.625; live 21,600.
 *     IT end:       dead 21,600 + 50,090.625     = 71,690.625; live 21,600.
 *   PC24X24 (600 plf) × (11 ft − 42 in.) = 4,500 per column.
 *   Upper column C1-2: 70,340.625 + 4,500 = 74,840.625 dead, 21,600 live.
 *   Footing F1 (and F2): 2 × 70,340.625 + 2 × 4,500 = 149,681.25 dead, 43,200 live.
 *   Footing F3 (and F4): 2 × 71,690.625 + 9,000      = 152,381.25 dead, 43,200 live.
 *   Check: 2 storeys × (3 × 63,187.5 + 40,500 + 43,200 + 5 × 36 × 60) + 8 × 4,500
 *          = 604,125 = 2 × 149,681.25 + 2 × 152,381.25; live 2 × 40 × 36 × 60 = 172,800.
 *
 * Before the fix the tees' ends bore on nothing and each column stood on
 * nothing above the footing: F1 read 24,750 (its own column and half the
 * Level 2 L-beam) and no live load.
 */
import { to } from "@permitzip/bim-units";
import type { ModelState } from "@permitzip/bim-kernel/types";
import { STRUCTURAL_FIELD_PROVIDER, columnBearings, footingUnsupportedAll, frameOf, liveLoadRate, structuralLoadPath, type CaseLoads } from "../src";
import { FT, IN, beam, garageCommands, precastGarage, run } from "./precast-garage";

const round = (v: number) => Math.round(v * 1000) / 1000;
const lbf = (l: CaseLoads) => ({ dead: round(to(l.dead, "lbf")), live: round(to(l.live, "lbf")), equipment: round(to(l.equipment, "lbf")) });
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });

function field(m: ModelState, id: string, path: string): unknown {
  const el = m.elements[id];
  const f = (STRUCTURAL_FIELD_PROVIDER.fields ?? []).find((x) => x.path === path);
  if (!el || !f?.read) throw new Error(`no ${path} on ${id}`);
  return f.read(el, { elements: m.elements });
}

describe("gravity load path through precast framing", () => {
  const m = precastGarage();
  const lp = structuralLoadPath(m);
  const beamOf = (id: string) => {
    const b = lp.beams.find((x) => x.id === id);
    if (!b) throw new Error(`no beam ${id}`);
    return b;
  };

  it("gives a parking garage deck 40 psf of live load", () => {
    expect(to(liveLoadRate("struct.parking_garage")!.value, "psf")).toBe(40);
  });

  it("bears each double tee's ends on the girders' ledges, not on nothing", () => {
    expect(lp.unsupportedBeamEnds).toEqual([]);
    for (const k of [2, 3]) {
      for (const i of [1, 2, 3]) {
        const dt = beamOf(`dt${k}${i}`);
        expect([dt.startColumnId, dt.endColumnId, dt.startBeamId, dt.endBeamId]).toEqual([null, null, `lb${k}`, `it${k}`]);
        expect(lbf(dt.startReaction)).toEqual({ dead: 33_393.75, live: 14_400, equipment: 0 });
      }
    }
    expect(lp.problems).toEqual([]);
  });

  it("puts the tees' reactions on the girder as point loads, by case, and its reactions include them", () => {
    const lb = beamOf("lb2");
    expect([lb.startColumnId, lb.endColumnId]).toEqual(["c1-1", "c2-1"]);
    expect(lb.pointLoads.map((p) => [p.from, round(to(p.at, "ft")), lbf(p.cases)])).toEqual(
      [6, 18, 30].map((x, i) => [`DT${2}${i + 1}`, x, { dead: 33_393.75, live: 14_400, equipment: 0 }]),
    );
    expect(lbf(lb.startReaction)).toEqual({ dead: 70_340.625, live: 21_600, equipment: 0 });
    expect(lbf(beamOf("it3").endReaction)).toEqual({ dead: 71_690.625, live: 21_600, equipment: 0 });
    // The girder's own uniform load is its self-weight only; the tees come as point loads.
    expect(round(to(lb.uniformDead, "plf"))).toBe(1125);
    expect(round(to(lb.uniformLive, "plf"))).toBe(0);
    // The tee carries its strip: 1,053.125 plf self-weight + 5 psf × 12 ft; 40 psf × 12 ft live.
    expect(round(to(beamOf("dt21").uniformDead, "plf"))).toBe(1113.125);
    expect(round(to(beamOf("dt21").uniformLive, "plf"))).toBe(480);
  });

  it("stands each upper column on the column below, through the girder seated on it", () => {
    const bearsOn = columnBearings(frameOf(m));
    for (const n of [1, 2, 3, 4]) {
      expect(bearsOn.get(`c${n}-1`)).toEqual({ kind: "footing", id: `f${n}` });
      expect(bearsOn.get(`c${n}-2`)).toEqual({ kind: "column", id: `c${n}-1` });
    }
    // The footing lint reads the same bearing, so the upper columns aren't "on nothing".
    expect(footingUnsupportedAll(m)).toEqual([]);
    const c12 = lp.columns.find((c) => c.id === "c1-2")!;
    expect(lbf(c12.load)).toEqual({ dead: 74_840.625, live: 21_600, equipment: 0 });
  });

  it("carries deck, tees, girders and columns down to the footings, and the footing schedule reads it", () => {
    const f = Object.fromEntries(lp.footings.map((x) => [x.id, lbf(x.load)]));
    expect(f).toEqual({
      f1: { dead: 149_681.25, live: 43_200, equipment: 0 },
      f2: { dead: 149_681.25, live: 43_200, equipment: 0 },
      f3: { dead: 152_381.25, live: 43_200, equipment: 0 },
      f4: { dead: 152_381.25, live: 43_200, equipment: 0 },
    });
    const total = Object.values(f).reduce((s, x) => s + x.dead, 0);
    expect(round(total)).toBe(604_125);
    // The Pad Footing Schedule's columns are these fields, in newtons.
    expect(to(field(m, "f1", "gravity_dead") as never, "lbf")).toBeCloseTo(149_681.25, 3);
    expect(to(field(m, "f1", "gravity_live") as never, "lbf")).toBeCloseTo(43_200, 3);
    expect(to(field(m, "f1", "gravity_total") as never, "lbf")).toBeCloseTo(192_881.25, 3);
    expect(to(field(m, "c1-2", "gravity_total") as never, "lbf")).toBeCloseTo(96_440.625, 3);
  });

  it("still carries the framing's own weight with no deck drawn, and no live load", () => {
    const bare = structuralLoadPath(precastGarage({ noDecks: true }));
    const f1 = bare.footings.find((x) => x.id === "f1")!;
    // 2 × (20,250 + 1.5 × 31,593.75) + 9,000
    expect(lbf(f1.load)).toEqual({ dead: 2 * (20_250 + 1.5 * 31_593.75) + 9_000, live: 0, equipment: 0 });
  });

  it("takes a double tee as its own deck: its use and superimposed dead load over its 12 ft flange", () => {
    const tees = precastGarage({ noDecks: true, teeDecks: true });
    const r = structuralLoadPath(tees);
    expect(r.problems).toEqual([]);
    // The same strips as the drawn deck's, so the same footing loads.
    expect(Object.fromEntries(r.footings.map((x) => [x.id, lbf(x.load)]))).toEqual(Object.fromEntries(lp.footings.map((x) => [x.id, lbf(x.load)])));
    // A deck drawn over them as well: the deck's loads, said once, never both.
    const both = structuralLoadPath(run(garageCommands({ teeDecks: true })));
    expect(both.problems.filter((p) => /carries a deck drawn over it/.test(p))).toHaveLength(6);
    expect(lbf(both.footings.find((x) => x.id === "f1")!.load)).toEqual({ dead: 149_681.25, live: 43_200, equipment: 0 });
  });

  it("does not stand a column on one that stops a storey short, or under another level", () => {
    // Stopped 9 ft under Level 2: a gap no girder seat fills.
    const short = precastGarage({ columnStopIn: 108 });
    expect(columnBearings(frameOf(short)).get("c1-2")).toBeNull();
    expect(footingUnsupportedAll(short).map((x) => x.elementIds[0]).sort()).toEqual(["c1-2", "c2-2", "c3-2", "c4-2"]);
  });

  it("does not bear a beam on one it continues, or on one it passes over", () => {
    const base = precastGarage({ noDecks: true });
    // Collinear with LB-2 past its end: a continuation, not a bearing.
    const along = run([beam("ext", "L2", "L42/24", at(36, 0), at(50, 0))], base);
    const ext = structuralLoadPath(along).beams.find((b) => b.id === "ext")!;
    expect([ext.startColumnId, ext.startBeamId]).toEqual(["c2-1", null]);
    expect(ext.endBeamId).toBeNull();
    // A tee 4 ft above the Level 2 girders' tops (its bottom clear of them, its top under Level 3's): on neither.
    const high = run([beam("hi", "L2", "12DT34", at(12, 1), at(12, 61), { baseOffsetMm: 4 * FT })], base);
    const hi = structuralLoadPath(high).beams.find((b) => b.id === "hi")!;
    expect([hi.startBeamId, hi.endBeamId]).toEqual([null, null]);
  });

  it("names beams that bear on each other in a loop and leaves those ends unsupported", () => {
    const base = run(garageCommands({ noDecks: true }).filter((c) => c.type === "create_level"));
    // Two RB beams meeting at a corner, each end on the other's side: no column, a loop.
    const loop = run([
      beam("a", "L2", "RB24/16", at(0, 0), at(20, 0)),
      beam("b", "L2", "RB24/16", at(20, 0), at(20, 20)),
      beam("c", "L2", "RB24/16", at(20, 20), at(0, 20)),
      beam("d", "L2", "RB24/16", at(0, 20), at(0, 0)),
    ], base);
    const r = structuralLoadPath(loop);
    expect(r.problems.some((p) => /A, B, C, D bear on each other in a loop/.test(p))).toBe(true);
    expect(r.unsupportedBeamEnds).toHaveLength(8);
  });

  it("hangs a spandrel on a column's face", () => {
    // One storey: the Level 1 columns only.
    const base = run(garageCommands({ noDecks: true }).filter((c) => !("elementId" in c && /^c\d-2$/.test(String(c.elementId)))));
    // An 8 in. spandrel 16 in. outside the column line, the column's half-size (12 in.) plus its half-width (4 in.),
    // its top level with the column's (42 in. under Level 2): alongside the column, on its face.
    const sp = run([beam("sp", "L2", "SP72/8", at(-16 / 12, 0), at(-16 / 12, 62), { baseOffsetMm: -42 * IN })], base);
    const r = structuralLoadPath(sp).beams.find((b) => b.id === "sp")!;
    expect([r.startColumnId, r.endColumnId]).toEqual(["c1-1", "c3-1"]);
    // The same spandrel at barrier height above the deck is clear above the column's top: on nothing.
    const high = run([beam("sp", "L2", "SP72/8", at(-16 / 12, 0), at(-16 / 12, 62), { baseOffsetMm: 42 * IN })], base);
    const h = structuralLoadPath(high).beams.find((b) => b.id === "sp")!;
    expect([h.startColumnId, h.endColumnId]).toEqual([null, null]);
  });
});
