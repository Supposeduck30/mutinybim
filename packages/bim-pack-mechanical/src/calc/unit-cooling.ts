// SPDX-License-Identifier: Apache-2.0

import {
  elementsOfKind,
  leafSpaceIndex,
  orderedPartSections,
  paramValue,
  resolveField,
  spacesOfZone,
  zonesServedBy,
  type BimElement,
  type ElementId,
  type PartInstance,
  type Zone,
} from "@permitzip/bim-kernel";
import { DEFAULT_SUPPLY_FAN, supplyFanHeatW, unitCoolingPeak, type AnalyticalSpaceLoadResult, type UnitCoolingPeak } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { evaluateMultiZoneSystemFromModel, type MultiZoneVentilationResult } from "./ventilation/multi-zone";

/**
 * One air-side unit's cooling load at its own peak hour, beside its rated
 * capacity: every room it serves at the same design day and hour, the outdoor
 * air it brings in and its supply fan's heat.
 */

type Elements = Readonly<Record<string, BimElement>>;

const COLLATOR = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
const THERMAL_ZONE_PURPOSES: ReadonlySet<Zone["purpose"]> = new Set(["thermal", "ventilation"]);
/** Net capacity at the AHRI rating point: the figure on a product data sheet. */
const UNIT_NET_CAPACITY_BTUH_PARAMS = ["cooling_capacity_btuh"] as const;
const UNIT_RATED_TONS_PARAMS = ["cooling_tons", "rated_cooling_tons", "tons"] as const;
const UNIT_SUPPLY_CFM_PARAMS = ["supply_cfm", "primary_cfm", "total_cfm", "airflow", "design_airflow_cfm"] as const;
const UNIT_OUTDOOR_CFM_PARAMS = ["outdoor_cfm", "oa_cfm", "outdoor_air_cfm"] as const;
const FAN_PRESSURE_PARAMS = ["fan_pressure_rise_pa", "static_pressure_pa"] as const;
const FAN_EFFICIENCY_PARAMS = ["fan_total_efficiency", "fan_efficiency"] as const;

export function readPartNumericParam(elements: Elements, part: PartInstance, keys: readonly string[]): number | null {
  const ptEl = elements[part.typeId];
  const def = ptEl?.kind === "part_type" ? ptEl.definition : null;
  for (const key of keys) {
    const resolved = resolveField(elements, part.id, `param.${key}`).value;
    if (typeof resolved === "number" && Number.isFinite(resolved)) return resolved;
    if (def) {
      const pv = paramValue(def, part.values, key);
      if (typeof pv === "number" && Number.isFinite(pv)) return pv;
    }
  }
  return null;
}

