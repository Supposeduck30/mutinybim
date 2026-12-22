/**
 * @jest-environment node
 *
 * `mutiny ... --apply` on a saved native model asks at the terminal. With no
 * terminal nobody was asked, so nothing lands and the answer never says the
 * person declined.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { APPROVAL_UNANSWERED } from "@permitzip/bim-mcp";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { nativeModel } from "../src/native";

let mockModels: LocalModelServer;
jest.mock("@permitzip/bim-mcp/local", () => ({
  ...jest.requireActual<typeof import("@permitzip/bim-mcp/local")>("@permitzip/bim-mcp/local"),
  remoteModelServer: () => mockModels,
}));

const SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.edit({ type: "create_level", levelId: "level-cli", name: "Level CLI", elevationMm: 9000 });
} });`;

it("lands nothing and reports no decline when there is no terminal to ask at", async () => {
  installFirstPartyAddOns();
  mockModels = startInMemoryModelServer();
  await mockModels.seed(starterModel("demo"));
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  const client = new Client({ name: "native-approval-test", version: "1" }, { capabilities: { elicitation: {} } });
  const dispose = await nativeModel("http://127.0.0.1:1", "token", "person-1", "demo").connect(client, resolve(__dirname, "../../.."), true);
  try {
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text) as Record<string, unknown>;
    const preview = await call("bim_run_script", { model_id: "demo", script: { source: SOURCE } });
    const before = await mockModels.head("demo");
    expect(await call("bim_apply_output", (preview.apply_with as { args: Record<string, unknown> }).args)).toMatchObject({ status: "not_approved", message: APPROVAL_UNANSWERED, nothing_changed: true });
    expect(await mockModels.head("demo")).toEqual(before);
  } finally {
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
    else Reflect.deleteProperty(process.stdin, "isTTY");
    await client.close();
    dispose?.();
    await mockModels.close();
  }
}, 60_000);
