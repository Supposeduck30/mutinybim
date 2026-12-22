// SPDX-License-Identifier: Apache-2.0
import type { BimElement, Connection, ModelState } from "./types";

/** Same data, field for field. An absent field and an undefined one differ: when in doubt the arriving record is kept. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
  }
  return true;
}

/**
 * `next` with every record that `held` already has, field for field, replaced
 * by the held object. A model that arrives whole (another branch, a reconnect)
 * shares no object with the one before it, although nearly all of it is the
 * same; whatever keeps work per record, such as drawn solids, would start over.
 * The result says exactly what `next` says, in `next`'s order.
 */
export function shareUnchangedRecords(held: ModelState | null | undefined, next: ModelState): ModelState {
  if (!held || held === next) return next;
  const elements: Record<string, BimElement> = {};
  for (const [id, arrived] of Object.entries(next.elements)) {
    const known = held.elements[id];
    elements[id] = known && sameData(known, arrived) ? known : arrived;
  }
  const links = new Map(held.connections.map(link => [link.id, link]));
  const connections = next.connections.map((arrived): Connection => {
    const known = links.get(arrived.id);
    return known && sameData(known, arrived) ? known : arrived;
  });
  return {
    ...next, elements, connections,
    settings: sameData(held.settings, next.settings) ? held.settings : next.settings,
  };
}
