/**
 * @jest-environment node
 *
 * #302: the core reads see what feeds what. Circuits are served-from links
 * (`service_link`): the summary lists them with their source, positions,
 * member count and (from the add-on that owns them) connected load; a
 * device's read says which one serves it instead of "free"; a link's own read
 * gives its source, positions and members. Built from the electrical-room
 * example, as an agent finds it after running it.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES, KIT_RECIPES } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { declaredReads, runExample } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");

type Facts = Record<string, string | number | boolean>;
type Row = { id: string; kind: string; facts: Facts };

describe("core reads see circuits (#302)", () => {
  let model: ModelState;
  let models: LocalModelServer;
  let client: Client;

  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] };
    return JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
  };
  const rows = async (args: Record<string, unknown>): Promise<Row[]> => (await call("bim_query_elements", { model_id: "er", ...args })).rows as Row[];
  const links = () => Object.values(model.elements).filter((e) => e.kind === "service_link");
  const panel = () => Object.values(model.elements).find((e) => e.kind === "part" && e.mark === "LP-1");

  beforeAll(async () => {
    ({ model } = await runExample(KIT_EXAMPLE_SOURCES["electrical-room"] ?? "", { repoRoot: REPO_ROOT, modelId: "er" }));
    models = startInMemoryModelServer();
    await models.seed(model);
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "reads-see-circuits", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  }, 120_000);
  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("the summary lists LP-1's two circuits: slot, member count and connected load (5 and 6 receptacles, 1,980 VA in all)", async () => {
    expect(links()).toHaveLength(2);
    const summary = await call("bim_model_summary", { model_id: "er" });
    const listed = summary.serviceLinks as { rows: Facts[]; count: number };
    expect(listed.count).toBe(2);
    const byName = Object.fromEntries(listed.rows.map((r) => [r.name, r]));
    expect(Object.keys(byName).sort()).toEqual(["LP-1-1", "LP-1-3"]);
    expect(byName["LP-1-1"]).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 1", members: 5, description: "Bedroom receptacles", breaker_a: 20, connected_load_complete: true, connected_load_va: 900 });
    expect(byName["LP-1-3"]).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 3", members: 6, description: "Living room receptacles", connected_load_va: 1080 });
    for (const r of listed.rows) expect(typeof r.id).toBe("string");
    // Members by count only: the ids are one bim_query_elements away, and the summary stays small.
    expect(JSON.stringify(listed)).not.toMatch(/ghost-/);
  }, 60_000);

  it("a receptacle's read names the circuit it is on, panel and slot, instead of free", async () => {
    const [first] = links();
    if (first?.kind !== "service_link") throw new Error("no circuit");
    const member = first.members[0]?.elementId ?? "";
    const [row] = await rows({ ids: [member] });
    expect(row?.facts.connector_power).toMatch(/^Power \(electrical, power\): served by LP-1-[13] \(ckt:/);
    expect(row?.facts.connector_power).not.toMatch(/free/);
    expect(row?.facts.circuit).toMatch(/^LP-1-[13]: panel LP-1, slot [13]$/);
  }, 60_000);

  it("a circuit record's read gives its panel, slot and members", async () => {
    const [found] = await rows({ kinds: ["service_link"] }).then((rs) => rs.filter((r) => r.facts.name === "LP-1-3"));
    const link = links().find((l) => l.id === found?.id);
    if (link?.kind !== "service_link") throw new Error("no LP-1-3");
    expect(found?.facts).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 3", members: 6, connected_load_complete: true, connected_load_va: 1080, breaker_a: 20 });
    expect(String(found?.facts.member_ids).split(", ")).toEqual(link.members.map((m) => m.elementId));
  }, 60_000);

  it("the panel's read lists the circuits it feeds", async () => {
    const [row] = await rows({ ids: [panel()?.id ?? ""] });
    expect(row?.facts.feeds).toBe("LP-1-1, LP-1-3");
  }, 60_000);

  it("the reference's worked example lists the devices on each circuit of LP-1 through ctx.model, changing nothing", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    if (!recipe) throw new Error("no recipe");
    const reads = declaredReads(recipe.example);
    expect((reads as { kinds?: string[] }).kinds).toContain("service_catalog");
    const answer = await call("bim_run_script", { model_id: "er", script: { source: recipe.example, reads } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [circuits, total] = answer.report as { label: string; value: unknown }[];
    expect(circuits?.value).toEqual([
      expect.objectContaining({ slots: "1", devices: 5, connectedVa: 900 }),
      expect.objectContaining({ slots: "3", devices: 6, connectedVa: 1080 }),
    ]);
    expect(total).toEqual({ label: "LP-1 connected load, VA", value: 1980 });
  }, 120_000);

  it("the recipe includes service_catalog so catalog-backed loads without instance VA resolve accurately", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    if (!recipe) throw new Error("no recipe");
    const elements: Record<string, ModelState["elements"][string]> = { ...model.elements };
    const [firstLink] = Object.values(elements).filter((e) => e.kind === "service_link");
    if (firstLink?.kind !== "service_link") throw new Error("no circuit");
    const firstDeviceId = firstLink.members[0]?.elementId ?? "";
    const firstDevice = elements[firstDeviceId];
    if (firstDevice?.kind !== "part") throw new Error("no device");
    // Clear instance/type load on this receptacle so its load comes solely from the connection_type catalog entry.
    elements[firstDeviceId] = { ...firstDevice, values: { ...firstDevice.values, load_va: 0, connection_type: "E.05" } };
    elements["etype:connection:E.05"] = {
      id: "etype:connection:E.05",
      kind: "service_catalog",
      version: 1,
      authoredRev: {},
      partition: { level: "*", zone: "*", discipline: "general" },
      trade: "electrical",
      entry: { type: "connection_type", designator: "E.05", description: "Reach-in freezer", connection: "5-20R", loadVa: 1320, voltage: 120, poles: 1, loadClass: "kitchen", continuous: false, comments: "" },
    } as ModelState["elements"][string];
    const cloned: ModelState = { ...model, modelId: "er-cat", elements };
    await models.seed(cloned);
    const answer = await call("bim_run_script", { model_id: "er-cat", script: { source: recipe.example, reads: declaredReads(recipe.example) } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [, total] = answer.report as { label: string; value: unknown }[];
    // 10 unchanged 180 VA receptacles (1,800 VA) + 1 catalog-backed E.05 device (1,320 VA) = 3,120 VA.
    expect(total).toEqual({ label: "LP-1 connected load, VA", value: 3120 });
  }, 120_000);
});
