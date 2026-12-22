/**
 * @jest-environment node
 *
 * What the opt-in print and issue tools draw (`SavedPrints`), in a process
 * apart: the same files byte for byte, pictures read by the server as the
 * caller, limits in plain words, and a server that still answers meanwhile.
 * `print-tools-apart.test.ts` covers the tools themselves.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildCategoryRegistry, builtinCategoryRegistry, builtinRegistry, canonicalJson, executeCommand, type Command, type ModelState, type ViewBackgrounds } from "@permitzip/bim-kernel";
import { savedPrintsHere, ViewRenderers, type SavedPrints } from "@permitzip/bim-mcp";
import { NOTE_FONTS_DIR } from "../src/views/views";
import { loadSolidEngine } from "../../bim-mcp/src/render/solid-engine";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const until = async (ready: () => boolean) => {
  while (!ready()) await new Promise((next) => setTimeout(next, 10));
};
const run = (model: ModelState, command: Command): ModelState => {
  const made = executeCommand(model, command);
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
};
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

const cut: ViewBackgrounds[string] = [{
  pen: "heavy", tone: "ink",
  plan: {
    id: "link", source: { file: "fixture.ifc", sha256: "abc" }, level: { name: "Level 1", elevationMm: 0 }, cutHeightMm: 1200,
    bounds: { min: { x: 0, y: 0 }, max: { x: 20000, y: 15000 } },
    layers: [{ id: "wall", discipline: "architecture", kind: "cut", category: "wall", segments: [0, 7500, 20000, 7500] }],
    labels: [],
  },
}];

let model: ModelState;
beforeAll(async () => {
  await loadSolidEngine();
  // M-101 with a picture kept in the host's files, which only the server may read.
  model = run(createShowcaseDemoModel("prints"), {
    type: "add_drawing_item", itemId: "logo", ownerId: "sheet-m101", shape: "figure", points: [{ x: 30, y: 30 }, { x: 60, y: 50 }],
    figure: { kind: "image", image: { fileId: "f-logo", name: "Firm logo.png", mime: "image/png" } },
  });
}, 120_000);

describe("the renderer itself", () => {
  const renderers = new ViewRenderers({ printTimeoutMs: 110_000 });
  afterAll(() => renderers.close());
  const images = { load: async () => new Uint8Array(PNG) };
  const drawing = { sheetIds: ["sheet-m101", "sheet-a201", "sheet-p101"], title: { projectName: "P", projectNumber: "7", firmName: "F" }, backgrounds: { "view-mech-l1": cut } };
  const file = { pdfTitle: "Set", renderer: "test", fontDir: NOTE_FONTS_DIR };

  it("prints a sheet the same, with a firm's own classes and a picture loaded here", async () => {
    const classes = builtinRegistry().extend()
      .addClass({ id: "firm.diffuser", label: "Firm diffuser", discipline: "mechanical", parent: "mep.air_terminal", recognize: { partCategories: ["air_terminal"] }, source: "library:firm@1" })
      .build();
    const view = model.elements["view-mech-l1"];
    if (view?.kind !== "view") throw new Error("The Showcase has no mechanical plan");
    const { viewTemplateId: _template, ...props } = view.props ?? {};
    const styled: ModelState = { ...model, elements: { ...model.elements, [view.id]: { ...view, props: { ...props, categoryOverrides: { "firm.diffuser": { visible: false } } } } } };
    const sheet = { sheetId: "sheet-m101", number: "M-101", title: drawing.title, fontDir: NOTE_FONTS_DIR };
    const categories = buildCategoryRegistry({ classes });
    const loaded: string[] = [];
    const counting = { load: async (id: string) => (loaded.push(id), new Uint8Array(PNG)) };
    const here = await savedPrintsHere.sheet(styled, sheet, { categories, images });
    const apart = await renderers.prints.sheet(styled, sheet, { categories, images: counting });
    const builtIn = await renderers.prints.sheet(styled, sheet, { categories: builtinCategoryRegistry(), images });
    expect(loaded).toEqual(["f-logo"]);
    expect(sha(apart.bytes)).toBe(sha(here.bytes));
    expect(apart.printNotes).toEqual(here.printNotes);
    expect(sha(builtIn.bytes)).not.toBe(sha(here.bytes));
  }, 120_000);

  it("prints a set the same, and records how each sheet drew the same, linked plans included", async () => {
    const set = { ...drawing, ...file, snapshotSha256: "x" };
    const here = await savedPrintsHere.set(model, set, { images });
    const apart = await renderers.prints.set(model, set, { images });
    expect(sha(apart.pdf.bytes)).toBe(sha(here.pdf.bytes));
    expect({ ...apart, pdf: { ...apart.pdf, bytes: null } }).toEqual({ ...here, pdf: { ...here.pdf, bytes: null } });
    expect(await renderers.prints.digests(model, drawing)).toEqual(here.digests);
    const unlinked = await renderers.prints.digests(model, { ...drawing, backgrounds: {} });
    expect(unlinked).not.toEqual(here.digests);
  }, 120_000);

  it("draws an issue the same: snapshot, PDF, manifest, and each sheet's own PDF with its Verify code", async () => {
    const text = canonicalJson(model);
    const issue = { ...drawing, ...file, issueId: "0123456789ab", name: "Permit", issuedBy: "u", capturedAt: "2026-01-01T00:00:00.000Z" };
    const captured = () => JSON.parse(text) as ModelState;
    const plain = ({ manifest: { renderedAt: _when, ...manifest }, ...files }: Awaited<ReturnType<SavedPrints["issue"]>>) => ({
      manifest, snapshot: { ...files.snapshot, text: sha(files.snapshot.text) }, pdf: { ...files.pdf, bytes: sha(files.pdf.bytes) },
      sheetFiles: files.sheetFiles.map((f) => ({ ...f, bytes: sha(f.bytes) })),
    });
    const sheetCodes = Object.fromEntries(drawing.sheetIds.map((id) => [id, `https://verify.test/${id}`]));
    const here = plain(await savedPrintsHere.issue(captured(), text, { ...issue, sheetCodes }, { images }));
    expect(plain(await renderers.prints.issue(captured(), text, { ...issue, sheetCodes }, { images }))).toEqual(here);
    expect(here.sheetFiles).toHaveLength(3);
    // Without codes nobody stores the separate sheets, so they don't come back.
    const uncoded = await renderers.prints.issue(captured(), text, issue, { images });
    expect(uncoded.sheetFiles).toEqual([]);
    expect(uncoded.snapshot.sha256).toBe(sha(uncoded.snapshot.text));
    // A model that isn't the captured text is never issued under its digest.
    await expect(renderers.prints.issue({ ...captured(), modelId: "another" }, text, issue, { images })).rejects.toThrow("different copy of the model than the one captured. Nothing was issued.");
  }, 120_000);

  it("refuses a picture the caller may not read in the same words", async () => {
    const refused = { images: { load: async () => { throw new Error("You can't open this file."); } } };
    const set = { ...drawing, ...file, snapshotSha256: "x" };
    const words = "The picture Firm logo.png couldn't be loaded for printing: You can't open this file.";
    await expect(savedPrintsHere.set(model, set, refused)).rejects.toThrow(words);
    await expect(renderers.prints.set(model, set, refused)).rejects.toThrow(words);
    // A host can deny access before it starts an asynchronous file read.
    const immediate = { images: { load: () => { throw new Error("You can't open this file."); } } };
    await expect(renderers.prints.set(model, set, immediate)).rejects.toThrow(words);
  }, 120_000);

  it("lets the server answer others while a set prints", async () => {
    let last = performance.now();
    let longest = 0;
    const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
    try {
      const sheetIds = Object.values(model.elements).filter((e) => e.kind === "sheet").slice(0, 10).map((e) => String(e.id));
      const printed = await renderers.prints.set(model, { ...drawing, ...file, sheetIds, snapshotSha256: "x" }, { images });
      expect(printed.sheets).toHaveLength(10);
      // The hosted health check allows 5 s.
      expect(longest).toBeLessThan(2_500);
    } finally {
      clearInterval(beat);
    }
  }, 120_000);
});

describe("limits, with a stand-in for the renderer", () => {
  const children: ChildProcess[] = [];
  const pools: ViewRenderers[] = [];
  const pool = (limits: ConstructorParameters<typeof ViewRenderers>[0], onDraw = "") => {
    const made = new ViewRenderers(limits, () => {
      const child = spawn(process.execPath, ["-e", `process.on("message", (m) => { if (m.draw) { ${onDraw} } }); process.on("disconnect", () => process.exit(0));`], { stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
      children.push(child);
      return child;
    });
    pools.push(made);
    return made;
  };
  afterEach(() => {
    for (const p of pools.splice(0)) p.close();
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });
  const small = (): ModelState => ({ ...model, elements: {} });
  const images = { load: async () => new Uint8Array(PNG) };
  const set = (n: number) => ({ sheetIds: Array.from({ length: n }, (_, i) => `s${i}`), title: { projectName: "P" }, backgrounds: {}, pdfTitle: "T", renderer: "r", fontDir: "", snapshotSha256: "x" });

  it("gives a set longer for more sheets, up to a ceiling, and says what was stopped", async () => {
    const limits = { printTimeoutMs: 300, setSheetMs: 100, setTimeoutMs: 900 };
    const words = (n: number) => pool(limits).prints.set(small(), set(n), { images }).catch((err: Error) => err.message);
    const [one, five, hundred] = await Promise.all([words(1), words(5), words(100)]);
    expect(one).toMatch(/^Printing the set ran past 0\.3 s and was stopped\. Nothing was printed\. Choose fewer sheets/);
    expect(five).toContain("ran past 0.5 s");
    expect(hundred).toContain("ran past 0.9 s");
    await expect(pool(limits).prints.digests(small(), set(1))).rejects.toThrow("Checking how the sheets draw now ran past 0.3 s and was stopped. Nothing was issued.");
    await expect(pool(limits).prints.issue(small(), "{}", { ...set(1), issueId: "i", name: "n", issuedBy: "u", capturedAt: "c" }, { images })).rejects.toThrow("Drawing the set to issue ran past 0.3 s and was stopped. Nothing was issued.");
    await until(() => children.every((c) => c.exitCode !== null || c.signalCode !== null));
  }, 30_000);

  it("stops a cancelled print and a crashed one in words", async () => {
    const cancel = new AbortController();
    const waiting = pool({ printTimeoutMs: 20_000 }).prints.set(small(), set(1), { images, signal: cancel.signal });
    await until(() => children.length === 1);
    cancel.abort();
    await expect(waiting).rejects.toThrow("Printing the set was stopped: nobody was waiting for it any more. Nothing was printed.");
    await expect(pool({ printTimeoutMs: 20_000 }, 'process.kill(process.pid, "SIGKILL")').prints.set(small(), set(1), { images })).rejects.toThrow("The system stopped the view renderer (SIGKILL), possibly because of memory pressure. Nothing was printed.");
  }, 30_000);
});
