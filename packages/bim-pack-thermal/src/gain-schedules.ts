// SPDX-License-Identifier: Apache-2.0

import {
  asElementId,
  elementsOfKind,
  evaluateOperatingSchedule,
  leafSpaceIndex,
  organizationOf,
  spaceLabel,
  zoneSpaceIds,
  type ElementId,
  type ModelState,
  type OperatingSchedule,
  type ScheduleDayType,
} from "@permitzip/bim-kernel";
import { GAIN_SCHEDULE_PARAM, GAINS_ALWAYS_ON } from "./internal-loads";

/** When a room's people, lights and equipment run. */
export interface RoomGainSchedule {
  readonly key: string;
  readonly schedule: OperatingSchedule;
}

export interface RoomGainSchedules {
  /** By room. A room left out has its people, lights and equipment at full all day. */
  readonly bySpace: ReadonlyMap<ElementId, RoomGainSchedule>;
  /** Rooms that state their own hours, `always_on` among them. */
  readonly stated: ReadonlySet<ElementId>;
  /** What the answer was read from: zones, units, their types and the schedules. */
  readonly watchedElementIds: readonly ElementId[];
  readonly warnings: readonly string[];
}

const isShare = (schedule: OperatingSchedule | undefined): schedule is OperatingSchedule => schedule?.valueType === "fraction" || schedule?.valueType === "on_off";

/**
 * On a cooling design day and in a weather file's year, a room's people, lights
 * and equipment follow the schedule the room states (`GAIN_SCHEDULE_PARAM`),
 * else the operating schedule of the unit that serves it. Every load
 * calculation and the EnergyPlus export read this one rule. Gains at full all night, in a room whose unit is off,
 * would build up heat and moisture no real room has.
 *
 * A room stays at full all day when it states `always_on`, no thermal or
 * ventilation zone names its unit, the unit has no fraction or on/off schedule,
 * or its units disagree. So does one whose stated schedule can't be used, with a warning.
 */
export function roomGainSchedules(model: ModelState): RoomGainSchedules {
  const leavesOf = leafSpaceIndex(model.elements);
  const watched = new Set<string>();
  const warnings: string[] = [];
  const named = (key: string | undefined): RoomGainSchedule | null => {
    const record = key ? organizationOf(model).operatingScheduleByKey.get(key) : undefined;
    if (record && !record.builtIn && model.elements[record.id]) watched.add(record.id);
    const schedule = record?.entry.schedule;
    return key && isShare(schedule) ? { key, schedule } : null;
  };

  const own = new Map<ElementId, RoomGainSchedule | null>();
  for (const space of elementsOfKind(model.elements, "space")) {
    const value = space.values?.[GAIN_SCHEDULE_PARAM];
    const key = typeof value === "string" ? value.trim() : "";
    if (!key) continue;
    const schedule = key === GAINS_ALWAYS_ON ? null : named(key);
    if (!schedule && key !== GAINS_ALWAYS_ON) warnings.push(`${spaceLabel(space)}: "${key}" is not an operating schedule of shares from 0 to 1 in this model, so its people, lights and equipment run all day. Name one, or enter ${GAINS_ALWAYS_ON}.`);
    // A split room speaks for its sub-rooms unless one states its own hours.
    for (const id of leavesOf(space.id)) if (id === space.id || !own.has(id)) own.set(id, schedule);
  }

  const units = new Map<ElementId, RoomGainSchedule | null>();
  for (const zone of elementsOfKind(model.elements, "zone")) {
    if (!zone.servedBy || (zone.purpose !== "thermal" && zone.purpose !== "ventilation")) continue;
    const unit = model.elements[zone.servedBy];
    if (unit?.kind !== "part") continue;
    const type = model.elements[unit.typeId];
    const schedule = named(type?.kind === "part_type" ? type.definition.scheduleKey : undefined);
    for (const id of [zone.id, unit.id, unit.typeId]) if (model.elements[id]) watched.add(id);
    for (const spaceId of zoneSpaceIds(zone).flatMap((id) => leavesOf(id))) {
      const earlier = units.get(spaceId);
      units.set(spaceId, earlier === undefined || earlier?.key === schedule?.key ? schedule : null);
    }
  }
  return {
    bySpace: new Map([...new Map([...units, ...own])].flatMap(([id, s]) => (s ? [[id, s] as const] : []))),
    stated: new Set(own.keys()),
    watchedElementIds: [...watched].sort().map(asElementId),
    warnings,
  };
}

type MonthDay = { readonly month: number; readonly day: number };

/** The share of a room's full gains at an hour of a kind of day, 0 to 1. Full when nothing says otherwise. */
function gainFraction(room: RoomGainSchedule | undefined, dayType: ScheduleDayType, hourOfDay: number, monthDay: MonthDay): number {
  const value = room ? evaluateOperatingSchedule(room.schedule, dayType, hourOfDay, monthDay) : null;
  return value === null ? 1 : Math.min(1, Math.max(0, value));
}

/** The share of a room's full gains at an hour of the cooling design day, 0 to 1. */
export function coolingDayGainFraction(room: RoomGainSchedule | undefined, hourOfDay: number, monthDay: MonthDay): number {
  return gainFraction(room, "summer_design_day", hourOfDay, monthDay);
}

/** EnergyPlus day types a room's schedule answers for. Custom days fall to `AllOtherDays`. */
const GAIN_DAYS: readonly (readonly [ScheduleDayType, string])[] = [
  ["summer_design_day", "SummerDesignDay"],
  ["weekday", "Weekdays"],
  ["saturday", "Saturday"],
  ["sunday", "Sunday"],
  ["holiday", "Holidays"],
  ["all_other_days", "AllOtherDays"],
];

/**
 * The room gains as `Schedule:Compact` data: none on a heating design day, and
 * the room's hours on every other day, in a weather file's year too. Full all
 * day without a room schedule.
 */
export function gainScheduleData(room?: RoomGainSchedule): readonly { readonly field: string | number }[] {
  const ends = room ? [...new Set(room.schedule.rules.map((r) => (r.throughMonth ?? 12) * 100 + (r.throughDay ?? 31)))].sort((a, b) => a - b) : [];
  if (ends.at(-1) !== 1231) ends.push(1231);
  const two = (n: number): string => String(n).padStart(2, "0");
  return ends.flatMap((end) => {
    const [month, day] = [Math.floor(end / 100), end % 100];
    const hours = (dayType: ScheduleDayType): { field: string | number }[] => {
      /** The share over the minute that starts here; its middle, so no rounding moves an edge. */
      const at = (minute: number): number => Math.round(gainFraction(room, dayType, (minute + 0.5) / 60, { month, day }) * 1e6) / 1e6;
      const fields: { field: string | number }[] = [];
      for (let minute = 1; minute <= 1440; minute += 1) {
        if (minute === 1440 || at(minute) !== at(minute - 1)) fields.push({ field: `Until: ${two(Math.floor(minute / 60))}:${two(minute % 60)}` }, { field: at(minute - 1) });
      }
      return fields;
    };
    return [
      { field: `Through: ${two(month)}/${two(day)}` },
      { field: "For: WinterDesignDay" }, { field: "Until: 24:00" }, { field: 0 },
      ...(room ? GAIN_DAYS : GAIN_DAYS.slice(-1)).flatMap(([dayType, name]) => [{ field: `For: ${name}` }, ...hours(dayType)]),
    ];
  });
}
