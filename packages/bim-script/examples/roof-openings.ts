// SPDX-License-Identifier: Apache-2.0
/**
 * Openings through a pitched roof: a 40 x 24 ft gable roof at 4 in 12, a
 * 20 x 14 in duct that rises through its south slope and an open 4 ft
 * skylight curb that comes up through its ridge. The clash check reports
 * both while the roof is whole. `building.roofOpening` then cuts an opening
 * round each, 1 in clear all round, and the check is quiet.
 *
 * An opening is plumb and its size is given in plan. It may cross the ridge,
 * and `building.planArea` and the roof's `qto.area` are less every opening.
 *
 * Run it: `npm run example -- roof-openings`.
 */
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// Far outside the Showcase campus and the other examples.
const at = (x: number, y: number) => ({ x: ft(2100 + x), y: ft(-1100 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.roof", "part", "part_type", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Cut a gable roof round a duct and a skylight curb, and compare the clash check before and after." });
    const level = building.level(ctx, { name: "Roof openings example", elevation: ft(12) });
    const roof = building.roof(ctx, {
      level, form: "gable", slopeRise: 4 / 12, slopeDirectionDeg: 90, thickness: inch(10),
      points: [at(0, 0), at(40, 0), at(40, 24), at(0, 24)],
    });

    // The duct rises 6 ft south of the ridge, where the roof's underside is 2 ft over the level.
    const duct = routes.along(ctx, {
      id: "roof-duct", level, domain: "duct", size: routes.rect(inch(14), inch(20)),
      system: { id: "roof-duct-supply", kind: "supply_air", name: "Roof duct supply" },
      height: ft(0), points: [at(8, 6), { ...at(8, 6), height: ft(6) }],
    }).segment(1);

    // A hollow curb under the ridge: its bottom is 1 ft 6 in below the roof's underside there.
    const curb = parts.part("Skylight curb", { type: "48 x 48 in, open", category: "generic" });
    curb.box({ length: inch(48), width: inch(48), height: ft(3.5) });
    curb.box({ length: inch(44), width: inch(44), height: ft(3.5) }, { cut: true });
    ctx.edit({ type: "save_part_types", label: "Skylight curb", types: [{ typeId: "example.skylight-curb", definition: curb.build() }] });
    const skylight = equipment.place(ctx, { level, type: "example.skylight-curb", at: at(20, 12), height: ft(2.5), mark: "SK-1" }).id;

    const clashes = () => checks.clashes(ctx, { ids: [roof], involving: true, types: ["hard", "soft"] }).map((f) => f.message);
    ctx.report("Clashes with the roof whole", clashes());
    building.roofOpening(ctx, { roof, center: at(8, 6), width: inch(22), depth: inch(16) });
    building.roofOpening(ctx, { roof, center: at(20, 12), width: inch(50), depth: inch(50) });
    ctx.report("Clashes with the openings cut", clashes());

    const area = building.planArea(ctx, roof);
    const sf = (m: typeof area.netArea) => Math.round(units.in_(m, "ft2") * 100) / 100;
    ctx.report("Roof area", { grossSf: sf(area.grossArea), openingsSf: sf(area.holesArea), netSf: sf(area.netArea) });
    ctx.report("Cut round", [duct, skylight]);
    ctx.label("A gable roof with openings for a duct and a skylight");
  },
});
