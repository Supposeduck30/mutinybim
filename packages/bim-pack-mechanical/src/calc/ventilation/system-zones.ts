// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  leafSpaceIndex,
  resolveConnectors,
  spaceOf,
  spacesOfZone,
  zonesOfSpace,
  zonesServedBy,
  type BimElement,
  type ElementId,
  type PartInstance,
  type PartTypeDefinition,
  type Space,
  type Zone,
} from "@permitzip/bim-kernel";
import { convert, to } from "@permitzip/bim-units";
import { supplyOutletsOf } from "../../automation/airflow";
import { airSourceRole } from "../../connections/adapter";
import type { SpaceVentilation, VentilationReader, VentilationStandardId } from "./kernel-seam";

/**
 * Which rooms a unit supplies count as one ventilation zone, and how much of a
 * shared room is the unit's.
 *
 * A model zone is drawn for a thermostat or a unit, and can hold rooms the code
 * never counts together. A ventilation zone is one or more rooms with the same
 * use, occupant density, Ez and primary airflow per floor area (IMC 2021 202
 * "Zone", which says similar; ASHRAE 62.1-2019 3.1 "ventilation zone", which
 * says the same). Rooms that differ are each a zone of their own.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A person: occupant counts are whole, so densities that differ by less than one are the same. */
const SAME_PEOPLE = 1;
/** Airflows are written in whole cfm. */
const SAME_CFM = 1;

/** A room's supply air from the unit (null: not known), and the unit's part of its outdoor air. */
interface RoomShare {
  readonly share: number;
  readonly cfm: number | null;
  /** Another unit brings it outdoor air too. */
  readonly shared: boolean;
}

export interface SystemRoom {
  readonly space: Space;
  /** The part of the room's outdoor air counted for this unit: 1 unless other units bring it outdoor air too and each one's supply there is known. */
  readonly share: number;
  /** This unit's part of all the supply air units bring the room, outdoor air or not. Null: not known. */
  readonly supplyShare: number | null;
}

export interface SystemZone {
  readonly id: ElementId;
  readonly name: string;
  /** The model zone the rooms were drawn in. */
  readonly modelZone: Zone;
  readonly rooms: readonly SystemRoom[];
  /** The unit's supply air to these rooms, when it is known apart from what the model zone states. */
  readonly supplyCfm: number | null;
}

export interface SystemZones {
  readonly zones: readonly SystemZone[];
  /** What was split, shared or left whole, in words. */
  readonly notes: readonly string[];
  /** Why rooms that aren't one ventilation zone are still worked out as one. Null: every zone is one the code allows. */
  readonly lumped: string | null;
  /** A shared room's whole need is counted, because the units' shares aren't known. */
  readonly countedWhole: boolean;
  /** Some rooms differ only in airflow per floor area, so an engineer may still call them one zone (IMC: "similar"). */
  readonly similarApart: boolean;
}

export interface SystemZonesInput {
  readonly elements: Elements;
  readonly reader: VentilationReader;
  readonly standard: VentilationStandardId;
  readonly unitId: ElementId;
  readonly zones: readonly Zone[];
  /** The supply air stated for a model zone or a room by itself, cfm: a run's own figure or the zone's. */
  readonly statedCfm: (id: ElementId) => number | null;
  /** The supply diffusers standing in a room that no other unit's ducts feed. A null airflow: one states none. */
  readonly roomDiffusers: (spaceId: ElementId) => { readonly count: number; readonly cfm: number | null };
  /** The scheduled supply and outdoor airflow of a unit. */
  readonly unitAirflows: (unit: BimElement) => { readonly supplyCfm: number | null; readonly outdoorCfm: number | null };
  /** A zone's own discharge airflow or recirculation is stated for the whole zone, so it can't be split. */
  readonly statesWholeZone: (zone: Zone) => boolean;
  /** Count rooms that differ only in airflow per floor area as one zone. */
  readonly joinSimilar?: boolean;
}

