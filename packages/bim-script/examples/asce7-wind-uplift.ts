// SPDX-License-Identifier: Apache-2.0
/**
 * Wind uplift on the top deck of an open precast parking structure, with the
 * Structural add-on's struct.asce7_wind calc (ASCE 7-22 components and
 * cladding, h ≤ 60 ft, low-slope roof):
 *
 * - qh = 0.00256 Kz Kzt Ke V² (Kz from Table 26.10-1, interpolated at h);
 * - GCp by roof zone (1', 1, 2, 3) and wall zone (4, 5) at the effective
 *   wind area, GCpi by enclosure, p = qh Kd [(GCp) − (GCpi)], 16 psf minimum;
 * - the net on a 12 x 64 ft double tee at 0.9D + 1.0W and 0.6D + 0.6W and the
 *   tie force at each end.
 *
 * The same check goes on a sheet as a live calc block whose span comes from
 * the tee it names. The coefficient tables are marked verified: false (they
 * were transcribed without the printed standard at hand): check them before
 * use. A licensed engineer reviews any result.
 *
 * Run it: `npm run example -- asce7-wind-uplift`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

/** The deck and the tee in the calc's own inputs (plain numbers, unit in the name). */
const DECK = {
  wind_speed_mph: 170,
  exposure: "C",
  mean_roof_height_ft: 48,
  kzt: 1,
  ke: 1,
  kd: 0.85,
  // Every wall at least 80% open: an open building, GCpi 0.
  enclosure: "open",
  least_horizontal_dimension_ft: 180,
  width_ft: 12,
  supports: 2,
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {
    zone: { type: "string", label: "Roof zone the tee is in (1', 1, 2 or 3)", default: "3" },
    dead_psf: { type: "number", label: "Tee self weight and topping, psf", default: 88 },
  },
  run(ctx, { zone, dead_psf }) {
    const span = units.ft(64);
    const level = building.level(ctx, { name: "Top deck", elevation: units.ft(48) });
    // The tee as a beam element: a 12 ft x 34 in. box spanning 64 ft.
    const tee = building.beam(ctx, { level, from: { x: units.ft(0), y: units.ft(6) }, to: { x: span, y: units.ft(6) }, width: units.ft(12), depth: units.in(34), mark: "DT-R1" });
    const inputs = { ...DECK, mark: "DT-R1", span_ft: units.in_(span, "ft"), dead_load_psf: dead_psf, zone };
    const answer = ctx.calc({ calc: "struct.asce7_wind", inputs });
    if (!answer.ok) throw new Error(answer.reason);
    const value = (key: string) => answer.run.values.find((v) => v.key === key)?.value ?? null;
    ctx.report("DT-R1 wind uplift (ASCE 7-22 C&C)", {
      qhPsf: value("qh"),
      kz: value("kz"),
      roofEffectiveAreaFt2: value("roof_effective_area"),
      roofPressurePsf: { "1'": value("p_roof_1p"), "1": value("p_roof_1"), "2": value("p_roof_2"), "3": value("p_roof_3"), toward: value("p_roof_positive") },
      wallPressurePsf: { "4": value("p_wall_4"), "5": value("p_wall_5"), toward: value("p_wall_positive") },
      zoneSizesFt: { roofZone2: value("roof_zone_2_width"), roofZone3: `${value("roof_zone_3_width")} x ${value("roof_zone_3_length")}`, wallA: value("a") },
      netStrengthPsf: value("net_strength"),
      netAsdPsf: value("net_asd"),
      tiePerEndLbf: { strength: value("tie_strength"), asd: value("tie_asd") },
      // The licensed-review notice and the unverified-table warning come with every run.
      issues: answer.run.issues.map((i) => `${(i as { severity?: string }).severity}: ${(i as { message?: string }).message}`),
    });
    // The same check as a live block: its span comes from the tee, the rest from the options.
    const sheet = documents.sheet(ctx, { number: "S-506", name: "PRECAST DECK WIND UPLIFT" });
    const { span_ft: _span, ...options } = inputs;
    documents.placeCalcBlock(ctx, sheet, "struct.asce7_wind", { x: units.mm(40), y: units.mm(40) }, { subjectId: tee, title: "DT-R1 WIND UPLIFT (ASCE 7-22 C&C)", options });
    ctx.label(value("net_uplift") === true ? `DT-R1 lifts in zone ${zone}: tie each end for ${value("tie_strength")} lbf factored` : `DT-R1 dead load holds it down in zone ${zone}`);
  },
});
