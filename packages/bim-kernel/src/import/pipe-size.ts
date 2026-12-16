import { activePackSet } from "../packs/scope";
import { pipeProductTable } from "../registry/pipe-product-point";
import { PIPE_MATERIAL_POINT, pipeMaterialRow, type PipeMaterialRow } from "../routing/pipe/material-rows";
import { runSizeSchema, type RunSize } from "../routing/types";
import type { ImportProduct } from "./types";

type MaterialMatch = { readonly material: PipeMaterialRow; readonly spec?: string };
const nameKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Match names the active material and product tables actually declare. An ambiguous name settles neither. */
function namedMaterial(name: string): MaterialMatch | null {
  const set = activePackSet();
  const names = set.memo("import.run-material-names", () => {
    const rows = new Map(set.items(PIPE_MATERIAL_POINT).map((material) => [material.id, material]));
    const byName = new Map<string, MaterialMatch | null>();
    const add = (name: string, match: MaterialMatch) => {
      const key = nameKey(name);
      if (!key) return;
      const was = byName.get(key);
      if (was === undefined) byName.set(key, match);
      else if (was && (was.material.id !== match.material.id || was.spec !== match.spec)) byName.set(key, null);
    };
    for (const material of rows.values()) {
      add(material.id, { material });
      add(material.label, { material });
    }
    for (const product of pipeProductTable(set).rows) {
      const material = rows.get(product.materialId);
      if (!material) continue;
      add(product.name, { material, spec: product.spec });
      if (product.specLabel) add(`${material.label} ${product.specLabel}`, { material, spec: product.spec });
    }
    return byName;
  });
  return names.get(nameKey(name)) ?? null;
}

/** How near a body's diameter must be to a listed nominal size to be read as drawn at it, mm. */
const DRAWN_NOMINAL_MM = 0.1;
/** How near a size label's nominal size must be to a listed one, mm (a label's inches, times 25.4). */
const LABEL_NOMINAL_MM = 0.01;

/**
 * A stated nominal diameter wins. A bare shape gives an outside diameter, which has to identify one listed size; when
 * it is no listed outside diameter, it may be exactly one listed nominal size (a body drawn at its nominal size).
 */
export function importedPipeSize(p: ImportProduct, outsideMm: number): RunSize | string {
  const stated = p.runSizing;
  const exactId = stated?.materialId?.trim() || stated?.material?.trim();
  const name = p.material?.trim();
  if (!exactId && !name) return "the file doesn't say what material it is made of";
  const match = name && !exactId ? namedMaterial(name) : null;
  const material = exactId ? pipeMaterialRow(exactId) : match?.material;
  if (!material) return `no material or product in this model matches its material "${exactId ?? name}"`;
  // An exported run can name the material's default product in its readable label without storing a spec.
  const spec = stated?.spec?.trim() || (exactId ? undefined : match?.spec);
  const materialId = material.id !== material.fallback ? material.id : undefined;
  const selection = { material: material.fallback, ...(materialId !== undefined ? { materialId } : {}), ...(spec !== undefined ? { spec } : {}) };
  let nominalMm = stated?.nominalMm;
  if (nominalMm !== undefined && stated?.nominalFromLabel) {
    // A size label is another tool's words for the size: kept only when the material lists that size, and the body is
    // drawn at its outside diameter (or at the nominal size itself), so the pipe here is as wide as the file draws it.
    const nominal = nominalMm;
    const product = pipeProductTable().ofSize(selection);
    const listed = product?.sizes.find((size) => Math.abs(size.nominalIn * 25.4 - nominal) < LABEL_NOMINAL_MM);
    if (!listed) return `the size its label gives isn't one this model lists for ${product?.name ?? material.label}`;
    if (Math.abs(listed.odMm - outsideMm) >= 1 && Math.abs(nominal - outsideMm) >= DRAWN_NOMINAL_MM) return "the size its label gives doesn't match how wide the file draws it";
  }
  if (nominalMm === undefined) {
    const product = pipeProductTable().ofSize(selection);
    const listed = product?.sizes.filter((size) => Math.abs(size.odMm - outsideMm) < 1);
    // A body no listed outside diameter fits may be drawn at its nominal size (some tools draw every pipe so): one listed nominal size it is exactly.
    const drawnNominal = listed?.length === 0 ? product?.sizes.filter((size) => Math.abs(size.nominalIn * 25.4 - outsideMm) < DRAWN_NOMINAL_MM) : undefined;
    const only = listed?.length === 1 ? listed[0] : drawnNominal?.length === 1 ? drawnNominal[0] : undefined;
    if (!only) return "the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material";
    nominalMm = Number((only.nominalIn * 25.4).toPrecision(15));
  }
  const size = runSizeSchema.safeParse({ shape: "pipe", nominalMm, ...selection });
  return size.success ? size.data : "the file's nominal diameter, material or product spec isn't a size this model can store";
}
