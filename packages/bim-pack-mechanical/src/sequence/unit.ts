// SPDX-License-Identifier: Apache-2.0
import { paramValue, OUTDOOR_AIR_CFM_PARAMS, EXHAUST_CFM_PARAMS, type BimElement, type PartInstance, type PartSection } from "@permitzip/bim-kernel";
import { controlName, controlsIndexOf, sectionsOf, type ResolvedControlPoint } from "../controls/resolve";

/**
 * What a unit has and moves, for its sequence of operation: read from its
 * type's sections (role and params, never the words in a name), its own
 * parameters and the control points that serve it. A value the model doesn't
 * have is null with a reason.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface Airflow {
  readonly cfm: number | null;
  readonly reason?: string;
}
const known = (cfm: number): Airflow => ({ cfm });
const unknown = (reason: string): Airflow => ({ cfm: null, reason });

export interface UnitFacts {
  readonly unit: PartInstance;
  readonly mark: string;
  readonly sections: readonly PartSection[];
  readonly fan: PartSection | null;
  /** "other": a heating coil whose type doesn't say gas or electric. */
  readonly heat: "gas" | "electric" | "other" | null;
  readonly heatStages: number | null;
  readonly cooling: "dx" | "other" | null;
  readonly coolingStages: number | null;
  readonly reheat: "hot_gas" | "electric" | "other" | null;
  readonly outdoorDamper: PartSection | null;
  readonly economizer: boolean;
  readonly relief: "barometric" | "powered" | null;
  readonly smoke: readonly PartSection[];
  readonly airflow: { readonly supply: Airflow; readonly outdoor: Airflow; readonly stages: readonly number[] };
}

const SUPPLY_PARAMS = ["supply_airflow_cfm", "supply_cfm", "airflow", "supply_airflow"] as const;

function numberOf(elements: Elements, part: PartInstance, names: readonly string[]): number | null {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  for (const n of names) {
    const v = paramValue(type.definition, part.values, n);
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}
const wholeCount = (section: PartSection | null | undefined, ...names: string[]): number | null => {
  for (const n of names) {
    const v = section?.params?.[n];
    if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  }
  return null;
};

export function unitFactsOf(elements: Elements, unitId: string): UnitFacts | null {
  const unit = elements[unitId];
  if (unit?.kind !== "part") return null;
  const sections = sectionsOf(elements, unit);
  const role = (...roles: string[]): PartSection | null => sections.find((s) => roles.includes(s.role)) ?? null;
  const medium = (s: PartSection | null): unknown => s?.params?.medium;
  const [heating, cooling, reheat, compressor] = [role("heating_coil"), role("cooling_coil"), role("reheat"), role("compressor")];
  // The damper on the outdoor side: the one fed by the intake, by the contract's id, or the only one.
  const dampers = sections.filter((s) => s.role === "damper");
  const outdoorDamper = dampers.find((s) => s.id === "oa_damper") ?? (dampers.length === 1 ? (dampers[0] ?? null) : null);
  const relief = role("powered_exhaust") ? "powered" as const : role("relief") ? "barometric" as const : null;
  const supply = numberOf(elements, unit, SUPPLY_PARAMS);
  const outdoor = numberOf(elements, unit, OUTDOOR_AIR_CFM_PARAMS);
  const stages: number[] = [];
  for (let n = 1; n <= 6; n += 1) {
    const cfm = numberOf(elements, unit, [`cooling_stage_${n}_airflow_cfm`]);
    if (cfm === null) break;
    stages.push(cfm);
  }
  return {
    unit, mark: controlName(elements, unit.id), sections, fan: sections.find((s) => s.role === "fan") ?? null,
    heat: !heating ? null : medium(heating) === "gas" ? "gas" : medium(heating) === "electric" ? "electric" : "other",
    heatStages: wholeCount(heating, "stages", "heat_stages"),
    cooling: !cooling && !compressor ? null : compressor || medium(cooling) === "dx" ? "dx" : "other",
    coolingStages: wholeCount(cooling, "stages", "cooling_stages") ?? wholeCount(compressor, "stages") ?? (stages.length > 0 ? stages.length : null),
    reheat: !reheat ? null : medium(reheat) === "hot_gas" ? "hot_gas" : medium(reheat) === "electric" ? "electric" : "other",
    outdoorDamper,
    economizer: outdoorDamper?.params?.control === "modulating",
    relief,
    smoke: sections.filter((s) => s.role === "smoke_detector" || (s.role === "sensor" && s.params?.sensor_kind === "smoke")),
    airflow: {
      supply: supply === null ? unknown("the unit has no supply airflow") : known(supply),
      outdoor: outdoor === null ? unknown("the unit has no outdoor airflow") : known(outdoor),
      stages,
    },
  };
}

/** What a point is for, kept when it is made from a starter ("supply_fan.proof"). */
export const POINT_PURPOSE = "mechanical.point_purpose";
export function pointPurpose(elements: Elements, pointId: string): string {
  const el: object | undefined = elements[pointId];
  const values = el && "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const v = values?.[POINT_PURPOSE];
  return typeof v === "string" ? v.trim() : "";
}

export interface UnitPoints {
  /** On the unit, listed under it, or serving it. */
  readonly points: readonly ResolvedControlPoint[];
  /** First point for each purpose, in id order. */
  readonly byPurpose: ReadonlyMap<string, ResolvedControlPoint>;
  /** Start points of other equipment that one of this unit's points starts or releases, or that serve this unit. */
  readonly exhaust: readonly ResolvedControlPoint[];
  /** The proof point of each of those fans, by the fan's id. */
  readonly exhaustProof: ReadonlyMap<string, ResolvedControlPoint>;
}

const EXHAUST = "exhaust.";

export function unitPointsOf(elements: Elements, unitId: string): UnitPoints {
  const index = controlsIndexOf(elements);
  const points = index.points.filter((r) => r.systemId === unitId || r.host?.id === unitId);
  const own = new Set(points.map((r) => r.point.id as string));
  const byPurpose = new Map<string, ResolvedControlPoint>();
  for (const r of points) {
    const purpose = pointPurpose(elements, r.point.id);
    if (purpose && !byPurpose.has(purpose)) byPurpose.set(purpose, r);
  }
  const exhaust = index.points.filter((r) => r.host !== null && r.host.id !== unitId && numberOf(elements, r.host, EXHAUST_CFM_PARAMS) !== null
    && (r.interlocks.some((i) => own.has(i.id)) || (own.has(r.point.id) && pointPurpose(elements, r.point.id) === `${EXHAUST}start`)));
  const fans = new Set(exhaust.map((r) => r.host?.id));
  const exhaustProof = new Map(index.points.flatMap((r) => (r.host && fans.has(r.host.id) && pointPurpose(elements, r.point.id) === `${EXHAUST}proof` ? [[r.host.id as string, r] as const] : [])));
  return { points, byPurpose, exhaust, exhaustProof };
}

/** The room humidity its EnergyPlus run holds with reheat, when the unit has one. */
export const energyHumidityOf = (elements: Elements, part: PartInstance): number | null => numberOf(elements, part, ["dehumidification_setpoint_rh_pct"]);

export const exhaustCfmOf = (elements: Elements, part: PartInstance): number | null => numberOf(elements, part, EXHAUST_CFM_PARAMS);
