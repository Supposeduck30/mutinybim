import { activePackSet } from "../packs/scope";
import { pipeProductTable } from "../registry/pipe-product-point";
import { PIPE_MATERIAL_POINT, pipeMaterialRow, type PipeMaterialRow } from "../routing/pipe/material-rows";
import { runSizeSchema, type RunSize } from "../routing/types";
import type { ImportRuleContext } from "./rule-point";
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

/** How near a size label's nominal size must be to a listed one, mm (a label's inches, times 25.4). */
const LABEL_NOMINAL_MM = 0.01;
/** Use the existing outside-diameter match tolerance for bare and labelled geometry alike. */
const OUTSIDE_MM = 1;

/** A stated nominal diameter wins. Otherwise preserve the drawn outside diameter of a listed size. */
export function importedPipeSize(p: ImportProduct, outsideMm: number, review?: ImportRuleContext["reviewPipeSize"]): RunSize | string {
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
    // A label alone never authorizes a change to the drawn body.
    const nominal = nominalMm;
    const product = pipeProductTable().ofSize(selection);
    const listed = product?.sizes.find((size) => Math.abs(size.nominalIn * 25.4 - nominal) < LABEL_NOMINAL_MM);
    if (!listed) return `the size its label gives isn't one this model lists for ${product?.name ?? material.label}`;
    if (!Number.isFinite(outsideMm) || outsideMm <= 0 || Math.abs(listed.odMm - outsideMm) >= OUTSIDE_MM) {
      const tolerance = product?.nominalBodyReviewToleranceMm;
      const eligible = product && tolerance !== undefined && Number.isFinite(tolerance) && tolerance >= 0
        && outsideMm > 0 && Number.isFinite(listed.odMm) && listed.odMm > outsideMm
        && Math.abs(outsideMm - nominal) <= tolerance + 1e-9;
      // A changed product, wall or OD invalidates the previous choice even for the same source.
      if (!eligible || !review?.(JSON.stringify([product.id, product.spec, nominal, listed.odMm, listed.wallMm]),
        product.name, nominal, listed.odMm, outsideMm)) {
        return "the size its label gives doesn't match how wide the file draws it";
      }
    }
  }
  if (nominalMm === undefined) {
    const product = pipeProductTable().ofSize(selection);
    const listed = product?.sizes.filter((size) => Math.abs(size.odMm - outsideMm) < OUTSIDE_MM);
    const only = listed?.length === 1 ? listed[0] : undefined;
    if (!only) return "the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material";
    nominalMm = Number((only.nominalIn * 25.4).toPrecision(15));
  }
  const size = runSizeSchema.safeParse({ shape: "pipe", nominalMm, ...selection });
  return size.success ? size.data : "the file's nominal diameter, material or product spec isn't a size this model can store";
}
