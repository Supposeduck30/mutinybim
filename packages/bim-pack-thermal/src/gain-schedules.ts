// SPDX-License-Identifier: Apache-2.0

import {
  asElementId,
  elementsOfKind,
  evaluateOperatingSchedule,
  leafSpaceIndex,
  organizationOf,
  zoneSpaceIds,
  type ElementId,
  type ModelState,
  type OperatingSchedule,
} from "@permitzip/bim-kernel";

/** When a room's people, lights and equipment run on a cooling design day. */
export interface RoomGainSchedule {
  readonly key: string;
  readonly schedule: OperatingSchedule;
}

export interface RoomGainSchedules {
  /** By room. A room left out has its people, lights and equipment at full all day. */
  readonly bySpace: ReadonlyMap<ElementId, RoomGainSchedule>;
  /** What the answer was read from: zones, units, their types and the schedules. */
  readonly watchedElementIds: readonly ElementId[];
}

/**
 * On a cooling design day, a room's people, lights and equipment follow the
 * operating schedule of the unit that serves it. Every load calculation and the
 * EnergyPlus export read this one rule. Gains at full all night, in a room whose
 * unit is off, would build up heat and moisture no real room has.
 *
 * A room stays at full all day when no thermal or ventilation zone names its
 * unit, the unit has no fraction or on/off schedule, or its units disagree.
 */
export function roomGainSchedules(model: ModelState): RoomGainSchedules {
  const leavesOf = leafSpaceIndex(model.elements);
  const watched = new Set<string>();
  const found = new Map<ElementId, RoomGainSchedule | null>();
  for (const zone of elementsOfKind(model.elements, "zone")) {
    if (!zone.servedBy || (zone.purpose !== "thermal" && zone.purpose !== "ventilation")) continue;
    const unit = model.elements[zone.servedBy];
    if (unit?.kind !== "part") continue;
    const type = model.elements[unit.typeId];
    const key = type?.kind === "part_type" ? type.definition.scheduleKey : undefined;
    const record = key ? organizationOf(model).operatingScheduleByKey.get(key) : undefined;
    const schedule = record?.entry.schedule;
    const usable = key && schedule && (schedule.valueType === "fraction" || schedule.valueType === "on_off") ? { key, schedule } : null;
    for (const id of [zone.id, unit.id, unit.typeId, ...(record && !record.builtIn ? [record.id] : [])]) if (model.elements[id]) watched.add(id);
    for (const spaceId of zoneSpaceIds(zone).flatMap((id) => leavesOf(id))) {
      const earlier = found.get(spaceId);
      found.set(spaceId, earlier === undefined || earlier?.key === usable?.key ? usable : null);
    }
  }
  return { bySpace: new Map([...found].flatMap(([id, s]) => (s ? [[id, s] as const] : []))), watchedElementIds: [...watched].sort().map(asElementId) };
}

/** The share of a room's full gains at an hour of the cooling design day, 0 to 1. */
export function coolingDayGainFraction(room: RoomGainSchedule | undefined, hourOfDay: number, monthDay: { readonly month: number; readonly day: number }): number {
  const value = room ? evaluateOperatingSchedule(room.schedule, "summer_design_day", hourOfDay, monthDay) : null;
  return value === null ? 1 : Math.min(1, Math.max(0, value));
}

/** The room gains as `Schedule:Compact` data: none on a heating design day, the unit's hours on a cooling one, full on every other day. */
export function gainScheduleData(room?: RoomGainSchedule): readonly { readonly field: string | number }[] {
  const ends = room ? [...new Set(room.schedule.rules.map((r) => (r.throughMonth ?? 12) * 100 + (r.throughDay ?? 31)))].sort((a, b) => a - b) : [];
  if (ends.at(-1) !== 1231) ends.push(1231);
  const two = (n: number): string => String(n).padStart(2, "0");
  return ends.flatMap((end) => {
    const [month, day] = [Math.floor(end / 100), end % 100];
    /** The share over the minute that starts here; its middle, so no rounding moves an edge. */
    const at = (minute: number): number => Math.round(coolingDayGainFraction(room, (minute + 0.5) / 60, { month, day }) * 1e6) / 1e6;
    const summer: { field: string | number }[] = [];
    for (let minute = 1; minute <= 1440; minute += 1) {
      if (minute === 1440 || at(minute) !== at(minute - 1)) summer.push({ field: `Until: ${two(Math.floor(minute / 60))}:${two(minute % 60)}` }, { field: at(minute - 1) });
    }
    return [
      { field: `Through: ${two(month)}/${two(day)}` },
      { field: "For: WinterDesignDay" }, { field: "Until: 24:00" }, { field: 0 },
      ...(room ? [{ field: "For: SummerDesignDay" }, ...summer] : []),
      { field: "For: AllOtherDays" }, { field: "Until: 24:00" }, { field: 1 },
    ];
  });
}
