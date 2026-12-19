// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, calloutHead, draftElements, elementLevel, finish, guard, hostedIds, isLiveElement, recordsOfKinds, refuse, TrackedReader,
  type BimElement, type ElementKindItem, type ModelState,
} from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";

/**
 * Structural connections: the joint where one member's end meets what carries
 * it (a double tee stem on a girder ledge, a tee on a bearing wall or a
 * cast-in-place beam; later a steel shear tab or a column base plate).
 *
 * - `struct.connection_type` is a connection a person designs once and
 *   repeats: its mark (`UT-1`), the pieces it is made of (embeds, studs,
 *   welds, a bearing pad), its capacity per piece and the drafting detail
 *   view that draws it.
 * - `struct.connection` is one joint: the member it belongs to (`hostId`, so
 *   it follows the member through the kernel's delete policy: refuse and
 *   disconnect keep the member while it has connections, cascade deletes
 *   them with it), which end, the support it joins and how many pieces of
 *   the type sit there, with the joint's design forces.
 *
 * Both are intent records: values with no geometry of their own. Where a
 * joint sits is read from its member's end. Capacities and demands are SI
 * (newtons), shown in the model's units.
 */

export const CONNECTION_TYPE = "struct.connection_type";
export const CONNECTION = "struct.connection";
export const CREATE_CONNECTION_TYPE = "struct.create_connection_type";
export const UPDATE_CONNECTION_TYPE = "struct.update_connection_type";
export const CREATE_CONNECTION = "struct.create_connection";
export const UPDATE_CONNECTION = "struct.update_connection";

/** Kinds a connection can belong to (whose end it connects). */
export const CONNECTED_MEMBER_KINDS = ["beam", "column"] as const;
/** Kinds that can carry a connected end. A footing is a `component`. */
export const CONNECTION_SUPPORT_KINDS = ["beam", "column", "wall", "slab", "component"] as const;
/** Every kind the schedule and the check read. */
export const CONNECTION_READ_KINDS = [CONNECTION, CONNECTION_TYPE, ...new Set([...CONNECTED_MEMBER_KINDS, ...CONNECTION_SUPPORT_KINDS]), "level", "view"] as const;

const id = z.string().trim().min(1).max(200);
const force = z.number({ message: "Give a capacity in newtons." }).finite().positive({ message: "Give capacities as positive numbers of newtons." }).max(1e9);
const text = (max: number) => z.string().trim().min(1).max(max);
const component = z.object({
  /** What the piece is: `embed`, `stud`, `weld`, `bearing_pad`, `bolt`, `plate`, `anchor` or another word. */
  role: z.string().trim().min(1).max(40).regex(/^[a-z][a-z0-9_]*$/, "a lower-case word (embed, weld, bearing_pad)"),
  description: text(200),
  count: z.number().int().positive().max(1000).optional(),
  /** A weld's leg, a bolt's or stud's diameter, a plate's thickness. */
  sizeMm: z.number().finite().positive().max(10_000).optional(),
  /** A weld's or stud's length. */
  lengthMm: z.number().finite().positive().max(100_000).optional(),
}).strict();
const capacity = z.object({ tensionN: force.optional(), shearN: force.optional() }).strict();
const load = z.number({ message: "Give a design force in newtons." }).finite().nonnegative({ message: "Give design forces as zero or positive numbers of newtons." }).max(1e9);
const demand = z.object({ tensionN: load.optional(), shearN: load.optional() }).strict();

const typeFields = {
  mark: text(40),
  name: text(200).optional(),
  components: z.array(component).max(30).optional(),
  /** Per piece: a joint with `count` pieces carries `count` times this. */
  capacity: capacity.optional(),
  /** Where the capacity comes from, in words a checker can follow. */
  basis: text(300).optional(),
  detailViewId: id.optional(),
};
const typeRecord = z.object({ kind: z.literal(CONNECTION_TYPE), id, ...typeFields });
const createTypeCommand = z.object({ type: z.literal(CREATE_CONNECTION_TYPE), id, ...typeFields }).strict();
const updateTypeCommand = z.object({
  type: z.literal(UPDATE_CONNECTION_TYPE), id,
  mark: typeFields.mark.optional(), name: typeFields.name.nullable(), components: typeFields.components,
  capacity: capacity.nullable().optional(), basis: typeFields.basis.nullable(), detailViewId: id.nullable().optional(),
}).strict();

