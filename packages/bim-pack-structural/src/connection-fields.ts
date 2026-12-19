// SPDX-License-Identifier: Apache-2.0
import type { BimElement, FieldProvider, FieldWriter, LibraryRow, ScheduleColumnDef, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import type { PackClass } from "@permitzip/bim-pack/runtime";
import { CONNECTION, CONNECTION_TYPE, detailReference, memberName, readConnection, readConnectionType } from "./connections";

/**
 * The connection class, its schedule fields and the Precast Connection
 * Schedule template: one row per joint, read from the connection record, its
 * type and its member, so a schedule on a sheet lists the same joints
 * `building.connectionSchedule` does.
 */

export const CONNECTION_CLASS_ID = "struct.connection";

export const CONNECTION_CLASS: PackClass = {
  id: CONNECTION_CLASS_ID,
  label: "Structural connections",
  discipline: "structure",
  recognize: { elementKinds: [CONNECTION] },
  description: "A connection at one member end (an uplift tie at a double tee stem on a ledge), with its type, pieces and design forces.",
};

type Field = NonNullable<FieldProvider["fields"]>[number];
type Elements = Readonly<Record<string, BimElement>>;

const locked: FieldWriter = { kind: "none", reason: "Change the connection with building.setConnection or its type with building.setConnectionType." };
const classes = [CONNECTION_CLASS_ID];
// Pack kinds are open strings to the dependency signature.
const deps = { elementKinds: [CONNECTION, CONNECTION_TYPE, "beam", "column", "wall", "slab", "component", "level", "view", "viewport", "sheet"] } as unknown as Field["deps"];

const typeOf = (el: BimElement, elements: Elements) => {
  const c = readConnection(el);
  return c ? { c, t: readConnectionType(elements[c.typeId]) } : null;
};

const text = (path: string, label: string, read: (el: BimElement, elements: Elements) => string | null): Field => ({
  path, label, classes, valueType: "text", writer: locked, group: "Connection", deps, read: (el, ctx) => read(el, ctx.elements),
});

const force = (path: string, label: string, read: (el: BimElement, elements: Elements) => number | null): Field => ({
  path, label, classes, valueType: "quantity", kind: "force", unit: "N", writer: locked, group: "Forces", deps, read: (el, ctx) => read(el, ctx.elements),
});

const capacity = (which: "tensionN" | "shearN") => (el: BimElement, elements: Elements): number | null => {
  const r = typeOf(el, elements);
  const per = r?.t?.capacity?.[which];
  return r && per !== undefined ? per * (r.c.count ?? 1) : null;
};

export const CONNECTION_FIELD_PROVIDER: FieldProvider = {
  id: "struct.connections",
  fields: [
    text("connection_mark", "Connection type", (el, els) => typeOf(el, els)?.t?.mark ?? null),
    text("member", "Member", (el, els) => { const c = readConnection(el); return c ? memberName(els, c.hostId) : null; }),
    text("member_end", "End", (el) => readConnection(el)?.end ?? null),
    text("support", "Support", (el, els) => { const c = readConnection(el); return c ? memberName(els, c.supportId) : null; }),
    text("connection_level", "Level", (el, els) => {
      const c = readConnection(el);
      const member = c ? els[c.hostId] as { readonly placement?: { readonly levelId?: string }; readonly levelId?: string } | undefined : undefined;
      const levelId = member?.placement?.levelId ?? member?.levelId;
      const level = levelId ? els[levelId] : undefined;
      return level?.kind === "level" ? level.name : null;
    }),
    { path: "pieces", label: "Pieces", classes, valueType: "quantity", kind: "count", unit: "ea", writer: locked, group: "Connection", deps, read: (el) => { const c = readConnection(el); return c ? c.count ?? 1 : null; } },
    force("tension_demand", "Tension (uplift)", (el) => readConnection(el)?.demand?.tensionN ?? null),
    force("tension_capacity", "Tension capacity", capacity("tensionN")),
    force("shear_demand", "Shear", (el) => readConnection(el)?.demand?.shearN ?? null),
    force("shear_capacity", "Shear capacity", capacity("shearN")),
    text("detail", "Detail", (el, els) => {
      const t = typeOf(el, els)?.t;
      return t?.detailViewId ? detailReference({ elements: els, connections: [] }, t.detailViewId) : null;
    }),
  ],
};

const field = (path: string, heading: string): ScheduleColumnDef => ({ id: path, kind: "field", path, heading });

/** Every connection: its type mark, member end, support, level, pieces, demand against capacity and the detail that draws it. */
export const CONNECTION_SCHEDULE: ScheduleDefinitionV2 = {
  name: "STRUCTURAL CONNECTION SCHEDULE",
  source: { kind: "classes", classes, includeSubclasses: true },
  columns: [
    field("connection_mark", "MARK"),
    field("member", "MEMBER"),
    field("member_end", "END"),
    field("support", "SUPPORT"),
    field("pieces", "PIECES"),
    field("tension_demand", "UPLIFT"),
    field("tension_capacity", "UPLIFT CAP."),
    field("shear_demand", "SHEAR"),
    field("shear_capacity", "SHEAR CAP."),
    field("detail", "DETAIL"),
  ],
  filters: [],
  sort: [{ path: "connection_mark", direction: "asc" }, { path: "member", direction: "asc" }, { path: "member_end", direction: "desc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

export const CONNECTION_SCHEDULE_TEMPLATE: LibraryRow = {
  section: "scheduleTemplates",
  item: {
    id: "struct:schedule_template:connection_schedule",
    revision: 1,
    key: "connection_schedule",
    name: CONNECTION_SCHEDULE.name,
    discipline: "structure",
    description: "Every structural connection with its type mark, member and end, support, pieces, uplift and shear against the joint's capacity, and the detail that draws it.",
    definition: { ...CONNECTION_SCHEDULE },
  },
};
