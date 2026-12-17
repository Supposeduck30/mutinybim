import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { ROOT_LINEAGE_ID } from "@permitzip/bim-kernel/lineages";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { SHOWCASE_CLOSABLE_BRANCH } from "@permitzip/bim-first-party/seed";
import { SHOWCASE_COPIES, seedShowcaseCopies } from "../src/showcase-copies";

/**
 * `npm run demo` opens the Showcase Campus with four working copies: a
 * private MEP option, a contractor coordination copy, a clean owner
 * review copy and a finished MEP test branch for the G-707 close walkthrough. Main is the design record and never changes when a copy does.
 */
describe("Showcase working copies", () => {
  test("seeds each copy once, edits only the copy, and leaves Main as it was", async () => {
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel("showcase-copies-test"));
    const before = await host.main.sequencer.head();
    const made = await seedShowcaseCopies(host, () => "2026-12-05T00:00:00.000Z");
    expect(made.map((c) => c.name)).toEqual(SHOWCASE_COPIES.map((c) => c.name));
    expect(await seedShowcaseCopies(host)).toEqual([]);

    const after = await host.main.sequencer.head();
    expect(after.revision).toBe(before.revision);
    expect(after.elements["dc-crah-1"]).toEqual(before.elements["dc-crah-1"]);

    const rows = await host.registry.rows(before.modelId);
    const option = rows.find((r) => r.lineage.name === "MEP option: 2N CRAH study")!;
    expect(option.lineage.role).toBe("private_option");
    expect(option.lineage.parent).toEqual({ lineageId: ROOT_LINEAGE_ID, revision: before.revision });
    expect(option.lineage.owner).toEqual({ party: "firm:mep-eor" });

    const optionHead = await (await host.open(made[0]!.modelId))!.sequencer.head();
    const crah = optionHead.elements["dc-crah-1"] as { values?: Record<string, unknown> };
    expect(crah.values?.serves).toBe("Data Hall 01 (2N option, study only)");

    const owner = await (await host.open(made[2]!.modelId))!.sequencer.head();
    expect(owner.elements["dc-crah-1"]).toEqual(before.elements["dc-crah-1"]);
  });

  test("seeds the G-707 test branch open, and closing it keeps its history (#1244)", async () => {
    const host = await InMemoryBranchHost.start(createShowcaseDemoModel("showcase-close-test"));
    const base = (await host.main.sequencer.head()).modelId;
    const made = await seedShowcaseCopies(host, () => "2026-12-05T00:00:00.000Z");
    const seeded = made.find((c) => c.name === SHOWCASE_CLOSABLE_BRANCH)!;
    const listed = (await host.registry.list(base)).find((b) => b.name === SHOWCASE_CLOSABLE_BRANCH)!;
    expect(listed).toMatchObject({ modelId: seeded.modelId, state: "open" });
    const head = await (await host.open(seeded.modelId))!.sequencer.head();
    expect((head.elements["dc-crah-1"] as { values?: Record<string, unknown> }).values?.serves).toBe("Data Hall 01 (test: carried into the unified set)");

    await expect(host.registry.close(seeded.modelId)).resolves.toMatchObject({ state: "closed" });
    expect((await host.registry.list(base)).find((b) => b.modelId === seeded.modelId)).toMatchObject({ state: "closed" });
    const kept = await (await host.open(seeded.modelId))!.sequencer.head();
    expect(kept.revision).toBe(head.revision);
    expect(kept.elements["dc-crah-1"]).toEqual(head.elements["dc-crah-1"]);
  });
});
