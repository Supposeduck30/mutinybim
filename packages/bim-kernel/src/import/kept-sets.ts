import { canonicalJson } from "../canonical";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId, IfcKeptProperty, IfcKeptScalar, IfcKeptSet, IfcKeptValue } from "../types";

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

/**
 * Fields the model works out from others whenever it lands or edits a record, by kind: a door's or window's place
 * on its wall follows its host and its offset, a tag's follows its target, a dimension measures what it points at.
 * Landing an import works them out again (a hosted opening's place to the wall's own rounding), so they are not part
 * of what the element is; the fields they follow are.
 */
const DERIVED: Readonly<Record<string, readonly string[]>> = { opening: ["position"], tag: ["position"], dimension: ["valueMm"] };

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

/** The element's own fields, without provenance, edit bookkeeping and what the model works out from the rest. */
function ownFields(el: BimElement): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  const recognised = Reflect.get(el, "classSource") === "recognised";
  const derived = DERIVED[el.kind];
  for (const [key, v] of Object.entries(el)) {
    if (NOT_FINGERPRINTED.has(key) || (recognised && key === "classId") || derived?.includes(key)) continue;
    rest[key] = v;
  }
  return rest;
}

/** The openings (doors, windows, holes) each host holds, by host id: built once per element record. */
const hostedIndex = new WeakMap<object, ReadonlyMap<ElementId, readonly BimElement[]>>();

/** The openings `elements` holds in `hostId`, in id order. */
export function hostedOpenings(elements: Readonly<Record<string, BimElement>> | readonly BimElement[], hostId: ElementId): readonly BimElement[] {
  let index = hostedIndex.get(elements);
  if (!index) {
    const byHost = new Map<ElementId, BimElement[]>();
    const openings = Array.isArray(elements) ? elements.filter((el) => el.kind === "opening") : elementsOfKind(elements as Readonly<Record<string, BimElement>>, "opening");
    for (const o of openings) {
      if (o.kind !== "opening" || ("deleted" in o && o.deleted)) continue;
      const list = byHost.get(o.hostId);
      if (list) list.push(o);
      else byHost.set(o.hostId, [o]);
    }
    for (const list of byHost.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    index = byHost;
    hostedIndex.set(elements, index);
  }
  return index.get(hostId) ?? [];
}

/**
 * A fingerprint of the element without its provenance, edit bookkeeping and derived fields, with the openings it
 * hosts (a door cut into a wall changes the wall's net area and volume): the same element gives the same text.
 */
export function keptSetsFingerprint(el: BimElement, hosted: readonly BimElement[] = []): string {
  const fields = ownFields(el);
  if (hosted.length > 0) fields["(hosts)"] = hosted.map(ownFields);
  return hash64(canonicalJson(fields));
}

/** The sets an element kept from the file it was imported from, or none. */
export function keptSetsOf(el: BimElement | undefined): readonly IfcKeptSet[] {
  if (!el || !("provenance" in el)) return [];
  const sets: unknown = el.provenance?.ifcSets;
  return Array.isArray(sets) ? (sets as readonly IfcKeptSet[]) : [];
}

/**
 * Whether the element still is what it was when it landed, with the same openings in it, so its kept quantity sets
 * (and the sizes among its kept properties) still describe it. `elements` is the model the element is in.
 */
export function keptSetsCurrent(el: BimElement, elements: Readonly<Record<string, BimElement>>): boolean {
  if (!("provenance" in el)) return false;
  const stamp = el.provenance?.ifcSetsOf;
  return typeof stamp === "string" && stamp === keptSetsFingerprint(el, hostedOpenings(elements, el.id));
}

/**
 * The record with the file's sets kept on it, stamped with its fingerprint and that of the openings it hosts among
 * `records` (the import's own records). Unchanged when there are none or it has no provenance.
 */
export function withKeptSets<T extends BimElement>(el: T, sets: readonly IfcKeptSet[] | undefined, records: readonly BimElement[] = []): T {
  if (!sets || sets.length === 0 || !("provenance" in el) || !el.provenance) return el;
  return { ...el, provenance: { ...el.provenance, ifcSets: sets, ifcSetsOf: keptSetsFingerprint(el, hostedOpenings(records, el.id)) } };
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