const ends = z.enum(["start", "end"]);
const connectionFields = {
  end: ends,
  supportId: id,
  typeId: id,
  count: z.number().int().positive().max(100).optional(),
  demand: demand.optional(),
};
// `memberKind`/`supportKind` remember which kinds a partial read must hold before calling one missing.
const connectionRecord = z.object({ kind: z.literal(CONNECTION), id, hostId: id, memberKind: id, supportKind: id, ...connectionFields });
const createCommand = z.object({ type: z.literal(CREATE_CONNECTION), id, memberId: id, ...connectionFields }).strict();
const updateCommand = z.object({
  type: z.literal(UPDATE_CONNECTION), id,
  supportId: id.optional(), typeId: id.optional(), count: connectionFields.count, demand: demand.nullable().optional(),
}).strict();

export type ConnectionComponent = z.output<typeof component>;
export type ConnectionType = z.output<typeof typeRecord>;
export type StructuralConnection = z.output<typeof connectionRecord>;
export type MemberEnd = z.output<typeof ends>;

export function readConnectionType(el: object | undefined): ConnectionType | null {
  if (!el) return null;
  const r = typeRecord.safeParse(el);
  return r.success ? r.data : null;
}

export function readConnection(el: object | undefined): StructuralConnection | null {
  if (!el) return null;
  const r = connectionRecord.safeParse(el);
  return r.success ? r.data : null;
}

export const CONNECTION_TYPE_ROW: ElementKindItem = {
  kind: CONNECTION_TYPE,
  label: "Connection type",
  nature: "intent",
  upgrade: { newForOlderPeers: true },
  read: (el) => readConnectionType(el) ? { ok: true } : { ok: false, reason: "Give the connection type a mark (UT-1) and its pieces." },
};

export const CONNECTION_ROW: ElementKindItem = {
  kind: CONNECTION,
  label: "Structural connection",
  nature: "intent",
  upgrade: { newForOlderPeers: true },
  read: (el) => readConnection(el) ? { ok: true } : { ok: false, reason: "Name the member, its end, the support and the connection type." },
};

type Elements = Readonly<Record<string, BimElement>>;

const isMemberKind = (kind: string) => (CONNECTED_MEMBER_KINDS as readonly string[]).includes(kind);
const isSupportKind = (kind: string) => (CONNECTION_SUPPORT_KINDS as readonly string[]).includes(kind);
const viewTakesDetail = (el: BimElement) => el.kind === "view" && el.viewType !== "schedule" && el.viewType !== "three_d";

/** Every connection type in the record, by id. */
export function connectionTypes(elements: Elements): ConnectionType[] {
  return recordsOfKinds(elements, [CONNECTION_TYPE]).flatMap((el) => readConnectionType(el) ?? []);
}

/** Every connection in the record. */
export function connections(elements: Elements): StructuralConnection[] {
  return recordsOfKinds(elements, [CONNECTION]).flatMap((el) => readConnection(el) ?? []);
}

/** The connections on one member (its hosted connection records), cheap: the kernel's hosted index. */
export function connectionsOn(elements: Elements, memberId: string): StructuralConnection[] {
  return hostedIds(elements, memberId).flatMap((hid) => readConnection(elements[hid]) ?? []);
}

function refuseMarkTaken(reader: TrackedReader, mark: string, except?: string): void {
  for (const t of connectionTypes(reader.model.elements)) {
    if (t.id !== except && t.mark.toLowerCase() === mark.toLowerCase()) refuse("already_exists", `Connection type ${t.mark} already exists. Choose another mark, or place ${t.mark} where it is needed.`, [asElementId(t.id)]);
  }
}

function refuseDetail(reader: TrackedReader, viewId: string | undefined | null): void {
  if (!viewId) return;
  const view = reader.find(asElementId(viewId));
  if (!isLiveElement(view) || !viewTakesDetail(view)) refuse("element_not_found", `Choose the drafting or detail view that draws this connection. ${viewId} is not one.`);
}

