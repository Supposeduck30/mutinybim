import type { ImportGroup, ParamValue } from "@permitzip/bim-kernel";

/**
 * What Revit writes on each pipe, duct and fitting in its own property sets, read where the IFC objects for it are
 * missing. Revit's IFC2X3 export often writes no system (no IfcDistributionSystem, no IfcRelAssignsToGroup) and no
 * material association for a run, but every piece carries the system it is in and the pipe's material as plain
 * properties: "System Name" and "System Classification" (an older export: "System Type") in its "Mechanical" set
 * ("PSet_Revit_Mechanical"), and "Material" there or in its type's ("PSet_Revit_Type_Mechanical").
 */

type Sets = Readonly<Record<string, Readonly<Record<string, ParamValue>>>>;

const MECHANICAL_SET = /^(?:PSet_Revit_)?(?:Type_)?Mechanical$/i;
/** Revit's word for a piece that is in no system. */
const NO_SYSTEM = /^(?:undefined|none|)$/i;
/** Revit names a system type after its kind: "Piping System: Sanitary 1", "Duct System: Supply Air". */
const SYSTEM_TYPE_PREFIX = /^(?:piping|duct)\s+system\s*:\s*/i;

/** The words a group made from these properties is said to come from, for the import report. */
export const REVIT_SYSTEM_WORDS = "the system name its pieces carry in their Revit property sets";

function text(sets: Sets, key: string): string | null {
  for (const [set, values] of Object.entries(sets)) {
    if (!MECHANICAL_SET.test(set)) continue;
    const v = values[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** The system a piece's Revit properties put it in: its name and its classification. Null when they put it in none, or in more than one. */
export function revitSystemOf(sets: Sets): { readonly name: string; readonly classification: string } | null {
  const named = text(sets, "System Name");
  const typeWords = text(sets, "System Type")?.replace(SYSTEM_TYPE_PREFIX, "") ?? null;
  // An older export has no classification: its "System Type" is the classification.
  const classification = text(sets, "System Classification") ?? typeWords;
  if (classification === null || NO_SYSTEM.test(classification)) return null;
  const name = named && !NO_SYSTEM.test(named) ? named : classification;
  // Equipment in several systems lists them all, joined by commas: no one system to put it in.
  if (name.includes(",") || classification.includes(",")) return null;
  return { name, classification };
}

/** The made-up group's id: not an IFC GlobalId (a space can't be in one), so it never stands for one on export. */
export function revitSystemKey(system: { readonly name: string; readonly classification: string }): string {
  return `revit system: ${system.classification} / ${system.name}`;
}

/** A group for a system the file has no object for, made from what its members' Revit properties name. */
export function revitSystemGroup(system: { readonly name: string; readonly classification: string }, memberIds: readonly string[]): ImportGroup {
  return { sourceId: revitSystemKey(system), entity: "IfcDistributionSystem", name: system.name, predefinedType: null, objectType: system.classification, memberIds, madeFrom: REVIT_SYSTEM_WORDS };
}

/**
 * Revit's material words for a pipe, as the material id the pipe catalogs use. Revit's pipe types say "Plastic",
 * "Carbon Steel" or "Copper"; "Plastic" is taken as PVC (the plastic Revit's own pipe types are, schedule 40), and
 * the importer says so. A word not listed here is left for the importer to match by name, or to say it doesn't.
 */
const PIPE_MATERIALS: Readonly<Record<string, string>> = {
  plastic: "pvc",
  pvc: "pvc",
  cpvc: "cpvc",
  abs: "abs",
  pex: "pex",
  copper: "copper",
  "carbon steel": "steel",
  steel: "steel",
  "black steel": "black_steel",
  galvanized: "galvanized",
  "galvanized steel": "galvanized",
  "cast iron": "cast_iron",
};

/**
 * A pipe's material as its Revit properties name it: the file's own words, and the catalog's id for them when they
 * are among Revit's words above (null: match them by name). Null when they name none.
 */
export function revitPipeMaterialOf(sets: Sets): { readonly material: string | null; readonly words: string } | null {
  const words = text(sets, "Material");
  if (!words || /^(?:material|n\/a|<by category>)$/i.test(words)) return null;
  const key = words.toLowerCase().replace(/\s+/g, " ");
  return { material: PIPE_MATERIALS[key] ?? null, words };
}

/** Where a straight run piece's length is stated: the standard base quantities, then Revit's own dimensions. */
const RUN_LENGTH_SETS = [/^Qto_(?:Pipe|Duct)SegmentBaseQuantities$/, /^(?:PSet_Revit_)?Dimensions$/i];

/**
 * The length the file states for a straight run piece, mm, from its lengths whose unit the reader settled (metres,
 * by set and property): a standard base quantity's "Length", else Revit's "Length" in its "Dimensions" set. Absent:
 * neither says.
 */
export function statedRunLengthMm(lengths: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined): number | undefined {
  if (!lengths) return undefined;
  for (const set of RUN_LENGTH_SETS) {
    for (const [name, values] of Object.entries(lengths)) {
      const m = set.test(name) ? values.Length : undefined;
      if (typeof m === "number" && Number.isFinite(m) && m > 0) return Number((m * 1000).toPrecision(12));
    }
  }
  return undefined;
}

/** Revit's pipe size label, in its "Dimensions" set: "15 mmø" (a metric project's DN), or `1/2"ø`, `1 1/2"ø`. */
const SIZE_SET = /^(?:PSet_Revit_)?Dimensions$/i;
/** The label's size and unit, the "ø" after it (or the file's escape for it, `\X\F8`) left aside. */
const SIZE_LABEL = /^\s*(?:(\d+(?:\.\d+)?)\s*mm|(?:(\d+)\s+)?(\d+)(?:\/(\d+))?\s*")\s*(?:ø|Ø|\\X\\F8|\\X\\D8|\\X2\\00F8\\X0\\)?\s*$/;
/** The nominal pipe size, inches, of each metric DN a Revit metric project names it by. */
const DN_INCHES: Readonly<Record<string, number>> = {
  6: 1 / 8, 8: 1 / 4, 10: 3 / 8, 15: 1 / 2, 20: 3 / 4, 25: 1, 32: 1.25, 40: 1.5, 50: 2, 65: 2.5, 80: 3, 90: 3.5,
  100: 4, 125: 5, 150: 6, 200: 8, 250: 10, 300: 12, 350: 14, 400: 16,
};

/**
 * A pipe's nominal size, mm (inches × 25.4, as the model stores it), from the size label Revit writes on it, or
 * undefined when it writes none this reads: a label of several sizes (a fitting's), or a DN with no inch size.
 */
export function revitNominalMm(sets: Sets): number | undefined {
  for (const [set, values] of Object.entries(sets)) {
    if (!SIZE_SET.test(set)) continue;
    const label = values.Size;
    const m = typeof label === "string" ? SIZE_LABEL.exec(label) : null;
    if (!m) continue;
    const inches = m[1] !== undefined ? DN_INCHES[Number(m[1])] : Number(m[2] ?? 0) + (m[4] !== undefined ? Number(m[3]) / Number(m[4]) : Number(m[3]));
    if (inches !== undefined && inches > 0) return Number((inches * 25.4).toPrecision(15));
  }
  return undefined;
}
