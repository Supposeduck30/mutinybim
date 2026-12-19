// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  CONNECTION_READ_KINDS, CREATE_CONNECTION, CREATE_CONNECTION_TYPE, UPDATE_CONNECTION, UPDATE_CONNECTION_TYPE,
  connectionIssues, connectionSchedule as scheduleOf, connectionTypes, readConnection,
  type ConnectionComponent, type ConnectionIssue, type ConnectionLevelCount, type MemberEnd,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * Structural connections in the script kit (`building.connectionType`,
 * `building.connection`, `building.connectionSchedule`,
 * `building.connectionCheck`): the Structural add-on's `struct.connection_type`
 * and `struct.connection` records, with every force and size as a measure.
 */

/** One piece of a connection type: an embed, its studs, a weld, a bearing pad, a bolt. */
export interface ConnectionPieceSpec {
  /** `embed`, `stud`, `weld`, `bearing_pad`, `bolt`, `plate`, `anchor` or another lower-case word. */
  readonly role: string;
  readonly description: string;
  readonly count?: number;
  /** A weld's leg, a stud's or bolt's diameter, a plate's thickness. */
  readonly size?: Measure;
  /** A weld's or stud's length. */
  readonly length?: Measure;
}

export interface ConnectionTypeSpec {
  /** The mark drawings and schedules print (`UT-1`). Unique in the model. */
  readonly mark: string;
  readonly name?: string;
  readonly pieces?: readonly ConnectionPieceSpec[];
  /** Capacity of one piece of the type, as forces (`units.of("force", 12, "kip")`). A joint with `count` pieces carries `count` times it. */
  readonly tension?: Measure;
  readonly shear?: Measure;
  /** Where the capacity comes from, in words a checker can follow. */
  readonly basis?: string;
  /** The drafting or detail view that draws it (`drafting.view`'s id), for a sheet reference. */
  readonly detailView?: string;
  readonly id?: string;
}

/** What changes on a connection type; null clears a field. */
export interface ConnectionTypeChanges {
  readonly mark?: string;
  readonly name?: string | null;
  readonly pieces?: readonly ConnectionPieceSpec[];
  /** Replaces both capacities; null clears them. */
  readonly capacity?: { readonly tension?: Measure; readonly shear?: Measure } | null;
  readonly basis?: string | null;
  readonly detailView?: string | null;
}

export interface ConnectionSpec {
  /** The beam (a double tee) or column whose end is connected. */
  readonly member: string;
  /** Which end of it: a beam's `start` (its `from`) or `end`; a column's `start` (base) or `end` (top). */
  readonly end: MemberEnd;
  /** What carries that end: a girder or ledger beam, a column, a bearing wall, a slab or a footing. */
  readonly support: string;
  /** The connection type, by its id or its mark (`UT-1`). */
  readonly type: string;
  /** Pieces of the type at this joint (one per stem: 2 at a double tee end). Default 1. */
  readonly count?: number;
  /** Design forces on the whole joint. */
  readonly tension?: Measure;
  readonly shear?: Measure;
  readonly id?: string;
}

export interface ConnectionChanges {
  readonly support?: string;
  readonly type?: string;
  readonly count?: number;
  /** Replaces the joint's design forces; null clears them. */
  readonly demand?: { readonly tension?: Measure; readonly shear?: Measure } | null;
}

export interface ConnectionRow {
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
  readonly count: number;
  /** In kips (imperial models) or kilonewtons (metric); null when not given or not stated. */
  readonly tensionDemand: Measure | null;
  readonly tensionCapacity: Measure | null;
  readonly shearDemand: Measure | null;
  readonly shearCapacity: Measure | null;
  readonly detailViewId: string | null;
  /** The detail's number on its sheet and the sheet (`1/S-504`), as a callout prints it; null when it is on no sheet. */
  readonly detailReference: string | null;
}

export interface ConnectionTypeRow {
  readonly id: string;
  readonly mark: string;
  readonly name: string | null;
  readonly pieces: readonly ConnectionComponent[];
  /** Per piece. */
  readonly tensionCapacity: Measure | null;
  readonly shearCapacity: Measure | null;
  readonly basis: string | null;
  readonly detailViewId: string | null;
  readonly detailView: string | null;
  readonly detailReference: string | null;
  readonly joints: number;
  readonly pieceCount: number;
}