export const CREATE_CONNECTION_TYPE_COMMAND: PackCommandDef = {
  type: CREATE_CONNECTION_TYPE,
  schema: createTypeCommand,
  execute(model, input) {
    return guard(() => {
      const parsed = createTypeCommand.safeParse(input);
      if (!parsed.success) refuse("invalid_value", `Give the connection type a mark, its pieces and positive capacities in newtons. ${parsed.error.issues[0]?.message ?? ""}`.trim());
      const { type: _t, id: rawId, ...fields } = parsed.data;
      const reader = new TrackedReader(model);
      const key = asElementId(rawId);
      if (reader.find(key)) refuse("already_exists", "Choose another connection type ID.", [key]);
      refuseMarkTaken(reader, fields.mark);
      refuseDetail(reader, fields.detailViewId);
      const working = draftElements(model.elements);
      working[key] = { kind: CONNECTION_TYPE, id: key, version: 0, authoredRev: {}, ...fields } as unknown as BimElement;
      return finish(reader, working, [key], [], () => [], { summary: [`Defined connection type ${fields.mark}.`] });
    });
  },
};

export const UPDATE_CONNECTION_TYPE_COMMAND: PackCommandDef = {
  type: UPDATE_CONNECTION_TYPE,
  schema: updateTypeCommand,
  execute(model, input) {
    return guard(() => {
      const parsed = updateTypeCommand.safeParse(input);
      if (!parsed.success) refuse("invalid_value", `Name the connection type and what changes. ${parsed.error.issues[0]?.message ?? ""}`.trim());
      const c = parsed.data;
      const reader = new TrackedReader(model);
      const key = asElementId(c.id);
      const current = readConnectionType(reader.find(key));
      if (!current) refuse("element_not_found", `${c.id} is not a connection type.`, [key]);
      if (c.mark !== undefined) refuseMarkTaken(reader, c.mark, c.id);
      refuseDetail(reader, c.detailViewId);
      const next: Record<string, unknown> = { ...(reader.get(key) as object) };
      for (const field of ["mark", "name", "components", "capacity", "basis", "detailViewId"] as const) {
        const v = c[field];
        if (v === undefined) continue;
        if (v === null) delete next[field];
        else next[field] = v;
      }
      const working = draftElements(model.elements);
      working[key] = next as unknown as BimElement;
      return finish(reader, working, [key], [], () => [], { summary: [`Changed connection type ${String(next.mark)}.`] });
    });
  },
};

function checkJoint(reader: TrackedReader, memberId: string, end: MemberEnd, supportId: string, typeId: string, except?: string) {
  const member = reader.find(asElementId(memberId));
  if (!isLiveElement(member)) refuse("element_not_found", `Choose an existing beam or column. ${memberId} is not in the model.`);
  if (!isMemberKind(member.kind)) refuse("wrong_kind", `A connection belongs to a beam or column end. ${memberId} is a ${member.kind.replace(/_/g, " ")}.`, [member.id]);
  if (supportId === memberId) refuse("invalid_value", "Choose the member that carries this end, not the member itself.", [member.id]);
  const support = reader.find(asElementId(supportId));
  if (!isLiveElement(support)) refuse("element_not_found", `Choose an existing support. ${supportId} is not in the model.`);
  if (!isSupportKind(support.kind)) refuse("wrong_kind", `A connection joins its end to a beam, column, wall, slab or footing. ${supportId} is a ${support.kind.replace(/_/g, " ")}.`, [support.id]);
  if (!readConnectionType(reader.find(asElementId(typeId)))) refuse("element_not_found", `${typeId} is not a connection type. Define it first (building.connectionType).`);
  const twin = connectionsOn(reader.model.elements, memberId).find((x) => x.id !== except && x.end === end && x.supportId === supportId);
  if (twin) refuse("already_exists", `The ${end} of ${memberId} is already connected to ${supportId} (${twin.id}). Change that connection instead.`, [asElementId(twin.id)]);
  return { member, support };
}

export const CREATE_CONNECTION_COMMAND: PackCommandDef = {
  type: CREATE_CONNECTION,
  schema: createCommand,
  execute(model, input) {
    return guard(() => {
      const parsed = createCommand.safeParse(input);
      if (!parsed.success) refuse("invalid_value", `Name the member, its end (start or end), the support and the connection type. ${parsed.error.issues[0]?.message ?? ""}`.trim());
      const { id: rawId, memberId, end, supportId, typeId, count, demand } = parsed.data;
      const reader = new TrackedReader(model);
      const key = asElementId(rawId);
      if (reader.find(key)) refuse("already_exists", "Choose another connection ID.", [key]);
      const { member, support } = checkJoint(reader, memberId, end, supportId, typeId);
      const working = draftElements(model.elements);
      working[key] = {
        kind: CONNECTION, id: key, version: 0, authoredRev: {},
        hostId: memberId, memberKind: member.kind, end, supportId, supportKind: support.kind, typeId,
        ...(count !== undefined && count !== 1 && { count }),
        ...(demand && (demand.tensionN !== undefined || demand.shearN !== undefined) && { demand }),
        ...(member.partition && { partition: member.partition }),
      } as unknown as BimElement;
      return finish(reader, working, [key], [], () => [], { summary: [`Connected the ${end} of ${memberId} to ${supportId}.`] });
    });
  },
};

