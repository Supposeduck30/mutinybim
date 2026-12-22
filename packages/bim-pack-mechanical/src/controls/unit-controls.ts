// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ElementId, PartInstance } from "@permitzip/bim-kernel";
import { exhaustCfmOf, unitPointsOf } from "../sequence/unit";
import { isHardwarePoint, type ControlPointType } from "./points";
import { controlLinks, controlName, controlsIndexOf, sectionsOf, type ResolvedControlPoint } from "./resolve";
import { starterPointsOf } from "./starter";

/**
 * One unit's controls as its drawings show them: every point that serves it,
 * what its sections still call for, and the controllers they land on. A
 * terminal is only ever one a record in the model gives.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface UnitPoint {
  /** The control point, or null while it is only proposed. */
  readonly id: ElementId | null;
  readonly purpose: string;
  readonly tag: string;
  readonly name: string;
  readonly type: ControlPointType | string;
  readonly signal: string;
  /** "" when no record gives one. */
  readonly terminal: string;
  readonly hostId: string;
  readonly sectionId: string | null;
}

export interface UnitController {
  readonly part: PartInstance;
  readonly mark: string;
  readonly typeName: string;
  /** The unit's own controller: a section of its type. */
  readonly onboard: boolean;
  /** The controller above it: the source of a control link that runs to this one. */
  readonly supervisor: string | null;
  readonly wired: number;
  readonly terminals: number;
  /** Each device with a point here, how many each way, and network values. */
  readonly devices: readonly { readonly id: string; readonly mark: string; readonly inputs: number; readonly outputs: number; readonly values: number }[];
}

export interface UnitControls {
  readonly unitId: string;
  /** Wired points on the unit itself, then those its sections call for and nobody has added. */
  readonly unit: readonly UnitPoint[];
  /** Wired points on other devices that serve it: room sensors. */
  readonly room: readonly (UnitPoint & { readonly device: string })[];
  /** Fans its points start or that serve it, each with its wired points. */
  readonly exhaust: readonly { readonly part: PartInstance; readonly mark: string; readonly cfm: number | null; readonly points: readonly UnitPoint[] }[];
  readonly controllers: readonly UnitController[];
  /** Marks of wired points that land on no controller. */
  readonly loose: readonly string[];
  readonly reads: readonly ElementId[];
}

const shown = (r: ResolvedControlPoint): UnitPoint => ({
  id: r.olderRecordId ?? r.point.id, purpose: r.point.purpose, tag: r.point.tag, name: r.point.name, type: r.point.type, signal: r.point.signal,
  terminal: r.controller ? r.point.terminal : "", hostId: r.point.hostId, sectionId: r.section?.id ?? null,
});

const isOutput = (type: string): boolean => type === "BO" || type === "AO";

export function unitControlsOf(elements: Elements, unitId: string): UnitControls | null {
  const unit = elements[unitId];
  if (unit?.kind !== "part") return null;
  const own = unitPointsOf(elements, unitId);
  const older = controlsIndexOf(elements).older.filter((r) => r.systemId === unitId);
  const fans = new Map<string, PartInstance>();
  for (const r of own.exhaust) if (r.host) fans.set(r.host.id, r.host);
  const all = [...new Set([...own.points, ...own.exhaust, ...own.exhaustProof.values(), ...older])];
  const wired = all.filter((r) => r.host && isHardwarePoint(r.point.type));

  const recorded = wired.filter((r) => r.host?.id === unitId).map(shown);
  const purposes = new Set(recorded.map((p) => p.purpose));
  // A point without a purpose still answers for its section and type, so the same point is never proposed beside it.
  const said = new Set(recorded.filter((p) => !p.purpose).map((p) => `${p.sectionId ?? ""}\n${p.type}`));
  const proposed = starterPointsOf(elements, unit)
    .filter((s) => isHardwarePoint(s.type) && !purposes.has(s.key) && !said.has(`${s.sectionId ?? ""}\n${s.type}`))
    .map((s): UnitPoint => ({ id: null, purpose: s.key, tag: s.tag ?? s.name, name: s.name, type: s.type, signal: s.signal ?? "", terminal: "", hostId: unitId, sectionId: s.sectionId ?? null }));

  const links = [...controlLinks(elements).values()];
  const byController = new Map<string, { part: PartInstance; onboard: boolean; points: ResolvedControlPoint[] }>();
  for (const r of all) {
    if (!r.controller || !r.host) continue;
    const entry = byController.get(r.controller.id) ?? { part: r.controller, onboard: r.onboard, points: [] };
    entry.points.push(r);
    byController.set(r.controller.id, entry);
  }
  const controllers = [...byController.values()].map(({ part, onboard, points }): UnitController => {
    const devices = new Map<string, { id: string; mark: string; inputs: number; outputs: number; values: number }>();
    for (const r of points) {
      if (!r.host) continue;
      const d = devices.get(r.host.id) ?? { id: r.host.id, mark: controlName(elements, r.host.id), inputs: 0, outputs: 0, values: 0 };
      d[!isHardwarePoint(r.point.type) ? "values" : isOutput(r.point.type) ? "outputs" : "inputs"] += 1;
      devices.set(r.host.id, d);
    }
    const above = links.find((l) => l.deviceIds.has(part.id) && l.controllerId !== part.id && isController(elements, l.controllerId));
    const type = elements[part.typeId];
    const hardware = points.filter((r) => isHardwarePoint(r.point.type));
    return {
      part, onboard, mark: controlName(elements, part.id), typeName: type?.kind === "part_type" ? type.definition.typeName : "", supervisor: above ? above.controllerId : null,
      wired: hardware.length, terminals: hardware.filter((r) => r.point.terminal !== "").length,
      devices: [...devices.values()].sort((a, b) => Number(b.id === unitId) - Number(a.id === unitId) || a.mark.localeCompare(b.mark, "en-US", { numeric: true })),
    };
  }).sort((a, b) => b.wired - a.wired || a.mark.localeCompare(b.mark, "en-US", { numeric: true }));

  const reads = new Set<string>([unitId, unit.typeId]);
  for (const r of all) {
    for (const id of [r.olderRecordId ?? r.point.id, r.host?.id, r.host?.typeId, r.controller?.id, r.controller?.typeId, r.link?.id]) if (id) reads.add(id);
  }
  for (const c of controllers) if (c.supervisor) reads.add(c.supervisor);
  return {
    unitId, unit: [...recorded, ...proposed],
    room: wired.filter((r) => r.host && r.host.id !== unitId && !fans.has(r.host.id) && sectionsOf(elements, r.host).some((s) => s.role === "sensor")).map((r) => ({ ...shown(r), device: controlName(elements, r.point.hostId) })),
    exhaust: [...fans.values()].map((part) => ({ part, mark: controlName(elements, part.id), cfm: exhaustCfmOf(elements, part), points: wired.filter((r) => r.host?.id === part.id).map(shown) })),
    controllers,
    loose: wired.filter((r) => !r.controller).map((r) => r.point.tag),
    reads: [...reads].sort() as ElementId[],
  };
}

function isController(elements: Elements, id: string): boolean {
  const el = elements[id];
  return el?.kind === "part" && sectionsOf(elements, el).some((s) => s.role === "controls");
}
