/**
 * @jest-environment node
 *
 * A branch arrives as a whole model. What it has in common with the model
 * shown until then keeps its records, so the screen redraws what differs; what
 * differs is never taken for the same.
 */
import type { Actor, Command, ModelState } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { SyncClient, type HubConnection, type InMemoryBranchHost } from "../src";
import { settle, startHost } from "./support/b8-branch-host";

const sam: Actor = { id: "sam", name: "Sam", kind: "human" };

async function show(host: InMemoryBranchHost, modelId: string, id: string, previous?: ModelState) {
  const { hub } = (await host.open(modelId))!;
  const conn: HubConnection = { id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient({ send: data => void hub.handle(conn, data), close: () => hub.leave(conn) }, sam, {}, 60_000,
    { clientSessionId: `${id}-session`, meter: null, modelId, ...(previous ? { previous } : {}) });
  hub.join(conn, { actorId: sam.id, canWrite: true });
  client.opened();
  await settle();
  return client;
}

test("a switched-to branch keeps the records it shares, and an element edited once on each side is the branch's own", async () => {
  const host = await startHost(createDemoModel("site-1"));
  const main = host.main.sequencer;
  expect(await main.submit({ idempotencyKey: "first-level", baseRevision: (await main.head()).revision, actor: sam, command: { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 9000 } })).toMatchObject({ status: "committed" });
  const branch = await host.registry.create({ baseModelId: "site-1", baseRevision: (await main.head()).revision, createdBy: sam.id, name: "Study" });
  const raise = (elevationMm: number): Command => ({ type: "update_level", levelId: "roof", elevationMm });
  const edit = async (on: string, command: Command) => {
    const { sequencer } = (await host.open(on))!;
    expect(await sequencer.submit({ idempotencyKey: `edit-${on}`, baseRevision: (await sequencer.head()).revision, actor: sam, command })).toMatchObject({ status: "committed" });
  };
  await edit("site-1", raise(123));
  await edit(branch.modelId, raise(456));

  const shown = (await show(host, "site-1", "a")).view()!;
  const client = await show(host, branch.modelId, "b", shown);
  const there = client.view()!;
  const saved = await (await host.open(branch.modelId))!.sequencer.head();
  expect(there.modelId).toBe(branch.modelId);
  expect(JSON.parse(JSON.stringify(there.elements))).toEqual(JSON.parse(JSON.stringify(saved.elements)));
  // Both records are at the same version, and they are not the same.
  expect(there.elements.roof!.version).toBe(shown.elements.roof!.version);
  const differs = Object.keys(there.elements).filter(id => there.elements[id] !== shown.elements[id]);
  expect(differs).toEqual(["roof"]);
  expect(there.elements.roof).toMatchObject({ elevationMm: 456 });

  // The first model is not held on to or read again: a later full copy is compared with what this client shows.
  client.closed();
  const { hub } = (await host.open(branch.modelId))!;
  const again: HubConnection = { id: "b", send: (data: string) => client.receive(data) };
  hub.join(again, { actorId: sam.id, canWrite: true });
  client.opened();
  await settle();
  expect(client.view()!.elements.roof).toBe(there.elements.roof);
});
