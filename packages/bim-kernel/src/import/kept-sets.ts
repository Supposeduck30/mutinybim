import { canonicalJson } from "../canonical";
import type { BimElement, IfcKeptProperty, IfcKeptScalar, IfcKeptSet, IfcKeptValue } from "../types";

/**
 * The property and quantity sets an imported object keeps when it converts to a native element
 * (`ImportProvenance.ifcSets`): every set the file gave it, as the file wrote it. The model's own fields are read from
 * some of them on import, and the exporter writes the model's own values over a kept one of the same set and name.
 *
 * A quantity set describes the shape the object had in the file. The element carries a fingerprint of itself as it
 * landed (`ifcSetsOf`); once an edit changes it, its kept quantities no longer describe it, so they are not written
 * to IFC again. Its kept property sets are: they describe what it is, not its size.
 */

/**
 * Fields an edit, a landing or a record upgrade changes without changing what the element is: its edit bookkeeping,
 * its schema version, and a class the upgrade fills in from recognition (`classSource: "recognised"`; such a class
 * follows the fields, so a change of class shows in them).
 */
const NOT_FINGERPRINTED: ReadonlySet<string> = new Set(["provenance", "version", "authoredRev", "valueBasis", "locked", "schemaVersion", "classSource"]);

/** FNV-1a over the text, twice with different seeds: 64 bits, base 36. */
function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193 + 0x100);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

/** A fingerprint of the element without its provenance and edit bookkeeping: the same element gives the same text. */
export function keptSetsFingerprint(el: BimElement): string {
  const rest: Record<string, unknown> = {};
  const recognised = Reflect.get(el, "classSource") === "recognised";
  for (const [key, v] of Object.entries(el)) if (!NOT_FINGERPRINTED.has(key) && !(recognised && key === "classId")) rest[key] = v;
  return hash64(canonicalJson(rest));
}

/** The sets an element kept from the file it was imported from, or none. */
export function keptSetsOf(el: BimElement | undefined): readonly IfcKeptSet[] {
  if (!el || !("provenance" in el)) return [];
  const sets: unknown = el.provenance?.ifcSets;
  return Array.isArray(sets) ? (sets as readonly IfcKeptSet[]) : [];
}

/** Whether the element still is what it was when it landed, so its kept quantity sets still describe it. */
export function keptSetsCurrent(el: BimElement): boolean {
  if (!("provenance" in el)) return false;
  const stamp = el.provenance?.ifcSetsOf;
  return typeof stamp === "string" && stamp === keptSetsFingerprint(el);
}

/** The record with the file's sets kept on it, stamped with its fingerprint. Unchanged when there are none or it has no provenance. */
export function withKeptSets<T extends BimElement>(el: T, sets: readonly IfcKeptSet[] | undefined): T {
  if (!sets || sets.length === 0 || !("provenance" in el) || !el.provenance) return el;
  return { ...el, provenance: { ...el.provenance, ifcSets: sets, ifcSetsOf: keptSetsFingerprint(el) } };
}

/** The kept property (or quantity) of a set by name, or null. */
export function keptProperty(sets: readonly IfcKeptSet[], set: string, name: string): IfcKeptProperty | null {
  for (const s of sets) {
    if (s.name !== set) continue;
    const found = s.properties.find((p) => p.name === name);
    if (found) return found;
  }
  return null;
}

const scalarText = (x: IfcKeptScalar | null): string => (x === null ? "unknown" : typeof x === "boolean" ? (x ? "true" : "false") : String(x));
const withUnit = (text: string, unit: string | undefined): string => (unit ? `${text} ${unit}` : text);

/** A kept value in a few plain words, for a table or a report: "2 HR", "Paint, Sealer", "-3 to 5 mm", "125 → 33; 500 → 41". */
export function keptValueText(v: IfcKeptValue): string {
  switch (v.kind) {
    case "single":
      return withUnit(scalarText(v.value), typeof v.value === "number" ? v.unit : undefined);
    case "list":
      return withUnit(v.values.map(scalarText).join(", "), v.unit);
    case "bounded": {
      const range = v.lower !== undefined && v.upper !== undefined ? `${scalarText(v.lower)} to ${scalarText(v.upper)}`
        : v.lower !== undefined ? `at least ${scalarText(v.lower)}` : v.upper !== undefined ? `at most ${scalarText(v.upper)}` : "";
      const set = v.setPoint !== undefined ? `set point ${scalarText(v.setPoint)}` : "";
      return withUnit([range, set].filter(Boolean).join(", "), v.unit);
    }
    case "enumerated":
      return `${v.values.map(scalarText).join(", ")}${v.enumeration ? ` (of ${v.enumeration.choices.map(scalarText).join(", ")})` : ""}`;
    case "table":
      return v.defining.map((d, i) => `${withUnit(scalarText(d), v.definingMeasure?.unit)} → ${withUnit(scalarText(v.defined[i] ?? null), v.definedMeasure?.unit)}`).join("; ");
    case "complex":
      return v.properties.map((p) => `${p.name}: ${keptValueText(p.value)}`).join("; ");
    case "quantity":
      return withUnit(String(v.value), v.unit);
  }
}
