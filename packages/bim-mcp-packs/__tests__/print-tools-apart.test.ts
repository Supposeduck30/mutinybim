/**
 * @jest-environment node
 *
 * `bim_print_sheet_pdf`, `bim_print_set_pdf`, `bim_issue_set` and the print
 * check of `bim_set_issue_status` around a drawing made apart: nothing written
 * or recorded when it is stopped, no approved issue stopped because its caller
 * left, and nothing handed over once the model server has closed the caller's
 * connection. `saved-prints-apart.test.ts` covers the drawing itself.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { RenderJobError, savedPrintsApart, savedPrintsHere, type BimCaller, type SavedPrints } from "@permitzip/bim-mcp";
import { starterModel, startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { AgentSession } from "@permitzip/bim-sync";
import type { IssuedSheetRecorder } from "../src/drawings/capabilities";
import { registerBimDrawingSetTools } from "../src/drawings/drawing-set";
import { localDrawingSetToolsHost, memoryDrawingSetFiles } from "../src/drawings/local";
import { localViewToolsHost } from "../src/views/local";
import { registerBimViewTools } from "../src/views/views";

const PROJECT = "00000000-0000-4000-8000-000000000001";
type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: { type: string; text?: string }[] }>;
const run = (model: ModelState, command: Command): ModelState => {
  const made = executeCommand(model, command);
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
};

describe("the tools", () => {
  const dir = mkdtempSync(join(tmpdir(), "prints-apart-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const servers: ReturnType<typeof startInMemoryModelServer>[] = [];
  afterEach(async () => { for (const server of servers.splice(0)) await server.close(); });

  /** The tools on a small model of two sheets, drawn by `prints`. Everything stored is in `files` and `sheets`. */
  async function tools(prints: SavedPrints) {
    const models = startInMemoryModelServer();
    servers.push(models);
    let two = starterModel("two");
    for (const number of ["A-1", "A-2"]) two = run(two, { type: "create_sheet", sheetId: number.toLowerCase(), number, name: `Sheet ${number}` });
    await models.seed(two);
    const files = memoryDrawingSetFiles();
    const sheets: string[] = [];
    const recorded: unknown[] = [];
    const reserved: string[] = [];
    const verify: IssuedSheetRecorder = {
      reserve: async (input) => { reserved.push(input.issueId); return Object.fromEntries(input.sheets.map((s) => [s.sheetId, `https://verify.test/${s.sheetId}`])); },
      record: async (input) => { recorded.push(input.issueId); return input.sheets.length; },
    };
    let drop: (() => void) | undefined;
    let reader: AgentSession | undefined;
    const caller = async () => ({
      runId: "run", userId: "u", agentName: "Agent",
      open: async (modelId: string) => {
        reader = await AgentSession.open({
          url: models.url, token: "local", modelId, actor: { kind: "agent", id: "a", name: "Agent" },
          socketFactory: (url: string, handlers: Parameters<typeof models.socketFactory>[1]) => {
            drop = () => handlers.onClose("access removed");
            return models.socketFactory(url, handlers);
          },
        });
        return reader;
      },
    }) as unknown as BimCaller;
    const handlers = new Map<string, Handler>();
    const server = { registerTool: (id: string, _config: unknown, handler: Handler) => handlers.set(id, handler) } as unknown as McpServer;
    const picture = jest.fn(async () => new Uint8Array());
    const sheetImages = () => ({ load: picture });
    registerBimViewTools(server, caller, { ...localViewToolsHost(dir), sheetImages, prints, storeSheetPdf: async (_e, _p, path) => { sheets.push(path); return { downloadUrl: "file:///s.pdf", expiresInSeconds: 300 }; } });
    registerBimDrawingSetTools(server, caller, { ...localDrawingSetToolsHost(dir), sheetImages, prints, setFiles: () => files, verify: async () => verify });
    const call = async (name: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) => {
      const answer = await handlers.get(name)!({ project_id: PROJECT, model_id: "two", ...args }, { signal });
      const text = answer.content[0]!.text!;
      return { isError: answer.isError === true, text, body: answer.isError ? {} : JSON.parse(text) as Record<string, unknown> };
    };
    const revision = async () => {
      const session = await AgentSession.open({ url: models.url, token: "local", modelId: "two", actor: { kind: "agent", id: "a", name: "Agent" }, socketFactory: models.socketFactory });
      try { return session.model().revision; } finally { session.close(); }
    };
    const saveElsewhere = async () => {
      const other = await AgentSession.open({ url: models.url, token: "local", modelId: "two", actor: { kind: "agent", id: "b", name: "Other" }, socketFactory: models.socketFactory });
      try {
        const saved = await other.edit({ type: "set_sheet_properties", sheetId: "a-1", name: "Changed meanwhile" }, { idempotencyKey: "00000000-0000-4000-8000-00000000000b", baseRevision: other.revision() });
        if (saved.status !== "saved") throw new Error(saved.message);
        const deadline = Date.now() + 2000;
        while (reader && reader.revision() < saved.revision && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
        expect(reader?.revision()).toBe(saved.revision);
      } finally { other.close(); }
    };
    return { call, picture, saveElsewhere, files: files.files, filed: files.filed, sheets, recorded, reserved, revision, drop: () => drop?.() };
  }

  it("draws apart unless the host says otherwise", () => {
    expect(localViewToolsHost(dir).prints).toBe(savedPrintsApart);
    expect(localDrawingSetToolsHost(dir).prints).toBe(savedPrintsApart);
  });

  it("stores and records nothing when a print is stopped", async () => {
    const stop = async () => { throw new RenderJobError("Printing the set ran past 120 s and was stopped. Nothing was printed."); };
    const t = await tools({ sheet: stop, set: stop, digests: stop, issue: stop });
    for (const [name, args] of [["bim_print_sheet_pdf", { sheet: "A-1" }], ["bim_print_set_pdf", {}], ["bim_set_issue_status", {}], ["bim_issue_set", { name: "Permit", expected_revision: await t.revision(), add_revision: { number: "1", date: "2026-12-01", description: "Permit" } }]] as const) {
      const before = await t.revision();
      const answer = await t.call(name, args);
      expect(answer).toMatchObject({ isError: true });
      expect(answer.text).toContain("ran past 120 s and was stopped. Nothing was printed.");
      expect(await t.revision()).toBe(before);
    }
    expect([t.files.size, t.filed.size, t.sheets.length, t.recorded.length, t.reserved.length]).toEqual([0, 0, 0, 0, 0]);
  }, 60_000);

  it("says the revision is saved when only the issue's drawing was stopped, and the same request finishes it once", async () => {
    let stops = 1;
    const t = await tools({ ...savedPrintsHere, issue: async (...args) => {
      if (stops-- > 0) throw new RenderJobError("Drawing the set to issue ran past 120 s and was stopped. Nothing was issued.");
      return savedPrintsHere.issue(...args);
    } });
    expect((await t.call("bim_print_set_pdf")).body).toMatchObject({ status: "printed" });
    const printed = t.files.size;
    const revision = await t.revision();
    const request = { name: "Permit", expected_revision: revision, add_revision: { number: "1", date: "2026-12-01", description: "Permit" } };
    const stopped = await t.call("bim_issue_set", request);
    expect(stopped.isError).toBe(true);
    expect(stopped.text).toContain(`Nothing was issued. Revision 1 is saved on the sheets at Rev ${revision + 1}: issue again with the same details to finish.`);
    expect([t.files.size, t.filed.size, t.recorded.length]).toEqual([printed, 0, 0]);
    const issued = await t.call("bim_issue_set", request);
    expect(issued.body).toMatchObject({ status: "issued", revision: revision + 1 });
    const again = await t.call("bim_issue_set", request);
    expect(again.body).toMatchObject({ status: "already_issued", issue_id: issued.body.issue_id, revision: revision + 1 });
    expect(t.filed.size).toBe(1);
    expect(new Set(t.reserved).size).toBe(1);
    expect(await t.revision()).toBe(revision + 1);
  }, 60_000);

  it("stops a sheet print and a check nobody waits for, and finishes a set print and an approved issue", async () => {
    const seen: Record<string, AbortSignal | undefined> = {};
    const t = await tools({
      sheet: (m, d, o) => { seen.sheet = o.signal; return savedPrintsHere.sheet(m, d, o); },
      set: (m, d, o) => { seen.set = o.signal; return savedPrintsHere.set(m, d, o); },
      digests: (m, d, o) => { seen.digests = o?.signal; return savedPrintsHere.digests(m, d, o); },
      issue: (m, s, d, o) => { seen.issue = o.signal; return savedPrintsHere.issue(m, s, d, o); },
    });
    const { signal } = new AbortController();
    await t.call("bim_print_sheet_pdf", { sheet: "A-1" }, signal);
    await t.call("bim_print_set_pdf", {}, signal);
    await t.call("bim_set_issue_status", {}, signal);
    expect(seen).toEqual({ sheet: signal, set: undefined, digests: signal });
    const gone = AbortSignal.abort();
    expect((await t.call("bim_issue_set", { name: "Permit", expected_revision: await t.revision() }, gone)).body).toMatchObject({ status: "issued" });
    expect(seen).toEqual({ sheet: signal, set: undefined, digests: undefined, issue: undefined });
  }, 60_000);

  it.each(["bim_set_issue_status", "bim_issue_set"])("refuses %s if a save lands during the print check", async (name) => {
    const t = await tools({ ...savedPrintsHere, digests: async (...args) => {
      const digests = await savedPrintsHere.digests(...args);
      await t.saveElsewhere();
      return digests;
    } });
    const answer = await t.call(name, name === "bim_issue_set" ? { name: "Permit", expected_revision: await t.revision(), accept_changes_since_print: true } : {});
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/someone saved changes/i);
    expect([t.files.size, t.reserved.length, t.recorded.length]).toEqual([0, 0, 0]);
  });

  it("does not read a picture after access ends while waiting to draw", async () => {
    const t = await tools({ ...savedPrintsHere, set: async (m, d, o) => {
      t.drop();
      await o.images.load("f-logo");
      return savedPrintsHere.set(m, d, o);
    } });
    expect((await t.call("bim_print_set_pdf")).text).toContain("access removed");
    expect(t.picture).not.toHaveBeenCalled();
    expect(t.files.size).toBe(0);
  });

  it("stops a cancelled check before returning a status", async () => {
    const cancel = new AbortController();
    const t = await tools({ ...savedPrintsHere, digests: async (...args) => {
      const digests = await savedPrintsHere.digests(...args);
      cancel.abort();
      return digests;
    } });
    const answer = await t.call("bim_set_issue_status", {}, cancel.signal);
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/was stopped/i);
  });

  it("hands nothing over when the caller's access ended while it was drawn", async () => {
    let drop = () => {};
    const then = async <T>(drawn: Promise<T>) => { const made = await drawn; drop(); return made; };
    const t = await tools({
      sheet: (...args) => then(savedPrintsHere.sheet(...args)),
      set: (...args) => then(savedPrintsHere.set(...args)),
      digests: savedPrintsHere.digests,
      issue: (...args) => then(savedPrintsHere.issue(...args)),
    });
    drop = t.drop;
    const revision = await t.revision();
    for (const [name, args] of [["bim_print_sheet_pdf", { sheet: "A-1" }], ["bim_print_set_pdf", {}], ["bim_issue_set", { name: "Permit", expected_revision: revision, accept_changes_since_print: true }]] as const) {
      const answer = await t.call(name, args);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain("access removed");
    }
    expect([t.files.size, t.filed.size, t.sheets.length, t.recorded.length]).toEqual([0, 0, 0, 0]);
  }, 60_000);
});
