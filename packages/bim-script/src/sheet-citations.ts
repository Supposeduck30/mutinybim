// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";

/** Only explicit citations in editable instance text. A bare number can be a mark or a size. */
export function sheetCitationUpdates(model: ModelState, sheetId: string, number: string) {
  const sheet = model.elements[sheetId];
  const updates: { id: string; values: Record<string, string> }[] = [];
  if (sheet?.kind !== "sheet" || sheet.deleted || sheet.number.trim() === number.trim()) return updates;
  const literal = sheet.number.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!literal) return updates;
  // A suffix, decimal or detail path may identify a different drawing.
  const citation = new RegExp(`(\\bsheet\\s+)${literal}(?=$|[\\s,;:)]|[.!?](?=\\s|$))|(\\bsee\\s+)${literal}(?=\\s+notes?\\b)`, "gi");
  for (const part of Object.values(model.elements)) {
    if (part.kind !== "part" || part.deleted) continue;
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type" || type.deleted) continue;
    const values: Record<string, string> = {};
    for (const param of type.definition.instanceParams) {
      if (param.kind !== "text" || param.formula) continue;
      const value = part.values[param.name];
      if (typeof value !== "string") continue;
      const next = value.replace(citation, (_, sheetPrefix, seePrefix) => (sheetPrefix ?? seePrefix) + number.trim());
      if (next !== value) values[param.name] = next;
    }
    if (Object.keys(values).length) updates.push({ id: part.id, values });
  }
  return updates.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
