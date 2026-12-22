// SPDX-License-Identifier: Apache-2.0
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true, linked: true },
  parameters: {},
  run(ctx) {
    // Model the single incoming addition from G-711 without saving it.
    const id = ctx.id("review-crah");
    const unit = ctx.model.get("dc-crah-1");
    const report = checks.mergeBranches(ctx, {
      base: {}, theirs: { [id]: { ...unit, id } }, changedOnTheirs: [id], changedOnOurs: [], compareClashes: true,
    });
    const delta = report.clashComparison;
    if (delta) ctx.report("G-711 hard clashes", {
      introduced: delta.native.introduced.map(f => f.elementIds),
      inherited: delta.native.inherited.length, resolved: delta.native.resolved.length,
      linked: delta.linked?.introduced.length ?? "No linked geometry supplied",
    });
  },
});
