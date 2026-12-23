import { asElementId, type BimElement, type Connection, type ElementId } from "../types";
import type { BranchMergeIntoInput, BranchMergeIntoPlan } from "./merge-into";
import { mergeDependencies } from "./merge-deps";
import { sameMergeContent } from "./merge";
import { mergeIncludeIdsSchema } from "./merge-types";

export class MergeSelectionError extends Error {}

/** Project the incoming delta only. Keep the complete target side for locks and retained dependents. */
export function selectedMergeInput(input: BranchMergeIntoInput, ids: readonly ElementId[]): BranchMergeIntoInput {
  if (!mergeIncludeIdsSchema.safeParse(ids).success) throw new MergeSelectionError("Supply 1 to 5,000 distinct element ids in includeIds.");
  const selected = new Set(ids);
  const changedOnSource = input.changedOnSource.filter(id => selected.has(id));
  const changed = new Set(changedOnSource);
  for (const id of selected) {
    if (!changed.has(id)) throw new MergeSelectionError(`The source has no change for ${id} since the merge base. Check includeIds.`);
  }
  for (const choice of input.resolutions ?? []) {
    if ("elementIds" in choice) throw new MergeSelectionError("Use individual resolutions with includeIds. Omit grouped choices.");
    if (!selected.has(asElementId(choice.elementId))) throw new MergeSelectionError(`The resolution for ${choice.elementId} is outside includeIds.`);
  }
  const together = (c: Connection) => {
    const a = selected.has(c.a.elementId);
    const b = selected.has(c.b.elementId);
    if (a !== b) throw new MergeSelectionError(`Select both ends of the changed connection between ${c.a.elementId} and ${c.b.elementId}.`);
    return a;
  };
  const { includeIds: _ids, settings: _settings, connections, ...rest } = input;
  return {
    ...rest,
    changedOnSource,
    ...(connections ? { connections: {
      target: connections.target,
      source: { added: connections.source.added.filter(together), removed: connections.source.removed.filter(together) },
    } } : {}),
  };
}

/** Use the same host, joint, document and removal dependencies as reviewed merges.
 * Check final writes, since a resolution can also leave a needed record out. */
export function verifySelectedWrites(input: BranchMergeIntoInput, plan: BranchMergeIntoPlan): void {
  const records = new Map<ElementId, BimElement | null>();
  const written = new Set(plan.writes.map(w => w.elementId));
  for (const id of input.changedOnSource) {
    if (!written.has(id) && !sameMergeContent(input.source(id), input.target(id))) records.set(id, input.source(id));
  }
  for (const w of plan.writes) records.set(w.elementId, w.record);
  const needs = mergeDependencies(records, { targetOf: input.target, connectionsOf: () => [] });
  for (const id of written) {
    const missing = needs.get(id)?.filter(ref => !written.has(ref));
    if (missing?.length) throw new MergeSelectionError(`${id} needs changes to ${missing.slice(0, 5).join(", ")}. Include the required records and preview again.`);
  }
}