const list = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const markOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : el.id);

function definitionOf(elements: Elements, part: PartInstance): PartTypeDefinition | null {
  const type = elements[part.typeId];
  return type?.kind === "part_type" ? type.definition : null;
}

/** Air handlers and other sources with a supply outlet: the parts a diffuser's air can come from. */
const airSources = new WeakMap<Elements, readonly PartInstance[]>();
function airSourcesOf(elements: Elements): readonly PartInstance[] {
  let found = airSources.get(elements);
  if (!found) {
    found = elementsOfKind(elements, "part").filter((p) => {
      const def = definitionOf(elements, p);
      return def?.category === "mechanical_equipment" && airSourceRole(elements, p) !== null && def.connectors.some((c) => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out");
    });
    airSources.set(elements, found);
  }
  return found;
}

/** The air sources on each diffuser's ducts. */
const feeders = new WeakMap<Elements, ReadonlyMap<ElementId, ReadonlySet<ElementId>>>();

/** The air sources whose ducts end in a room, by the room the diffuser stands in. */
const sourcesByRoom = new WeakMap<Elements, ReadonlyMap<ElementId, ReadonlySet<PartInstance>>>();
function sourcesInRoom(elements: Elements, roomId: ElementId): ReadonlySet<PartInstance> | undefined {
  let rooms = sourcesByRoom.get(elements);
  if (!rooms) {
    const found = new Map<ElementId, Set<PartInstance>>();
    for (const source of airSourcesOf(elements)) {
      for (const { spaceId } of supplyOutletsOf(elements, source.id).outlets) if (spaceId !== null) found.set(spaceId, (found.get(spaceId) ?? new Set<PartInstance>()).add(source));
    }
    sourcesByRoom.set(elements, (rooms = found));
  }
  return rooms.get(roomId);
}

function feedersOf(elements: Elements, diffuserId: ElementId): ReadonlySet<ElementId> | undefined {
  let fed = feeders.get(elements);
  if (!fed) {
    const found = new Map<ElementId, Set<ElementId>>();
    for (const source of airSourcesOf(elements)) for (const o of supplyOutletsOf(elements, source.id).outlets) found.set(o.id, (found.get(o.id) ?? new Set<ElementId>()).add(source.id));
    feeders.set(elements, (fed = found));
  }
  return fed.get(diffuserId);
}

/** True when another unit's ducts end in this diffuser and this unit's don't, so its air isn't this system's. */
export function fedByOthers(elements: Elements, diffuserId: ElementId, unitId: ElementId): boolean {
  const by = feedersOf(elements, diffuserId);
  return by !== undefined && !by.has(unitId);
}

/** Splits what a unit supplies into the ventilation zones the code counts. */
export function systemZonesOf(input: SystemZonesInput): SystemZones {
  const { elements, reader, standard, unitId } = input;
  const unit = elements[unitId];
  const leaves = leafSpaceIndex(elements);
  const notes: string[] = [];
  const read = new Map<ElementId, SpaceVentilation | null>();
  const readOf = (id: ElementId): SpaceVentilation | null => {
    if (!read.has(id)) read.set(id, reader.space(elements, id));
    return read.get(id) ?? null;
  };
  const labelOf = (s: Space): string => readOf(s.id)?.label ?? s.id;
  const inRoom = (space: Space, at: ElementId | null): boolean => at !== null && (at === space.id || leaves(space.id).includes(at));

  /** The unit's supply air to one room: its own diffusers there, or a zone of its own that holds only that room. Null: not known. */
  const supplyTo = (source: BimElement, space: Space): number | null => {
    const traced = source.kind === "part" ? supplyOutletsOf(elements, source.id) : null;
    const mine = traced?.outlets.filter((o) => inRoom(space, o.spaceId)) ?? [];
    // A diffuser two units blow through is neither one's alone.
    if (mine.length > 0) return mine.every((o) => o.cfm !== null && o.cfm > 0 && (feedersOf(elements, o.id)?.size ?? 1) === 1) ? mine.reduce((a, o) => a + (o.cfm ?? 0), 0) : null;
    for (const z of zonesOfSpace(elements, space.id)) {
      if (z.servedBy !== source.id || spacesOfZone(elements, z.id).length !== 1) continue;
      const stated = input.statedCfm(z.id);
      if (stated !== null && stated > 0) return stated;
    }
    return null;
  };
  /** True unless the model says the source has no outdoor air. */
  const bringsOutdoorAir = (source: BimElement): boolean => {
    const { outdoorCfm } = input.unitAirflows(source);
    if (outdoorCfm !== null) return outdoorCfm > 0;
    const def = source.kind === "part" ? definitionOf(elements, source) : null;
    return def === null || resolveConnectors(def, source.kind === "part" ? source.values : {}).some((c) => c.domain === "duct" && c.systemKind === "outside_air");
  };
  const allOutdoorAir = (source: BimElement): boolean => {
    const { supplyCfm, outdoorCfm } = input.unitAirflows(source);
    return supplyCfm !== null && outdoorCfm !== null && supplyCfm > 0 && outdoorCfm >= supplyCfm;
  };
  /** The other units that supply a room. */
  const othersIn = (space: Space): readonly BimElement[] => {
    const others = new Map<ElementId, BimElement>();
    for (const z of zonesOfSpace(elements, space.id)) {
      const other = z.servedBy && z.servedBy !== unitId && (z.purpose === "thermal" || z.purpose === "ventilation") ? elements[z.servedBy] : undefined;
      if (other) others.set(other.id, other);
    }
    for (const at of new Set([space.id, ...leaves(space.id)])) {
      for (const source of sourcesInRoom(elements, at) ?? []) if (source.id !== unitId) others.set(source.id, source);
    }
    return [...others.values()];
  };
  /** An outdoor air unit takes none of the room's air back, so supply airflow doesn't divide what leaves between it and one that does. */
  const supplyShareOf = (space: Space): number | null => {
    const others = othersIn(space);
    if (!unit || others.length === 0) return 1;
    const all = [unit, ...others];
    if (new Set(all.map(allOutdoorAir)).size > 1) return null;
    const flows = all.map((source) => supplyTo(source, space));
    const total = flows.reduce<number | null>((a, f) => (a === null || f === null ? null : a + f), 0);
    const mine = flows[0] ?? null;
    return mine === null || total === null ? null : mine / total;
  };
  const own = supplyOutletsOf(elements, unitId);
  let countedWhole = false;
  const shares = new Map<ElementId, RoomShare>();
  const shareOf = (space: Space): RoomShare => {
    const known = shares.get(space.id);
    if (known) return known;
    const sharing = unit ? othersIn(space).filter(bringsOutdoorAir) : [];
    let answer: RoomShare = { share: 1, cfm: null, shared: false };
    if (unit && sharing.length > 0) {
      const flows = [unit, ...sharing].map((source) => supplyTo(source, space));
      const total = flows.reduce<number | null>((a, f) => (a === null || f === null ? null : a + f), 0);
      const mine = flows[0] ?? null;
      const who = list(sharing.map(markOf));
      const mixed = new Set([unit, ...sharing].map(allOutdoorAir)).size > 1;
      if (mine !== null && total !== null && !mixed) {
        answer = { share: mine / total, cfm: mine, shared: true };
        notes.push(`${labelOf(space)} is shared with ${who}. ${markOf(unit)} brings ${Math.round((mine / total) * 1000) / 10}% of the supply air there, so that part of the room's outdoor air is counted for it.`);
      } else {
        countedWhole = true;
        answer = { share: 1, cfm: mine, shared: true };
        notes.push(`${labelOf(space)} gets outdoor air from ${who} too. Its whole need is counted for ${markOf(unit)}, because ${mixed ? "one of them is an outdoor air unit, and supply airflow doesn't say how they divide it" : "the model doesn't say how much of the supply air there each one brings"}.`);
      }
    }
    shares.set(space.id, answer);
    return answer;
  };
  const roomOf = (space: Space): SystemRoom => ({ space, share: shareOf(space).share, supplyShare: supplyShareOf(space) });

  const out: SystemZone[] = [];
  const lumped: string[] = [];
  let similarApart = false;
  for (const zone of input.zones) {
    const rooms = spacesOfZone(elements, zone.id);
    const whole = (supplyCfm: number | null = null): void => void out.push({ id: zone.id, name: zone.name, modelZone: zone, rooms: rooms.map(roomOf), supplyCfm });
    const needs = rooms.map((space) => ({ space, r: readOf(space.id) }));
    const std = (r: SpaceVentilation | null) => r?.standards[standard];
    // A room that can't be calculated leaves the zone without a total. The caller says which.
    if (needs.some(({ r }) => (std(r)?.voz ?? null) === null)) {
      whole();
      continue;
    }
    const needing = needs.filter(({ r }) => (std(r)?.voz ?? 0) > 0);
    if (needing.length <= 1) {
      whole(rooms.length === 1 && rooms[0] ? shareOf(rooms[0]).cfm : null);
      continue;
    }
    // The unit's supply air to a room. A shared room's comes only from this unit's own figure.
    const supplyOf = (space: Space): number | null => {
      const { cfm, shared } = shareOf(space);
      if (shared) return cfm;
      const diffusers = input.roomDiffusers(space.id);
      return input.statedCfm(space.id) ?? cfm ?? (diffusers.count > 0 ? diffusers.cfm : null);
    };
    const facts = needing.map(({ space, r }) => {
      const s = std(r);
      return {
        space,
        use: `${space.use?.libraryId ?? ""} ${space.use?.useId ?? ""}`,
        useName: r?.useName ?? "no use",
        ez: s?.ezCases ? `${s.ezCases.cooling.ez}/${s.ezCases.heating.ez}` : `${s ? to(s.ez.value, "1") : 1}`,
        people: s?.rp ? (r?.occupants ?? 0) : 0,
        areaFt2: r?.areaM2 == null ? 0 : convert(r.areaM2, "m2", "ft2"),
        supplyCfm: supplyOf(space),
      };
    });
    const area = facts.reduce((a, f) => a + f.areaFt2, 0);
    const even = (of: (f: (typeof facts)[number]) => number, within: number): boolean => {
      const rate = area > 0 ? facts.reduce((a, f) => a + of(f), 0) / area : 0;
      return facts.every((f) => Math.abs(of(f) - rate * f.areaFt2) <= within);
    };
    const uses = [...new Set(facts.map((f) => f.useName))];
    const differ = [
      ...(new Set(facts.map((f) => f.use)).size > 1 ? [`different uses (${list(uses)})`] : []),
      ...(new Set(facts.map((f) => f.ez)).size > 1 ? ["different Ez"] : []),
      ...(even((f) => f.people, SAME_PEOPLE) ? [] : ["different occupant densities"]),
    ];
    // A room that needs no outdoor air still takes primary air, which counts in Vps.
    const others = needs.filter(({ r }) => (std(r)?.voz ?? 0) <= 0).flatMap(({ space }) => {
      const supplyCfm = supplyOf(space);
      return supplyCfm !== null || input.roomDiffusers(space.id).count > 0 ? [{ space, supplyCfm }] : [];
    });
    const unstated = [...facts, ...others].filter((f) => f.supplyCfm === null || f.supplyCfm <= 0);
    if (differ.length === 0) {
      const sameAirflow = facts.some((f) => f.supplyCfm === null) || even((f) => f.supplyCfm ?? 0, SAME_CFM);
      if (sameAirflow || input.joinSimilar) {
        whole();
        continue;
      }
      similarApart = true;
      differ.push("different supply airflow for their floor area");
    }
    const total = [...facts, ...others].reduce((a, f) => a + (f.supplyCfm ?? 0), 0);
    const stated = input.statedCfm(zone.id);
    const why = unstated.length > 0
      ? `the supply airflow of ${list(unstated.map((f) => labelOf(f.space)))} isn't stated. Place supply diffusers with their airflow in each room`
      : stated !== null && Math.abs(stated - total) > SAME_CFM * (facts.length + others.length)
        ? "the zone's own supply airflow and its rooms' diffusers don't add up to the same number. Make them agree"
        : input.statesWholeZone(zone)
          ? "its discharge airflow or recirculation is stated for the whole zone. State it by room"
          : null;
    if (why !== null) {
      lumped.push(`${zone.name} holds rooms with ${list(differ)}, which the code doesn't count as one ventilation zone, and they can't be worked out one by one: ${why}.`);
      whole();
      continue;
    }
    notes.push(`${zone.name} holds rooms with ${list(differ)}, so each room is a ventilation zone of its own.`);
    for (const f of [...facts, ...others]) out.push({ id: f.space.id, name: labelOf(f.space), modelZone: zone, rooms: [roomOf(f.space)], supplyCfm: f.supplyCfm });
  }
  // A room in another unit's zone that this unit's diffusers reach as well.
  const inZones = new Set(input.zones.flatMap((z) => spacesOfZone(elements, z.id).flatMap((s) => [s.id, ...leaves(s.id)])));
  const extra = new Map<ElementId, { readonly space: Space; readonly zone: Zone }>();
  for (const { spaceId } of own.outlets) {
    if (spaceId === null || inZones.has(spaceId)) continue;
    const space = elements[spaceId];
    const zone = zonesOfSpace(elements, spaceId).find((z) => z.servedBy && (z.purpose === "thermal" || z.purpose === "ventilation"));
    if (space?.kind === "space" && zone) extra.set(spaceId, { space, zone });
  }
  for (const { space, zone } of extra.values()) {
    const { cfm } = shareOf(space);
    out.push({ id: space.id, name: labelOf(space), modelZone: zone, rooms: [roomOf(space)], supplyCfm: cfm });
  }
  return { zones: out, notes: [...new Set(notes)], lumped: lumped.length > 0 ? lumped.join(" ") : null, countedWhole, similarApart };
}

/** Everything a unit's comparison reads in the model: its zones and rooms, the diffusers there, and the ducts and other units that supply them. */
export function systemZoneReads(elements: Elements, unitId: ElementId): readonly ElementId[] {
  const own = supplyOutletsOf(elements, unitId);
  const out = new Set<ElementId>(own.reads);
  const leaves = leafSpaceIndex(elements);
  const rooms = new Set<ElementId>();
  const addRoom = (id: ElementId): void => {
    rooms.add(id);
    const space = elements[id];
    if (space?.kind === "space" && space.bounds.kind === "rooms") for (const r of space.bounds.roomIds) out.add(r);
  };
  for (const zone of zonesServedBy(elements, unitId)) {
    out.add(zone.id);
    for (const s of spacesOfZone(elements, zone.id)) for (const id of [s.id, ...leaves(s.id)]) addRoom(id);
  }
  for (const o of own.outlets) if (o.spaceId !== null) addRoom(o.spaceId);
  for (const id of rooms) {
    out.add(id);
    for (const zone of zonesOfSpace(elements, id)) {
      out.add(zone.id);
      const unit = zone.servedBy ? elements[zone.servedBy] : undefined;
      if (unit) out.add(unit.id);
      if (unit?.kind === "part") out.add(unit.typeId);
    }
    for (const source of sourcesInRoom(elements, id) ?? []) for (const read of supplyOutletsOf(elements, source.id).reads) out.add(read);
  }
  for (const part of elementsOfKind(elements, "part")) {
    if (definitionOf(elements, part)?.category !== "air_terminal") continue;
    const at = spaceOf(elements, part.id);
    if (at && rooms.has(at.id)) out.add(part.id).add(part.typeId);
  }
  return [...out];
}
