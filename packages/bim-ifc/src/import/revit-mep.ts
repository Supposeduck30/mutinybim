import type { ImportGroup, ParamValue } from "@permitzip/bim-kernel";

/**
 * What Revit writes on each pipe, duct and fitting in its own property sets, read where the IFC objects for it are
 * missing. Revit's IFC2X3 export often writes no system (no IfcDistributionSystem, no IfcRelAssignsToGroup) and no
 * material association for a run, but every piece carries the system it is in and the pipe's material as plain
 * properties: "System Name" and "System Classification" (an older export: "System Type") in its "Mechanical" set
 * ("PSet_Revit_Mechanical").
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
