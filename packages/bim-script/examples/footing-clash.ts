// SPDX-License-Identifier: Apache-2.0
/** Check a pipe through a footing. Preview on Showcase S-101 only, then discard the trial pipes. */
import { checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    // At S-101 grid 2/B, F2B is 6 ft square from 8 to 28 in below Level 1.
    const pad = ctx.model.ofKind("component").find(p => p.id === "ftg-2b" && !p.deleted);
    if (!pad) {
      ctx.report("Open Showcase", "Use S-101 footing F2B to try this check.");
      return;
    }
    const { ft } = units;
    for (const [id, inches] of [["test-inside", -18], ["test-below", -36]] as const) {
      routes.along(ctx, {
        id, level: "L1", domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: units.in(inches),
        system: { id: "test-water", kind: "domestic_cold_water", name: "Trial water" },
        points: [{ x: ft(14), y: ft(15) }, { x: ft(22), y: ft(15) }],
      });
    }
    const report = checks.clashReport(ctx, { types: ["hard"], scope: "all", ids: [pad.id], involving: true, includeLinked: false });
    ctx.report("S-101 F2B | only test-inside should overlap", report.findings?.map(f => f.elementIds));
    ctx.label("Discard this preview after checking the trial pipes against F2B");
  },
});