export const UPDATE_CONNECTION_COMMAND: PackCommandDef = {
  type: UPDATE_CONNECTION,
  schema: updateCommand,
  execute(model, input) {
    return guard(() => {
      const parsed = updateCommand.safeParse(input);
      if (!parsed.success) refuse("invalid_value", `Name the connection and what changes. ${parsed.error.issues[0]?.message ?? ""}`.trim());
      const c = parsed.data;
      const reader = new TrackedReader(model);
      const key = asElementId(c.id);
      const current = readConnection(reader.find(key));
      if (!current) refuse("element_not_found", `${c.id} is not a structural connection.`, [key]);
      const supportId = c.supportId ?? current.supportId;
      const typeId = c.typeId ?? current.typeId;
      const { support } = checkJoint(reader, current.hostId, current.end, supportId, typeId, current.id);
      const next: Record<string, unknown> = { ...(reader.get(key) as object), supportId, supportKind: support.kind, typeId };
      if (c.count !== undefined) {
        if (c.count === 1) delete next.count;
        else next.count = c.count;
      }
      // The joint's forces are replaced whole: what is not given is no longer stated.
      if (c.demand === null || (c.demand && c.demand.tensionN === undefined && c.demand.shearN === undefined)) delete next.demand;
      else if (c.demand !== undefined) next.demand = c.demand;
      const working = draftElements(model.elements);
      working[key] = next as unknown as BimElement;
      return finish(reader, working, [key], [], () => [], { summary: [`Changed connection ${c.id}.`] });
    });
  },
};

// ---------------------------------------------------------------- reads: schedule and check

/** How a person names a member: its mark (DT-2), else its label, else its id. */
export function memberName(elements: Elements, memberId: string): string {
  const el = elements[memberId] as { readonly values?: Readonly<Record<string, unknown>>; readonly mark?: unknown; readonly label?: unknown } | undefined;
  for (const v of [el?.values?.["mark"], el?.mark]) if (typeof v === "string" && v.trim()) return v.trim();
  return memberId;
}

export interface ConnectionScheduleRow {
  readonly id: string;
  readonly mark: string | null;
  readonly typeId: string;
  readonly memberId: string;
  readonly member: string;
  readonly end: MemberEnd;
  readonly supportId: string;
  readonly support: string;
  readonly levelId: string | null;
  readonly level: string | null;
  /** Pieces of the type at this joint. */
  readonly count: number;
  /** Design forces on the joint, newtons; null when none was given. */
  readonly tensionDemandN: number | null;
  readonly shearDemandN: number | null;
  /** The joint's capacity (count × the type's per-piece capacity), newtons; null when the type states none. */
  readonly tensionCapacityN: number | null;
  readonly shearCapacityN: number | null;
  readonly detailViewId: string | null;
  /** Where the detail is drawn, as a callout reads it: its number on its sheet and the sheet (`1/S-504`); null when it is on no sheet. */
  readonly detailReference: string | null;
}

export interface ConnectionTypeSummary {
  readonly id: string;
  readonly mark: string;
  readonly name: string | null;
  readonly components: readonly ConnectionComponent[];
  readonly tensionCapacityN: number | null;
  readonly shearCapacityN: number | null;
  readonly basis: string | null;
  readonly detailViewId: string | null;
  readonly detailView: string | null;
  readonly detailReference: string | null;
  /** Joints of this type, and pieces across them. */
  readonly joints: number;
  readonly pieces: number;
}

export interface ConnectionLevelCount {
  readonly levelId: string | null;
  readonly level: string | null;
  readonly joints: number;
  /** Pieces by type mark. */
  readonly pieces: Readonly<Record<string, number>>;
}

