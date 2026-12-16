/**
 * Edit the shared F225 type on Showcase E-101. The feeder count comes from
 * the links. An explicit set of conductors on an individual link stays put.
 * Run with: npm run example -- feeder-schedule --showcase
 */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["service_catalog", "service_link"] },
  parameters: {},
  run(ctx) {
    const mark = "F225";
    const entry = ctx.model.ofKind("service_catalog").map((record) => record.entry).find((value) =>
      value && typeof value === "object" && "type" in value && value.type === "feeder_type" && "mark" in value && value.mark === mark
    );
    const feeders = ctx.model.ofKind("service_link").filter((link) => {
      const data = link.electrical;
      return link.role === "feeder" && data && typeof data === "object" && "feederType" in data && data.feederType === mark;
    });
    ctx.report("Feeders using " + mark, feeders.map((link) => link.id));
    if (!entry || typeof entry !== "object" || !feeders.some((link) => link.id === "fdr-hp1") || !feeders.some((link) => link.id === "fdr-lp1")) {
      ctx.report("No edits", "Open Showcase to edit F225 on the HP-1 and LP-1 feeders.");
      return;
    }
    // Change only the description. Keep both raceways and the sizing basis.
    ctx.note({ publicNote: "Update the remarks on the shared Showcase feeder type." });
    ctx.edit({ type: "save_catalog_entry", entry: { ...entry, type: "feeder_type", description: "Panel feeders to HP-1 and LP-1" } });
  },
});
