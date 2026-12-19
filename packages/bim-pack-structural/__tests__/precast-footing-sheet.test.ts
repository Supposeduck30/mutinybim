/**
 * @jest-environment node
 *
 * The live spread footing block on a precast garage pad (#1214). It reads the
 * deck, girder and column reactions the gravity load path now delivers; when
 * the take-down is incomplete it says the result is not a pass instead of
 * passing a footing on self weight; and it honours explicit dead_kip /
 * live_kip and column_x_in / column_y_in options rather than silently
 * replacing them with the model's numbers.
 * Fixture: precast-garage.ts (hand check in precast-load-path.test.ts).
 */
import { PackSet, installedFirstPartyPacks, withPackSet } from "@permitzip/bim-pack";
import { renderCalcBlock, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { SPREAD_FOOTING_SHEET_ID, spreadFooting, spreadFootingInputSchema } from "../src";
import { FT, IN, beam, garageCommands, precastGarage, run } from "./precast-garage";

const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });

const SET = PackSet.create([...installedFirstPartyPacks()]);
const OPTIONS = { allowable_bearing_psf: 4000, bars_x_size: "#7", bars_x_count: 10 } as const;
const block = (model: ModelState, options: Record<string, string | number> = {}) =>
  renderCalcBlock(model, { template: SPREAD_FOOTING_SHEET_ID, options: { ...OPTIONS, ...options } }, "f1" as ElementId);

describe("spread footing block on a precast pad", () => {
  it("reads the tee, girder and stacked column reactions", () => {
    withPackSet(SET, () => {
      const r = block(precastGarage());
      expect(r.unresolved).toEqual([]);
      // 149,681.25 lbf dead and 43,200 live (hand check).
      expect(r.text).toContain("Service dead load | 149.68 | kip | gravity load path: member self weight, deck superimposed dead and fixed equipment");
      expect(r.text).toContain("Service live load | 43.2 | kip | gravity load path: live by occupancy, unreduced");
      expect(r.text).toContain("Column size, x | 24 | in");
      expect(r.text).toContain("Column size, y | 24 | in");
      expect(r.text).not.toContain("NOT A PASS");
    });
  });

  it("says a take-down that stops at self weight is not a pass", () => {
    withPackSet(SET, () => {
      const r = block(precastGarage({ noDecks: true }));
      expect(r.text).toMatch(/NOT A PASS: no live load reaches F1 through the gravity load path/);
      expect(r.text).toMatch(/Give dead_kip and live_kip, or complete the load path/);
      expect(r.text).not.toContain("all checks pass");
      expect(r.text).toContain("(INCOMPLETE, see the result)");
    });
  });

  it("names beam ends next to the column stack that bear on nothing", () => {
    withPackSet(SET, () => {
      // One storey, decked, plus a spandrel at barrier height 16 in. outside the column line, clear above the columns' tops.
      const base = run(garageCommands().filter((c) => !("elementId" in c && /^(c\d-2|lb3|it3|dt3\d|deck3)$/.test(String(c.elementId)))));
      const model = run([beam("sp", "L2", "SP72/8", at(-16 / 12, 0), at(-16 / 12, 62), { baseOffsetMm: 42 * IN })], base);
      const r = block(model);
      expect(r.text).toContain("Service live load | 21.6 | kip");
      expect(r.text).toMatch(/NOT A PASS: SP has an end next to its columns bearing on nothing/);
    });
  });

  it("honours explicit loads and column size, and shows what the model gives", () => {
    withPackSet(SET, () => {
      const model = precastGarage({ noDecks: true });
      const r = block(model, { dead_kip: 300, live_kip: 90, column_x_in: 24, column_y_in: 36 });
      expect(r.unresolved).toEqual([]);
      expect(r.text).toMatch(/Service dead load \| 300 \| kip \| sheet option \(the gravity load path gives [\d.]+ kip\)/);
      expect(r.text).toContain("Service live load | 90 | kip | sheet option (the gravity load path gives 0.00 kip)");
      expect(r.text).toContain("Column size, y | 36 | in | sheet option (C1-1 is 24 in. in the model)");
      expect(r.text).not.toContain("NOT A PASS");
      const direct = spreadFooting(
        spreadFootingInputSchema.parse({ width_x_ft: 8, width_y_ft: 8, thickness_in: 30, column_x_in: 24, column_y_in: 36, dead_kip: 300, live_kip: 90, allowable_bearing_psf: 4000, bars_x: { size: "#7", count: 10 } }),
      );
      const worst = Math.max(...direct.checks.map((c) => c.utilisation));
      expect(r.text).toContain(`Largest demand ÷ capacity | ${Math.round(worst * 1000) / 1000} |`);
    });
  });

  it("refuses a lone or invalid load option instead of mixing it with the model", () => {
    withPackSet(SET, () => {
      const model = precastGarage();
      for (const extra of [{ dead_kip: 300 }, { live_kip: 90 }, { dead_kip: -1, live_kip: 90 }, { column_x_in: 24 }, { column_x_in: 0, column_y_in: 24 }]) {
        const r = block(model, extra);
        expect(r.unresolved).toContain(SPREAD_FOOTING_SHEET_ID);
        expect(r.text).toMatch(/Give both/);
      }
    });
  });
});
