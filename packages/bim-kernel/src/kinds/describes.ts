import { elementKindTable } from "../registry/element-kind-point";
import { recordsOfKinds } from "../store";
import type { BimElement } from "../types";

/**
 * Records about other elements (`ElementKindItem.describes`), found before one
 * of those elements goes. Hosted items (`hostId`) go with their host; these
 * may also stay and be given to something else, so every delete says which
 * they are.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Records that name an element in `ids` and are not in it themselves, in id order. */
export function recordsDescribing(elements: Elements, ids: ReadonlySet<string>): readonly BimElement[] {
  if (ids.size === 0) return [];
  const table = elementKindTable();
  const kinds = table.kinds.filter((kind) => table.row(kind)?.describes !== undefined);
  return recordsOfKinds(elements, kinds)
    .filter((el) => !ids.has(el.id) && (table.row(el.kind)?.describes?.(el) ?? []).some((id) => ids.has(id)))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** One record in words: what its kind is called and what its tag prints. */
export function describedRecordWords(el: BimElement): string {
  const row = elementKindTable().row(el.kind);
  return `${row ? row.label.toLowerCase() : el.kind.replace(/_/g, " ")} ${row?.tagText?.(el, {}) ?? el.id}`;
}

/** The first five by name, and that there are more. */
export function describedRecordList(records: readonly BimElement[]): string {
  return `${records.slice(0, 5).map(describedRecordWords).join(", ")}${records.length > 5 ? ", …" : ""}`;
}
