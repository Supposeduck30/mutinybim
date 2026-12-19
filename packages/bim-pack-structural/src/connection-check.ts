// SPDX-License-Identifier: Apache-2.0
import { hostedIds, isLiveElement, unitSystemOf, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import {
  CONNECTION, CONNECTION_TYPE, connectionIssuesOf, connectionsOn, readConnection, unconnectedEndIssue, unconnectedEnds,
  type StructuralConnection,
} from "./connections";

export const CONNECTION_RULE_ID = "struct.connection";

type Model = Pick<ModelState, "elements">;

/** Where a joint sits in plan: its member's end (a beam's start or end, a column's position). */
export function jointPoint(model: Model, c: Pick<StructuralConnection, "hostId" | "end">): Vec2 | null {
  const member = model.elements[c.hostId];
  if (!isLiveElement(member)) return null;
  if (member.kind === "beam") return c.end === "start" ? member.start : member.end;
  if (member.kind === "column") return member.position;
  return null;
}

/** The records one connection's answer depends on: its member, support, type, the type's detail and its member's other connections. */
function inputs(model: Model, c: StructuralConnection): string[] {
  const ids = new Set([c.hostId, c.supportId, c.typeId]);
  const type = model.elements[c.typeId] as { readonly detailViewId?: unknown } | undefined;
  if (typeof type?.detailViewId === "string") ids.add(type.detailViewId);
  for (const other of hostedIds(model.elements, c.hostId)) ids.add(other);
  return [...ids];
}

/**
 * `struct.connection`: one rule over every connection record. A connection
 * whose member, support, type or detail is gone; a design force over the
 * joint's capacity (pieces × the type's capacity per piece); and the other end
 * of a connected member left with no connection. Members with no connection at
 * all are never flagged: a model that records none is not asked to.
 */
export const CONNECTION_RULE: RuleDef = {
  id: CONNECTION_RULE_ID, version: 1, title: "A structural connection is incomplete or over its capacity",
  pack: "struct", severity: "warning", scope: "element", kinds: [CONNECTION],
  // A type's capacity or a member's other end changes this rule's answer for connections nowhere near the edit.
  reads: [CONNECTION_TYPE, "beam", "column", "wall", "slab", "component", "view"],
  dependencyIds(model, el) {
    const c = readConnection(el);
    return c ? inputs(model, c) : [];
  },
  partialReadIssue(model, el, scope) {
    const c = readConnection(el);
    if (!c) return null;
    const kinds: Record<string, string> = { [c.hostId]: c.memberKind, [c.supportId]: c.supportKind, [c.typeId]: CONNECTION_TYPE };
    for (const [id, kind] of Object.entries(kinds)) {
      if (!model.elements[id] && !scope.holdsAll(kind)) return `Include "${id}" in reads.ids or read all of kind "${kind}" to check this connection.`;
    }
    if (!scope.holdsAll(CONNECTION)) return `Read all of kind "${CONNECTION}" to check the member's other end.`;
    return null;
  },
  run(ctx, el) {
    const c = readConnection(el);
    if (!c || !isLiveElement(el)) return;
    const model = ctx.model;
    const units = unitSystemOf(model);
    const member = model.elements[c.hostId];
    const level = ctx.levelNameOf(isLiveElement(member) ? member : el);
    const ft = (mm: number) => to(qty("length", mm, "mm"), "ft");
    const emit = (issue: { code: string; severity: "error" | "warning"; elementIds: readonly string[]; message: string }, subject: string, end = c.end) => {
      const p = jointPoint(model, { hostId: c.hostId, end }) ?? { x: 0, y: 0 };
      ctx.emit({
        rule: CONNECTION_RULE_ID, severity: issue.severity, subject, elementIds: issue.elementIds, message: issue.message,
        at: { level, x_ft: ft(p.x), y_ft: ft(p.y), z_ft: ft(ctx.elevationOfLevel(level) ?? 0) },
      });
    };
    for (const issue of connectionIssuesOf(model.elements, c, units)) emit(issue, `${c.id}/${issue.code}`);
    if (!isLiveElement(member)) return;
    // The other end, reported once: by the first connection (by id) on the member.
    const first = connectionsOn(model.elements, c.hostId).map((x) => x.id).sort()[0];
    if (first !== c.id) return;
    for (const end of unconnectedEnds(model.elements, c.hostId)) emit(unconnectedEndIssue(model.elements, c.hostId, end), `${c.hostId}/${end}/unconnected`, end);
  },
};

