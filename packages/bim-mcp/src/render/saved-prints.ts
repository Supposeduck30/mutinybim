// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { buildSheetSceneFor, canonicalJson, withCategoryRegistry, type CategoryRegistry, type ModelState, type SheetDrawOptions, type ViewBackgrounds } from "@permitzip/bim-kernel";
import type { IssuedSetFiles, RenderedDrawingSet, SheetDigest, SheetImageSource } from "@permitzip/bim-sheets";

/**
 * What the opt-in print and issue tools draw from a saved model: one sheet's
 * PDF, a whole set's, how each sheet draws now (for the check against the last
 * print), and an issue's files. The tools do everything else: who may read or
 * issue, linked plans, the revision row, Verify codes and every file written.
 * So a server can draw in a process of its own (`savedPrintsApart` in
 * `views.ts`) and store the same bytes.
 */

/** The sheets to draw, in order, and what every one of them is drawn with. */
export interface SheetsDrawing {
  readonly sheetIds: readonly string[];
  /** The title block's fallbacks. */
  readonly title: Pick<SheetDrawOptions, "projectName" | "projectNumber" | "firmName">;
  /** Linked plans by view id, as the caller may see them. */
  readonly backgrounds: ViewBackgrounds;
}

interface SetFile {
  /** The PDF's own title. */
  readonly pdfTitle: string;
  readonly renderer: string;
  /** Directory of the note fonts. */
  readonly fontDir: string;
}

export interface SetPrintDrawing extends SheetsDrawing, SetFile {
  readonly snapshotSha256: string;
}

export interface SetIssueDrawing extends SheetsDrawing, SetFile {
  readonly issueId: string;
  readonly name: string;
  readonly issuedBy: string;
  readonly capturedAt: string;
  /** The Verify link to print on each sheet, by sheet id. */
  readonly sheetCodes?: Readonly<Record<string, string>>;
}

export interface SheetPrintDrawing {
  readonly sheetId: string;
  readonly number: string;
  readonly title: SheetsDrawing["title"];
  readonly fontDir: string;
}

export interface PrintedSheet {
  readonly bytes: Uint8Array;
  readonly printNotes: readonly string[];
}

export interface PrintedSet extends Pick<RenderedDrawingSet, "pdf" | "sheets" | "printNotes"> {
  /** How each sheet drew, for the next issue to compare with. */
  readonly digests: readonly SheetDigest[];
}

export interface PrintOptions {
  /** Pictures placed on the sheets, loaded as each is drawn. */
  readonly images: SheetImageSource;
  /** Aborts when nobody waits for the drawing any more. Leave it out for work that must finish. */
  readonly signal?: AbortSignal;
}

export interface SavedPrints {
  /** `categories`: the built-in ones, or a firm library's. */
  sheet(model: ModelState, drawing: SheetPrintDrawing, opts: PrintOptions & { readonly categories: CategoryRegistry }): Promise<PrintedSheet>;
  set(model: ModelState, drawing: SetPrintDrawing, opts: PrintOptions): Promise<PrintedSet>;
  digests(model: ModelState, drawing: SheetsDrawing, opts?: Pick<PrintOptions, "signal">): Promise<readonly SheetDigest[]>;
  /**
   * Draws an issue from its captured model and nothing else. `captured` is `snapshotText` parsed.
   * `sheetFiles` are each sheet's own PDF, only when there are Verify codes to record them under.
   */
  issue(captured: ModelState, snapshotText: string, drawing: SetIssueDrawing, opts: PrintOptions): Promise<IssuedSetFiles>;
}

/** Draws in this process, on the calling thread: for an embedding host or a test, never a server with others to answer. */
export const savedPrintsHere: SavedPrints = {
  async sheet(model, { sheetId, number, title, fontDir }, { categories, images }) {
    const { nodeNoteFonts, renderSheetPdf, sheetPrintNotes } = await import("@permitzip/bim-sheets");
    const scene = withCategoryRegistry(categories, () => buildSheetSceneFor(model, sheetId, title));
    const snapshotSha256 = createHash("sha256").update(canonicalJson({ modelId: model.modelId, revision: model.revision, sheetId })).digest("hex");
    const pdf = await renderSheetPdf(scene, { title: number, modelRevision: model.revision, snapshotSha256, renderer: "mutinybim-mcp" }, nodeNoteFonts(fontDir), images);
    return { bytes: pdf.bytes, printNotes: sheetPrintNotes(model, sheetId, number, pdf) };
  },
  async set(model, drawing, { images }) {
    const { nodeNoteFonts, renderDrawingSet, setDrawOptions, sheetDigests } = await import("@permitzip/bim-sheets");
    const { sheetIds, title, backgrounds, pdfTitle, renderer, fontDir, snapshotSha256 } = drawing;
    const { pdf, sheets, printNotes } = await renderDrawingSet(model, { ...title, backgrounds, sheets: sheetIds, title: pdfTitle, renderer, snapshotSha256, noteFonts: nodeNoteFonts(fontDir), images });
    return { pdf, sheets, printNotes, digests: sheetDigests(model, sheetIds, setDrawOptions({ ...title, backgrounds })) };
  },
  async digests(model, { sheetIds, title, backgrounds }) {
    const { setDrawOptions, sheetDigests } = await import("@permitzip/bim-sheets");
    return sheetDigests(model, sheetIds, setDrawOptions({ ...title, backgrounds }));
  },
  async issue(_captured, snapshotText, drawing, { images }) {
    const { issueDrawingSet, nodeNoteFonts } = await import("@permitzip/bim-sheets");
    const { sheetIds, title, backgrounds, pdfTitle, renderer, fontDir, issueId, name, issuedBy, capturedAt, sheetCodes } = drawing;
    const files = await issueDrawingSet(snapshotText, {
      ...title, backgrounds, sheets: sheetIds, title: pdfTitle, renderer, issueId, name, issuedBy, capturedAt,
      noteFonts: nodeNoteFonts(fontDir), images, ...(sheetCodes ? { sheetCodes } : {}),
    });
    return sheetCodes ? files : { ...files, sheetFiles: [] };
  },
};
