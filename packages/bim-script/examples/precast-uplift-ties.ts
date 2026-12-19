// SPDX-License-Identifier: Apache-2.0
/**
 * Precast uplift ties as model records: a connection type UT-1 (embeds,
 * headed studs, a slug plate weld and a bearing pad, with its capacity per
 * piece and the drafting detail that draws it) placed at both ends of three
 * double tees, where each stem bears on the ledge of the girder that carries
 * it. One joint per tee end, two pieces per joint (one per stem).
 *
 * - `building.connectionType` defines UT-1 and links it to its detail view.
 * - `building.connection` records a tee end, its support and its uplift and
 *   shear (illustrative design forces, not an analysis).
 * - `building.connectionCheck` flags a demand over the joint's capacity (two
 *   pieces times UT-1's per-piece capacity) and an end left with none; the
 *   script adds a piece where the uplift needs it and checks again.
 * - `building.connectionSchedule` counts pieces per type and per level.
 *
 * UT-1's capacities are made up for the example, not rated values: use the
 * precast producer's calculations and PCI Design Handbook methods for the
 * real connection. Deleting a tee keeps it while it has connections (refuse
 * or disconnect) or takes them with it (cascade).
 *
 * Run it: `npm run example -- precast-uplift-ties`.
 */
import { building, defineScript, drafting, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const kip = (v: number) => units.of("force", v, "kip");
const X0 = 900;
const Y0 = 700;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
const SPAN = 62;

export default defineScript({
  kind: "layout",
  // The schedule and the check read every connection, its members, supports, types and detail views.
  reads: { levels: true, kinds: ["struct.connection", "struct.connection_type", "beam", "column", "wall", "slab", "component", "view"] },
  parameters: {},
  run(ctx) {
    const named = (name: string) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id;
    named("Level 1") ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = named("Level 2") ?? building.level(ctx, { name: "Level 2", elevation: ft(11) });

    // The tees span 60 ft between an L-beam and an inverted tee, bearing on their ledges.
    const lb1 = building.beam(ctx, { level: l2, from: at(0, 0), to: at(36, 0), section: "L42/24", mark: "LB-1" });
    const it1 = building.beam(ctx, { level: l2, from: at(0, SPAN), to: at(36, SPAN), section: "IT42/24", mark: "IT-1" });
    const tees = [6, 18, 30].map((x, i) => building.beam(ctx, { level: l2, from: at(x, 1), to: at(x, SPAN - 1), section: "12DT30", mark: `DT-${i + 1}` }));

    // The detail that draws UT-1: embeds in the stem and the ledge, a slug plate welded to both, a bearing pad.
    const detail = drafting.view(ctx, { name: "UT-1 UPLIFT TIE, DT STEM TO LEDGE", scale: 8, discipline: "structure" });
    drafting.region(ctx, { view: detail, points: [pt(-12, 0), pt(9, 0), pt(9, 12), pt(0, 12), pt(0, 36), pt(-12, 36)], hatch: "concrete", tone: "halftone", lineStyle: "wide" });
    drafting.region(ctx, { view: detail, rect: { at: pt(1, 12.5), width: inch(9.25), height: inch(23.5) }, hatch: "concrete", tone: "halftone", lineStyle: "wide" });
    drafting.component(ctx, { view: detail, symbol: "structural.bearing_pad", at: pt(1.5, 12), width: inch(3.5), height: inch(0.5), options: { pad: "random_fiber" } });
    const embed = { studs: 2, stud: "1/2", thickness: inch(0.375), studLength: inch(3) };
    drafting.component(ctx, { view: detail, symbol: "structural.embed_plate", at: pt(5.25, 8.625), width: inch(3.25), options: embed });
    drafting.component(ctx, { view: detail, symbol: "structural.embed_plate", at: pt(8.5, 15.875), width: inch(3.25), rotationDeg: 180, mirror: true, options: embed });
    drafting.component(ctx, { view: detail, symbol: "structural.weld_symbol", at: pt(8.05, 12.3), width: inch(12), height: inch(6), options: { side: "arrow", size: "1/4", length: "3", fieldWeld: true } });

    const ut1 = building.connectionType(ctx, {
      mark: "UT-1",
      name: "Uplift tie, double tee stem to ledge",
      pieces: [
        { role: "embed", description: "PL 3/8 x 3-1/4 with (2) 1/2 in. dia. headed studs, stem and ledge", count: 2 },
        { role: "plate", description: "Slug plate 1/2 x 2, field placed" },
        { role: "weld", description: "Fillet, slug plate to each embed, field weld", size: inch(0.25), length: inch(3) },
        { role: "bearing_pad", description: "3-1/2 x 1/2 random-oriented fiber pad" },
      ],
      tension: kip(6),
      shear: kip(9),
      basis: "Illustrative capacity for this example, not a rated value. Use the producer's connection calculations.",
      detailView: detail,
    });

    // Each tee end: two pieces (one per stem) on the ledge that carries it. DT-2's west end takes a larger uplift.
    tees.forEach((dt, i) => {
      building.connection(ctx, { member: dt, end: "start", support: lb1, type: "UT-1", count: 2, tension: kip(9.6), shear: kip(6) });
      building.connection(ctx, { member: dt, end: "end", support: it1, type: ut1, count: 2, tension: kip(i === 1 ? 14.4 : 9.6), shear: kip(6) });
    });

    // Check, add a piece where the uplift needs more than two, and check again.
    const first = building.connectionCheck(ctx);
    ctx.report("First check", first.issues.map((i) => i.message));
    const schedule = building.connectionSchedule(ctx);
    for (const issue of first.issues) {
      const row = schedule.connections.find((r) => r.id === issue.connectionId);
      if (issue.code !== "tension_over_capacity" || !row?.tensionDemand) continue;
      const perPiece = units.in_(kip(6), "kip");
      building.setConnection(ctx, row.id, { count: Math.ceil(units.in_(row.tensionDemand, "kip") / perPiece) });
    }
    const second = building.connectionCheck(ctx);
    if (!second.ok) throw new Error(`Connections still need work: ${second.issues.map((i) => i.message).join(" ")}`);

    const final = building.connectionSchedule(ctx);
    ctx.report("Connection schedule", final.connections.map((r) => ({
      mark: r.mark, member: r.member, end: r.end, support: r.support, pieces: r.count,
      uplift: r.tensionDemand && `${units.in_(r.tensionDemand, "kip")} kip`, capacity: r.tensionCapacity && `${units.in_(r.tensionCapacity, "kip")} kip`,
    })));
    ctx.report("Pieces per type", final.types.map((t) => ({ mark: t.mark, joints: t.joints, pieces: t.pieceCount, detail: t.detailView })));
    ctx.report("Pieces per level", final.levels);
    ctx.note({ publicNote: "Record precast uplift ties as connections at each double tee end, check them against capacity and schedule them." });
    ctx.label("Uplift ties UT-1 at six double tee ends, checked and scheduled");
  },
});
