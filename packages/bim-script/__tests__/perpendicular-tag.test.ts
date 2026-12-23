/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "../src";
import example from "../examples/perpendicular-tag";

it("moves the existing cabinet tag onto the face normal without creating a guide or second tag", async () => {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "cabinet", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const slice = sliceModel(model, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES));
  const out = await runScript(example, { slice, values: {}, scriptHash: "sha256:perpendicular-tag" });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  withUpgradePolicy(() => true, () => {
    for (const batch of out.batches) {
      const result = executeCommand(model, batch);
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
  });
  const items = Object.values(model.elements).filter(e => e.kind === "drawing_item");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ shape: "tag", points: [{ x: 3000, y: 1000 }], tag: { template: "mark", leader: true } });
  expect(items[0]?.tag?.elbow).toBeUndefined();
});
