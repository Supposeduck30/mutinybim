// SPDX-License-Identifier: Apache-2.0
/**
 * Footing reactions of a two-storey precast parking bay, read from the gravity
 * load path, then a spread footing checked with them (no hand take-down).
 *
 * Each storey: an L42/24 exterior beam and an IT42/24 interior girder seated
 * on 24 x 24 in. precast columns, and three 12DT34 double tees spanning 60 ft
 * on their ledges. Each tee is its own deck: a parking garage's 40 psf live
 * load (ASCE 7-22 Table 4.3-1, passenger vehicles; unreduced) and 5 psf of
 * superimposed dead load over its 12 ft flange. The columns stack: each stops
 * 42 in. under the level above, under the girder, and the next one stands on
 * that level. Pad footings under the bottom columns.
 *
 * The load path takes the tees' self weight and deck loads tee -> ledge ->
 * girder -> column -> column below (through the girder seat) -> footing; the
 * footing schedule's DEAD / LIVE / TOTAL columns read it live. The report
 * gives each footing's service loads and checks the heaviest with
 * struct.spread_footing (ACI 318-19), fed straight from the schedule.
 *
 * Hand check (lbf): a tee end carries 33,393.75 dead and 14,400 live; each
 * girder end takes 1.5 tee ends plus half its own weight (L42/24 20,250,
 * IT42/24 21,600); each column weighs 4,500. Exterior footings: 2 x 70,340.625
 * + 9,000 = 149,681 dead, 43,200 live. Interior: 152,381 dead, 43,200 live.
 *
 * Service loads, unfactored; the calc factors them. Allowable soil pressure
 * 4,000 psf is an assumption for the example: use the geotechnical report's.
 * A licensed engineer reviews any result before it is used.
 *
 * Run it: `npm run example -- precast-footing-reactions`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// Far from the Showcase campus and the other examples, so it runs on an empty model or the demo.
const at = (x: number, y: number) => ({ x: ft(1500 + x), y: ft(1500 + y) });
const BAY = 36;
const SPAN = 62;
const STOREY = 11;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "component", "column", "beam", "slab", "part", "part_type", "element_type"] },
  parameters: {
    sdl: { type: "quantity", kind: "area_load", unit: "psf", label: "Superimposed dead load on the tees", default: units.of("area_load", 5, "psf") },
  },
  run(ctx, v) {
    ctx.label("Precast parking bay, two storeys: footing reactions from the gravity load path");
    ctx.note({ publicNote: "Draw a two-storey precast parking bay and read its footing reactions from the gravity load path instead of a hand take-down." });
    const level = (name: string, storey: number) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id ?? building.level(ctx, { name, elevation: ft(storey * STOREY) });
    const [p1, p2, p3] = [level("Garage P1", 0), level("Garage P2", 1), level("Garage P3", 2)];

    for (const [x, y, n] of [[0, 0, 1], [BAY, 0, 2], [0, SPAN, 3], [BAY, SPAN, 4]] as const) {
      building.footing(ctx, { level: p1, at: at(x, y), width: ft(8), thickness: inch(30), mark: `PG-F${n}` });
      // Each column stops under the 42 in. girder; the next stands on the girder's level.
      building.column(ctx, { level: p1, at: at(x, y), topLevel: p2, topOffset: inch(-42), section: "PC24X24", mark: `PG-C${n}A` });
      building.column(ctx, { level: p2, at: at(x, y), topLevel: p3, topOffset: inch(-42), section: "PC24X24", mark: `PG-C${n}B` });
    }
    for (const [lvl, k] of [[p2, 2], [p3, 3]] as const) {
      // West to east, so the L-beam's ledge is on its north side, under the tees.
      building.beam(ctx, { level: lvl, from: at(0, 0), to: at(BAY, 0), section: "L42/24", mark: `PG-LB${k}` });
      building.beam(ctx, { level: lvl, from: at(0, SPAN), to: at(BAY, SPAN), section: "IT42/24", mark: `PG-IT${k}` });
      // The tees are the deck: their use and superimposed dead load go over their flanges.
      [6, 18, 30].forEach((x, i) =>
        building.beam(ctx, { level: lvl, from: at(x, 1), to: at(x, SPAN - 1), section: "12DT34", occupancy: "struct.parking_garage", superimposedDead: v.sdl, mark: `PG-DT${k}${i + 1}` }),
      );
    }

    // The footing schedule: its gravity columns are the load path's reactions (newtons, canonical SI).
    const schedule = documents.schedule(ctx, {
      name: "Garage Footing Reactions",
      classes: ["struct.footing"],
      columns: ["mark", "width", "depth", "thickness", "gravity_dead", "gravity_live", "gravity_total"],
      filters: [{ path: "mark", op: "contains", value: "PG-F" }],
      sort: ["mark"],
    });
    const rows = documents.scheduleRows(ctx, schedule).rows;
    const kip = (n: unknown) => {
      // Never coerce an absent reaction to zero when checking a foundation.
      if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("A footing has no reaction: check what its column bears on.");
      return units.in_(units.of("force", n, "N"), "kip");
    };
    const reactions = rows.map((r) => ({ mark: String(r.cells.mark), dead_kip: kip(r.cells.gravity_dead), live_kip: kip(r.cells.gravity_live), total_kip: kip(r.cells.gravity_total), width_ft: units.in_(units.m(Number(r.cells.width)), "ft"), thickness_in: units.in_(units.m(Number(r.cells.thickness)), "in") }));
    const round = (x: number) => Math.round(x * 10) / 10;
    ctx.report("Footing reactions from the gravity load path (service, kip)", reactions.map((r) => ({ mark: r.mark, dead: round(r.dead_kip), live: round(r.live_kip), total: round(r.total_kip) })));

    // The heaviest footing, checked to ACI 318-19 with the schedule's loads.
    const worst = reactions.reduce((a, b) => (b.total_kip > a.total_kip ? b : a));
    const r = ctx.calc({
      calc: "struct.spread_footing",
      inputs: {
        mark: worst.mark, width_x_ft: worst.width_ft, width_y_ft: worst.width_ft, thickness_in: worst.thickness_in,
        column_x_in: 24, column_y_in: 24, dead_kip: worst.dead_kip, live_kip: worst.live_kip,
        allowable_bearing_psf: 4000, bars_x: { size: "#7", count: 10 },
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const value = (key: string) => r.run.values.find((x) => x.key === key);
    ctx.report(`${worst.mark} spread footing (ACI 318-19)`, {
      passes: value("passes")?.value === true,
      largestDemandOverCapacity: value("max_utilisation")?.value,
      bearingPressure: `${value("bearing_pressure")?.value} ${value("bearing_pressure")?.unit}`,
      pu: `${value("pu")?.value} ${value("pu")?.unit}`,
      issues: r.run.issues.map((i) => `${i.severity}: ${i.message}`),
    });
  },
});
