// SPDX-License-Identifier: Apache-2.0
import { asElementId, recordsOfKinds, type BimElement, type PartSection } from "@permitzip/bim-kernel";
import { isHardwarePoint, type ControlPoint, type ControlPointType } from "./points";

/**
 * Reads the six terminals an older `mechanical.rtu_controls` record holds as
 * control points, so a model saved with one still shows them. Nothing is
 * written: a control point with the same purpose takes the older one's place,
 * and only a terminal someone typed is given.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const OLDER_RTU_KIND = "mechanical.rtu_controls";
export const OLDER_RTU_TAGS = ["SF-CMD", "SF-STS", "SAT", "ZT", "ZCO2", "OA-CMD"] as const;
export type OlderRtuTag = (typeof OLDER_RTU_TAGS)[number];

interface Meaning {
  readonly name: string;
  readonly type: ControlPointType;
  readonly units?: string;
  /** The unit's section it is on, by role; the purpose is then "<section id>.<key>". */
  readonly role?: PartSection["role"];
  readonly key: string;
  /** On the room sensor, not the unit. */
  readonly room?: true;
}
const MEANING: Readonly<Record<OlderRtuTag, Meaning>> = {
  "SF-CMD": { name: "Supply fan start/stop", type: "BO", role: "fan", key: "start" },
  "SF-STS": { name: "Supply fan proof", type: "BI", role: "fan", key: "proof" },
  SAT: { name: "Supply air temperature", type: "AI", units: "°F", key: "supply.temperature" },
  ZT: { name: "Space temperature", type: "AI", units: "°F", key: "space.temperature", room: true },
  ZCO2: { name: "Space CO2", type: "AI", units: "ppm", key: "space.co2", room: true },
  "OA-CMD": { name: "Outdoor air damper command", type: "AO", units: "%", role: "damper", key: "command" },
};

/** The section and purpose an older tag stands for on this unit. */
export function olderPurpose(sections: readonly PartSection[], tag: OlderRtuTag): { readonly purpose: string; readonly sectionId?: string } {
  const m = MEANING[tag];
  if (!m.role) return { purpose: m.key };
  const at = sections.filter((s) => s.role === m.role);
  const section = at.find((s) => s.id === "oa_damper") ?? at[0];
  return section ? { purpose: `${section.id}.${m.key}`, sectionId: section.id } : { purpose: `${m.role === "fan" ? "supply_fan" : "oa_damper"}.${m.key}` };
}

export interface OlderPoint {
  readonly recordId: string;
  readonly unitId: string;
  /** The controller its terminals are on: they mean nothing on another one. */
  readonly controllerId: string;
  readonly point: ControlPoint;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export function olderRtuPoints(elements: Elements, sectionsAt: (partId: string) => readonly PartSection[]): OlderPoint[] {
  const out: OlderPoint[] = [];
  for (const el of recordsOfKinds(elements, [OLDER_RTU_KIND])) {
    const r = el as unknown as Readonly<Record<string, unknown>>;
    const [recordId, unitId, controllerId, sensorId] = [text(r["id"]), text(r["equipmentId"]), text(r["controllerId"]), text(r["sensorId"])];
    const channels = r["channels"];
    if (r["deleted"] || !recordId || elements[unitId]?.kind !== "part" || typeof channels !== "object" || channels === null) continue;
    const proof = text(r["fanProof"]);
    for (const tag of OLDER_RTU_TAGS) {
      const m = MEANING[tag];
      const hostId = m.room ? sensorId : unitId;
      if (!hostId) continue;
      const { purpose, sectionId } = m.room ? { purpose: m.key, sectionId: undefined } : olderPurpose(sectionsAt(unitId), tag);
      // A fan's own command read back is not proof: with no switch chosen, its terminal proves nothing.
      const proven = tag !== "SF-STS" || proof === "differential-pressure" || proof === "airflow-switch";
      out.push({
        recordId, unitId, controllerId,
        point: {
          id: asElementId(`${recordId}#${tag}`), purpose, hostId, name: m.name, tag, type: m.type, ...(sectionId ? { sectionId } : {}), ...(m.room ? { servesId: unitId } : {}),
          terminal: proven ? text((channels as Readonly<Record<string, unknown>>)[tag]) : "", network: "", access: "", units: m.units ?? "",
          signal: tag !== "SF-STS" ? "" : proof === "differential-pressure" ? "Differential pressure switch" : proof === "airflow-switch" ? "Airflow switch" : "",
          setpoint: "", range: "", alarm: false, alarmLimits: "", trend: false, trendInterval: null, trendChange: null, failPosition: "", graphic: false, fieldCheck: "",
          furnished: "", group: "", notes: "", onSchematic: isHardwarePoint(m.type), interlockIds: [], interlockLogic: "any",
        },
      });
    }
  }
  return out;
}