export interface ConnectionScheduleRead {
  readonly connections: readonly ConnectionRow[];
  readonly types: readonly ConnectionTypeRow[];
  /** Joints and pieces per type mark, per level. */
  readonly levels: readonly ConnectionLevelCount[];
}

export interface ConnectionCheck {
  readonly ok: boolean;
  readonly issues: readonly ConnectionIssue[];
}

function newtons(m: Measure | undefined, what: string): number | undefined {
  if (m === undefined) return undefined;
  if (m.kind !== "force") throw new ScriptRunError(`${what} is a force (units.of("force", 12, "kip")); the value given is a ${m.kind}.`);
  const n = measureIn(m, "N");
  if (!(Number.isFinite(n) && n >= 0)) throw new ScriptRunError(`${what} must be zero or more.`);
  return Math.round(n * 1000) / 1000;
}

function lengthMm(m: Measure | undefined, what: string): number | undefined {
  if (m === undefined) return undefined;
  if (m.kind !== "length") throw new ScriptRunError(`${what} is a length; the value given is a ${m.kind}.`);
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

function pieces(list: readonly ConnectionPieceSpec[]): ConnectionComponent[] {
  return list.map((p, i) => ({
    role: p.role, description: p.description,
    ...(p.count !== undefined && { count: p.count }),
    ...(p.size !== undefined && { sizeMm: lengthMm(p.size, `Piece ${i + 1} (${p.role}) size`) }),
    ...(p.length !== undefined && { lengthMm: lengthMm(p.length, `Piece ${i + 1} (${p.role}) length`) }),
  }));
}

function forces(spec: { readonly tension?: Measure; readonly shear?: Measure }, what: string) {
  const tensionN = newtons(spec.tension, `${what} tension`);
  const shearN = newtons(spec.shear, `${what} shear`);
  return tensionN === undefined && shearN === undefined ? undefined : { ...(tensionN !== undefined && { tensionN }), ...(shearN !== undefined && { shearN }) };
}

/** A connection type by id or mark, on the script's model as it is now. */
function typeIdOf(ctx: ScriptContext, ref: string): string {
  const types = onWorking(ctx, "building.connection", (m) => connectionTypes(m.elements));
  const hit = types.find((t) => t.id === ref) ?? types.find((t) => t.mark.toLowerCase() === ref.trim().toLowerCase());
  if (!hit) throw new ScriptRunError(`No connection type ${ref}. Define it first with building.connectionType, or name one of: ${types.map((t) => t.mark).join(", ") || "none yet"}.`);
  return hit.id;
}

/** Define a connection type (`UT-1`): its pieces, capacity per piece and the detail that draws it. Returns its id. */
export function connectionType(ctx: ScriptContext, spec: ConnectionTypeSpec): string {
  const id = (spec.id ?? ctx.id("conn-type")).trim();
  const cap = forces(spec, `${spec.mark}`);
  ctx.edit({
    type: CREATE_CONNECTION_TYPE, id, mark: spec.mark,
    ...(spec.name !== undefined && { name: spec.name }),
    ...(spec.pieces && { components: pieces(spec.pieces) }),
    ...(cap && { capacity: cap }),
    ...(spec.basis !== undefined && { basis: spec.basis }),
    ...(spec.detailView !== undefined && { detailViewId: spec.detailView }),
  } as unknown as Command);
  return id;
}

/** Change a connection type, by id or mark: link its detail view, restate its pieces or capacity. */
export function setConnectionType(ctx: ScriptContext, type: string, changes: ConnectionTypeChanges): void {
  const id = typeIdOf(ctx, type);
  ctx.edit({
    type: UPDATE_CONNECTION_TYPE, id,
    ...(changes.mark !== undefined && { mark: changes.mark }),
    ...(changes.name !== undefined && { name: changes.name }),
    ...(changes.pieces !== undefined && { components: pieces(changes.pieces) }),
    ...(changes.capacity !== undefined && { capacity: changes.capacity === null ? null : forces(changes.capacity, type) ?? null }),
    ...(changes.basis !== undefined && { basis: changes.basis }),
    ...(changes.detailView !== undefined && { detailViewId: changes.detailView }),
  } as unknown as Command);
}

/** Connect one end of a member to what carries it with a connection type. Returns the connection's id. */
export function connection(ctx: ScriptContext, spec: ConnectionSpec): string {
  const id = (spec.id ?? ctx.id("conn")).trim();
  const demand = forces(spec, `The joint's design`);
  ctx.edit({
    type: CREATE_CONNECTION, id, memberId: spec.member, end: spec.end, supportId: spec.support, typeId: typeIdOf(ctx, spec.type),
    ...(spec.count !== undefined && { count: spec.count }),
    ...(demand && { demand }),
  } as unknown as Command);
  return id;
}

/** Change one connection: its support, type, piece count or design forces. */
export function setConnection(ctx: ScriptContext, id: string, changes: ConnectionChanges): void {
  const current = onWorking(ctx, "building.setConnection", (m) => readConnection(m.elements[id]));
  if (!current) throw new ScriptRunError(`${id} is not a structural connection. building.connectionSchedule lists them.`);
  ctx.edit({
    type: UPDATE_CONNECTION, id,
    ...(changes.support !== undefined && { supportId: changes.support }),
    ...(changes.type !== undefined && { typeId: typeIdOf(ctx, changes.type) }),
    ...(changes.count !== undefined && { count: changes.count }),
    ...(changes.demand !== undefined && { demand: changes.demand === null ? null : forces(changes.demand, "The joint's design") ?? null }),
  } as unknown as Command);
}

/** The slice must hold every record a connection names, or a member left out of the read would look deleted. */
function readsAll(ctx: ScriptContext, helper: string): void {
  const slice = sliceOf(ctx);
  if (!slice) return;
  const missing = CONNECTION_READ_KINDS.filter((kind) => !sliceHoldsAll(slice, kind));
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads every connection, its members, supports, types and details. Add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (with reads.levels: true), or read all.`);
  }
}

function forceIn(model: ModelState): (n: number | null) => Measure | null {
  const unit = unitSystemOf(model) === "metric" ? "kN" : "kip";
  return (n) => (n === null ? null : measure("force", Math.round(measureIn(measure("force", n, "N"), unit) * 1000) / 1000, unit));
}

/** Every connection with its member, end, support, level, joint capacity and demand; each type with its pieces and detail; pieces per type per level. */
export function connectionSchedule(ctx: ScriptContext): ConnectionScheduleRead {
  readsAll(ctx, "building.connectionSchedule");
  return onWorking(ctx, "building.connectionSchedule", (model) => {
    const f = forceIn(model);
    const s = scheduleOf(model);
    return {
      connections: s.rows.map(({ tensionDemandN, tensionCapacityN, shearDemandN, shearCapacityN, ...r }) => ({
        ...r, tensionDemand: f(tensionDemandN), tensionCapacity: f(tensionCapacityN), shearDemand: f(shearDemandN), shearCapacity: f(shearCapacityN),
      })),
      types: s.types.map(({ components, tensionCapacityN, shearCapacityN, pieces: pieceCount, ...t }) => ({
        ...t, pieces: components, tensionCapacity: f(tensionCapacityN), shearCapacity: f(shearCapacityN), pieceCount,
      })),
      levels: s.levels,
    };
  });
}

/**
 * Check the connections: a member, support, type or detail that is gone; a
 * design force over the joint's capacity; an end with no connection. Ends are
 * checked on `members` (default: every member with a connection).
 */
export function connectionCheck(ctx: ScriptContext, opts: { readonly members?: readonly string[] } = {}): ConnectionCheck {
  readsAll(ctx, "building.connectionCheck");
  return onWorking(ctx, "building.connectionCheck", (model) => {
    for (const id of opts.members ?? []) {
      const el = model.elements[id];
      if (el?.kind !== "beam" && el?.kind !== "column") throw new ScriptRunError(`${id} is not a beam or column in the model. Name the members whose ends need connections.`);
    }
    const issues = connectionIssues(model.elements, unitSystemOf(model), opts.members);
    return { ok: issues.length === 0, issues };
  });
}
