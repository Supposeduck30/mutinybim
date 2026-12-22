/**
 * @jest-environment node
 *
 * Sheet A-1081: a made-up existing stair, 9 + 15 risers with 10 in. treads, drawn at its measured sizes. The sheet's
 * note and its dimensions agree with the drawn flights, and the lint findings carry the treads the code would not take.
 */
import { storedViewportOverhangs } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { asStair, stairGeometry, stairLayout } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { GIVEN_STAIR } from "../src/seed/showcase-stair-given-sizes";

const IN = 25.4;

describe("Showcase A-1081: an existing stair as measured", () => {
  const model = createShowcaseDemoModel();

  it("draws the flights, landing and gap at the sizes given", () => {
    const stair = asStair(model.elements[GIVEN_STAIR]!)!;
    const { flights, landings } = stairLayout(stair, stairGeometry(stair, model.elements)!, 0);
    expect(flights.map((f) => [f.risers, f.treadMm / IN, f.runMm / IN, f.widthMm / IN])).toEqual([
      [9, expect.closeTo(10, 6), expect.closeTo(80, 6), expect.closeTo(48, 6)],
      [15, expect.closeTo(10, 6), expect.closeTo(140, 6), expect.closeTo(48, 6)],
    ]);
    const extent = (axis: "x" | "y") => { const v = landings[0]!.outline.map((p) => p[axis]); return (Math.max(...v) - Math.min(...v)) / IN; };
    expect([extent("x"), extent("y")]).toEqual([expect.closeTo(48, 6), expect.closeTo(100, 6)]);
  });

  it("prints them on its sheet, in a group hidden elsewhere", () => {
    expect(model.elements["sheet-a1081-existing-stair"]).toMatchObject({ kind: "sheet", number: "A-1081" });
    expect(model.elements["group-a1081-existing-stair"]).toMatchObject({ entry: { defaultVisibility: "hide" } });
    expect(storedViewportOverhangs(model, ["vp-a1081-existing-stair"])).toEqual([]);
    const text = JSON.stringify(model.elements["note-a1081-existing-stair"]);
    for (const row of [
      "FLIGHT 1: 9 risers at 6 in., 8 treads at 10 in., run 6'-8\", 4'-0\" wide",
      "FLIGHT 2: 15 risers at 6 in., 14 treads at 10 in., run 11'-8\", 4'-0\" wide",
      "FAIL Stair flight 1: treads 10 in. are under 11 in.",
      "FAIL Stair flight 2: treads 10 in. are under 11 in.",
    ]) expect(text).toContain(row.replace(/"/g, '\\"'));
  });

  it("the stair checks report its treads, and nothing else about it as an error", () => {
    const findings = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG });
    }).filter((f) => f.severity !== "info" && f.elementIds.some((id) => String(id) === GIVEN_STAIR));
    expect(findings.map((f) => `${f.rule} ${f.subject}`).sort()).toEqual(["architecture.stair_riser_tread flight 1", "architecture.stair_riser_tread flight 2"]);
  });
});