/** A figure the unit gives for itself or, failing that, for one of its sections (its fan or recovery wheel). */
function unitOrSectionNumber(elements: Elements, unit: PartInstance, role: string, keys: readonly string[]): number | null {
  const own = readPartNumericParam(elements, unit, keys);
  if (own !== null) return own;
  const type = elements[unit.typeId];
  if (type?.kind !== "part_type") return null;
  for (const section of orderedPartSections(type.definition.sections)) {
    if (section.role !== role) continue;
    for (const key of keys) {
      const v = section.params?.[key];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return null;
}

/** An energy recovery device's sensible and latent effectiveness, or null when the unit has none or doesn't say. */
function unitRecovery(elements: Elements, unit: PartInstance): { readonly sensible: number; readonly latent: number } | null {
  const share = (key: string): number => Math.max(0, Math.min(1, unitOrSectionNumber(elements, unit, "heat_recovery", [key]) ?? 0));
  const recovery = { sensible: share("sensible_effectiveness"), latent: share("latent_effectiveness") };
  return recovery.sensible > 0 || recovery.latent > 0 ? recovery : null;
}

export interface ServedUnit {
  readonly unit: PartInstance;
  readonly zones: readonly Zone[];
  /** Every room on the unit, wherever it is: a unit's load does not stop at a level or a zone. Sub-rooms stand for a split room. */
  readonly spaceIds: readonly ElementId[];
}

/** The units serving any of the given rooms through a thermal or ventilation zone, in mark order. */
export function unitsServingSpaces(elements: Elements, spaceIds: ReadonlySet<string>): readonly ServedUnit[] {
  const leavesOf = leafSpaceIndex(elements);
  const rooms = (z: Zone): ElementId[] => spacesOfZone(elements, z.id).flatMap((s) => leavesOf(s.id));
  const unitIds = new Set<ElementId>();
  for (const z of elementsOfKind(elements, "zone")) {
    if (z.servedBy && THERMAL_ZONE_PURPOSES.has(z.purpose) && !unitIds.has(z.servedBy) && rooms(z).some((id) => spaceIds.has(id))) unitIds.add(z.servedBy);
  }
  return [...unitIds]
    .flatMap((id): ServedUnit[] => {
      const unit = elements[id];
      if (unit?.kind !== "part") return [];
      const zones = zonesServedBy(elements, id).filter((z) => THERMAL_ZONE_PURPOSES.has(z.purpose));
      return [{ unit, zones, spaceIds: [...new Set(zones.flatMap(rooms))].sort() }];
    })
    .sort((a, b) => COLLATOR.compare(a.unit.mark || a.unit.id, b.unit.mark || b.unit.id) || (a.unit.id < b.unit.id ? -1 : 1));
}

export interface UnitCoolingLoad {
  readonly peak: UnitCoolingPeak;
  /** Each room's own peak added up. Never the unit's load: the rooms peak at different hours. */
  readonly sumOfRoomPeaksW: number;
  readonly supplyCfm: number;
  /** The unit's scheduled outdoor air or what ASHRAE 62.1 needs, whichever is larger; else the rooms' own. */
  readonly outdoorAirCfm: number;
  readonly fanPressureRisePa: number;
  readonly fanTotalEfficiency: number;
  /** True when the unit gives no fan figures and the defaults are used. */
  readonly fanAssumed: boolean;
  readonly recovery: { readonly sensible: number; readonly latent: number } | null;
  /** Capacity to compare with the peak, W: the unit's net rating plus its fan heat, else its nominal tons. Null when it gives neither. */
  readonly ratedW: number | null;
  readonly ratedFrom: "net_rating" | "nominal_tons" | null;
}

export interface EnteredRoomLoad {
  readonly sensibleW: number;
  readonly latentW: number;
  readonly only: boolean;
}

export interface UnitCoolingInput {
  readonly served: ServedUnit;
  /** The rooms' worked design-day loads. */
  readonly spaces: readonly AnalyticalSpaceLoadResult[];
  /** Loads someone entered for a room, W; `only` when the room has no worked load saved. */
  readonly enteredLoads?: ReadonlyMap<string, EnteredRoomLoad>;
  readonly multiZone: MultiZoneVentilationResult | null;
}

/** The ASHRAE 62.1 system check for a unit, or null when it serves no zone. */
export function unitVentilation(elements: Elements, served: ServedUnit, zoneAirflowsCfm: Readonly<Record<string, number>>): MultiZoneVentilationResult | null {
  if (served.zones.length === 0) return null;
  return evaluateMultiZoneSystemFromModel(elements, served.unit.id, {
    standard: "ashrae_62_1",
    method: "appendix_a",
    ...(Object.keys(zoneAirflowsCfm).length > 0 ? { zoneAirflows: zoneAirflowsCfm } : {}),
  });
}

/** The unit's load at its own peak hour, or null when none of its rooms has a worked load. */
export function unitCoolingLoad(elements: Elements, input: UnitCoolingInput): UnitCoolingLoad | null {
  const { unit, spaceIds } = input.served;
  const mine = new Set<string>(spaceIds);
  const rooms = input.spaces.filter((s) => mine.has(s.spaceId));
  if (rooms.length === 0) return null;
  const roomAirflow = rooms.reduce((sum, r) => sum + r.supplyAirflowM3PerS, 0);
  const roomOutdoorAir = rooms.reduce((sum, r) => sum + r.outdoorAirM3PerS, 0);
  // A constant-volume unit moves its scheduled airflow; a unit short of the rooms' airflow must move more.
  const supplyCfm = Math.max(readPartNumericParam(elements, unit, UNIT_SUPPLY_CFM_PARAMS) ?? 0, convert(roomAirflow, "m3/s", "cfm"));
  const scheduledOutdoorAir = readPartNumericParam(elements, unit, UNIT_OUTDOOR_CFM_PARAMS);
  const neededOutdoorAir = input.multiZone?.votCfm ?? null;
  const outdoorAirCfm = scheduledOutdoorAir === null && neededOutdoorAir === null ? convert(roomOutdoorAir, "m3/s", "cfm") : Math.max(0, scheduledOutdoorAir ?? 0, neededOutdoorAir ?? 0);
  const pressure = unitOrSectionNumber(elements, unit, "fan", FAN_PRESSURE_PARAMS);
  const efficiency = unitOrSectionNumber(elements, unit, "fan", FAN_EFFICIENCY_PARAMS);
  const fanPressureRisePa = pressure !== null && pressure > 0 ? pressure : DEFAULT_SUPPLY_FAN.pressureRisePa;
  const fanTotalEfficiency = efficiency !== null && efficiency > 0 && efficiency <= 1 ? efficiency : DEFAULT_SUPPLY_FAN.totalEfficiency;
  const fanHeatW = supplyFanHeatW(convert(supplyCfm, "cfm", "m3/s"), fanPressureRisePa, fanTotalEfficiency);
  const recovery = unitRecovery(elements, unit);
  const peak = unitCoolingPeak({
    rooms: rooms.map((r) => {
      const enteredLoad = input.enteredLoads?.get(r.spaceId);
      return { supplyAirflowM3PerS: r.supplyAirflowM3PerS, coolingHours: r.coolingHours, ...(enteredLoad ? { enteredLoad, enteredOnly: enteredLoad.only } : {}) };
    }),
    outdoorAirM3PerS: convert(outdoorAirCfm, "cfm", "m3/s"),
    fanHeatW,
    ...(recovery ? { recovery } : {}),
  });
  if (!peak) return null;
  // A net rating already has the fan's heat taken off. The peak has it in, so it goes back on the rating.
  const net = readPartNumericParam(elements, unit, UNIT_NET_CAPACITY_BTUH_PARAMS);
  const tons = readPartNumericParam(elements, unit, UNIT_RATED_TONS_PARAMS);
  return {
    peak,
    sumOfRoomPeaksW: rooms.reduce((sum, r) => {
      const entered = input.enteredLoads?.get(r.spaceId);
      return sum + (entered ? entered.sensibleW + entered.latentW : 0) + (entered?.only ? 0 : (r.coolingTotalW ?? 0));
    }, 0),
    supplyCfm,
    outdoorAirCfm,
    fanPressureRisePa,
    fanTotalEfficiency,
    fanAssumed: fanPressureRisePa !== pressure || fanTotalEfficiency !== efficiency,
    recovery,
    ratedW: net !== null ? convert(net, "Btu/h", "W") + fanHeatW : tons !== null ? convert(tons, "ton_r", "W") : null,
    ratedFrom: net !== null ? "net_rating" : tons !== null ? "nominal_tons" : null,
  };
}