export interface ConnectionSchedule {
  readonly rows: readonly ConnectionScheduleRow[];
  readonly types: readonly ConnectionTypeSummary[];
  readonly levels: readonly ConnectionLevelCount[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function levelOf(elements: Elements, memberId: string): { readonly id: string; readonly name: string } | null {
  const member = elements[memberId];
  if (!isLiveElement(member)) return null;
  const level = elementLevel(elements, member);
  return level ? { id: level.id, name: level.name } : null;
}

/** Where a detail view is drawn, as a callout reads it (`1/S-504`); null when it is gone or on no sheet. */
export function detailReference(model: Pick<ModelState, "elements" | "connections">, viewId: string | undefined): string | null {
  if (!viewId) return null;
  const head = calloutHead(model, { viewId });
  return head.resolved ? `${head.top}/${head.bottom}` : null;
}

/** Every connection with its member, support, level, type and joint capacity; counts per type and per level. */
export function connectionSchedule(model: Pick<ModelState, "elements" | "connections">): ConnectionSchedule {
  const elements = model.elements;
  const types = new Map(connectionTypes(elements).map((t) => [t.id, t] as const));
  const refs = new Map([...types.values()].map((t) => [t.id, detailReference(model, t.detailViewId)] as const));
  const rows = connections(elements).map((c): ConnectionScheduleRow => {
    const t = types.get(c.typeId);
    const count = c.count ?? 1;
    const level = levelOf(elements, c.hostId);
    const cap = (n: number | undefined) => (n === undefined || !t ? null : n * count);
    return {
      id: c.id, mark: t?.mark ?? null, typeId: c.typeId,
      memberId: c.hostId, member: memberName(elements, c.hostId), end: c.end,
      supportId: c.supportId, support: memberName(elements, c.supportId),
      levelId: level?.id ?? null, level: level?.name ?? null, count,
      tensionDemandN: c.demand?.tensionN ?? null, shearDemandN: c.demand?.shearN ?? null,
      tensionCapacityN: cap(t?.capacity?.tensionN), shearCapacityN: cap(t?.capacity?.shearN),
      detailViewId: t?.detailViewId ?? null, detailReference: refs.get(c.typeId) ?? null,
    };
  }).sort((a, b) => byText(a.mark ?? "~", b.mark ?? "~") || byText(a.member, b.member) || byText(a.end, b.end) || byText(a.id, b.id));
  const summaries = [...types.values()].map((t): ConnectionTypeSummary => {
    const mine = rows.filter((r) => r.typeId === t.id);
    const view = t.detailViewId ? elements[t.detailViewId] : undefined;
    return {
      id: t.id, mark: t.mark, name: t.name ?? null, components: t.components ?? [],
      tensionCapacityN: t.capacity?.tensionN ?? null, shearCapacityN: t.capacity?.shearN ?? null, basis: t.basis ?? null,
      detailViewId: t.detailViewId ?? null, detailView: view?.kind === "view" ? view.name : null, detailReference: refs.get(t.id) ?? null,
      joints: mine.length, pieces: mine.reduce((s, r) => s + r.count, 0),
    };
  }).sort((a, b) => byText(a.mark, b.mark));
  const levels = new Map<string, { levelId: string | null; level: string | null; joints: number; pieces: Record<string, number> }>();
  for (const r of rows) {
    const k = r.levelId ?? "";
    const entry = levels.get(k) ?? { levelId: r.levelId, level: r.level, joints: 0, pieces: {} };
    entry.joints += 1;
    const mark = r.mark ?? r.typeId;
    entry.pieces[mark] = (entry.pieces[mark] ?? 0) + r.count;
    levels.set(k, entry);
  }
  return { rows, types: summaries, levels: [...levels.values()].sort((a, b) => byText(a.level ?? "~", b.level ?? "~")) };
}

export type ConnectionIssueCode =
  | "missing_member" | "missing_support" | "missing_type" | "missing_detail"
  | "unconnected_end" | "tension_over_capacity" | "shear_over_capacity" | "no_capacity";

export interface ConnectionIssue {
  readonly code: ConnectionIssueCode;
  readonly severity: "error" | "warning";
  /** The connection the issue is about; absent for an end with none. */
  readonly connectionId?: string;
  readonly memberId: string;
  readonly end?: MemberEnd;
  readonly elementIds: readonly string[];
  readonly message: string;
}

/** A force in the model's units: kips in imperial, kilonewtons in metric. */
export function forceText(n: number, units: "imperial" | "metric"): string {
  const unit = units === "metric" ? "kN" : "kip";
  const v = to(qty("force", n, "N"), unit);
  return `${Math.round(v * 100) / 100} ${unit}`;
}

/** What is wrong with one connection: a missing member, support, type or detail; a demand over the joint's capacity. */
export function connectionIssuesOf(elements: Elements, c: StructuralConnection, units: "imperial" | "metric"): ConnectionIssue[] {
  const out: ConnectionIssue[] = [];
  const member = memberName(elements, c.hostId);
  const base = { connectionId: c.id, memberId: c.hostId, end: c.end };
  const t = readConnectionType(elements[c.typeId]);
  const mark = t?.mark ?? c.typeId;
  const at = `${mark} at the ${c.end} of ${member}`;
  const live = (eid: string, kind: string) => { const el = elements[eid]; return isLiveElement(el) && el.kind === kind; };
  if (!live(c.hostId, c.memberKind)) out.push({ ...base, code: "missing_member", severity: "warning", elementIds: [c.id, c.hostId], message: `${at}: its member is gone. Delete the connection or choose the member again.` });
  if (!live(c.supportId, c.supportKind)) out.push({ ...base, code: "missing_support", severity: "warning", elementIds: [c.id, c.hostId, c.supportId], message: `${at}: the support ${c.supportId} is gone. Choose what carries this end again.` });
  if (!t) {
    out.push({ ...base, code: "missing_type", severity: "warning", elementIds: [c.id, c.hostId], message: `${at}: the connection type ${c.typeId} is gone. Choose a connection type again.` });
    return out;
  }
  if (t.detailViewId && !(elements[t.detailViewId]?.kind === "view")) {
    out.push({ ...base, code: "missing_detail", severity: "warning", elementIds: [c.id, t.id], message: `${t.mark}: its detail view ${t.detailViewId} is gone. Link the detail that draws it again.` });
  }
  const count = c.count ?? 1;
  for (const [direction, demand, perPiece, code] of [
    ["tension", c.demand?.tensionN, t.capacity?.tensionN, "tension_over_capacity"],
    ["shear", c.demand?.shearN, t.capacity?.shearN, "shear_over_capacity"],
  ] as const) {
    if (demand === undefined || demand <= 0) continue;
    if (perPiece === undefined) {
      out.push({ ...base, code: "no_capacity", severity: "warning", elementIds: [c.id, c.hostId, t.id], message: `${at}: ${forceText(demand, units)} ${direction}, but ${t.mark} states no ${direction} capacity. Give the type its ${direction} capacity.` });
      continue;
    }
    const capacityN = perPiece * count;
    if (demand > capacityN * (1 + 1e-9)) {
      const pieces = count > 1 ? ` (${count} × ${forceText(perPiece, units)})` : "";
      out.push({ ...base, code, severity: "error", elementIds: [c.id, c.hostId, c.supportId, t.id], message: `${at}: ${direction} ${forceText(demand, units)} is over its capacity of ${forceText(capacityN, units)}${pieces}. Add pieces or choose a stronger type.` });
    }
  }
  return out;
}

/** The ends of a member with no connection. */
export function unconnectedEnds(elements: Elements, memberId: string): MemberEnd[] {
  const here = connectionsOn(elements, memberId);
  return (["start", "end"] as const).filter((end) => !here.some((c) => c.end === end));
}

export function unconnectedEndIssue(elements: Elements, memberId: string, end: MemberEnd): ConnectionIssue {
  return {
    code: "unconnected_end", severity: "warning", memberId, end, elementIds: [memberId],
    message: `${memberName(elements, memberId)} has no connection at its ${end}. Place one (building.connection), or accept this if the end is free.`,
  };
}

/**
 * Every issue: each connection's own, and each end with no connection of the
 * `members` named (default: every member with a connection at either end).
 */
export function connectionIssues(elements: Elements, units: "imperial" | "metric", members?: readonly string[]): ConnectionIssue[] {
  const all = connections(elements);
  const out = all.flatMap((c) => connectionIssuesOf(elements, c, units));
  const memberIds = members ?? [...new Set(all.map((c) => c.hostId))].filter((mid) => isLiveElement(elements[mid]));
  for (const mid of [...memberIds].sort(byText)) for (const end of unconnectedEnds(elements, mid)) out.push(unconnectedEndIssue(elements, mid, end));
  return out;
}
