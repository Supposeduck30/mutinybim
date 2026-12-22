// SPDX-License-Identifier: Apache-2.0
import {
  connectorRoleOf, elementsOfKind, isLiveElement, leafSpaceIndex, orderedPartSections, partNode, runNeighbours,
  spaceAreaM2, spaceAt, zoneSpaceIds, zonesServedBy,
  type ElementId, type ModelState, type PartConnector, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { readHvacProductData } from "@permitzip/bim-pack-thermal";
import { convert, to } from "@permitzip/bim-units";
import { resolveAirTerminalFlow } from "../air-terminal-flow";
import { returnOpensToPlenum } from "../units/unit-description";

const cfm = (m3s: number | undefined) => m3s === undefined ? null : convert(m3s, "m3/s", "cfm");
type AirStream = "supply_air" | "return_air";

/** Only allocate a known surplus when the whole set of served spaces and connected outlets can be located. */
function assumedFlows(
  elements: ModelState["elements"], unitId: ElementId, residual: number | null,
  outlets: readonly { spaceId: ElementId | null }[],
): Array<{ spaceId: ElementId; cfm: number }> {
  if (residual === null || !Number.isFinite(residual) || residual <= 0) return [];
  const leaves = leafSpaceIndex(elements);
  const served = new Set<ElementId>();
  for (const zone of zonesServedBy(elements, unitId)) {
    if (!isLiveElement(zone)) continue;
    const members = zoneSpaceIds(zone);
    if (!members.length) return [];
    for (const id of members) {
      if (!isLiveElement(elements[id])) return [];
      const rooms = leaves(id);
      if (!rooms.length) return [];
      for (const room of rooms) served.add(room);
    }
  }
  for (const id of new Set(outlets.map(o => o.spaceId))) {
    if (id === null || !served.delete(id)) return [];
  }
  const areas = new Map<ElementId, number>();
  let total = 0;
  for (const id of [...served].sort()) {
    const space = elements[id];
    if (space?.kind !== "space" || !isLiveElement(space)) return [];
    const area = spaceAreaM2(elements, space);
    if (area === null || !Number.isFinite(area) || area <= 0) return [];
    areas.set(id, area);
    total += area;
  }
  if (!Number.isFinite(total) || total <= 0) return [];
  return [...areas].map(([spaceId, area]) => ({ spaceId, cfm: residual * (area / total) }));
}

/** Compare the rating with physical supply outlets. Report floor-area estimates separately. */
export function supplyReview(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition, trace: ReturnType<typeof traceAirflow>) {
  const data = readHvacProductData({ def, values: part.values, sections: orderedPartSections(def.sections) });
  const ratedCfm = cfm(data.airflowM3s?.value);
  const outdoorCfm = cfm(data.outdoorAirM3s?.value);
  const { outlets, connectedCfm } = terminalFlows(elements, trace.supply);
  const returns = terminalFlows(elements, trace.returnAir);
  const differenceCfm = ratedCfm !== null && connectedCfm !== null ? ratedCfm - connectedCfm : null;
  const assumed = assumedFlows(elements, part.id, differenceCfm, outlets);
  return { ratedCfm, outdoorCfm, connectedCfm, differenceCfm, outlets, assumed,
    returnCfm: returns.connectedCfm, grilles: returns.outlets };
}

/** Drawings and test records depend on these two networks, including their systems and part types. */
export function traceAirflow(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition) {
  const reads = new Set<ElementId>();
  const supply = traceTerminals(elements, part, def, "supply_air", reads);
  const returnAir = returnOpensToPlenum(part, def) ? plenumGrilles(elements, part, reads) : traceTerminals(elements, part, def, "return_air", reads);
  return { reads, supply, returnAir };
}

interface Trace {
  readonly kind: AirStream;
  readonly visited: ReadonlySet<string>;
  readonly terminals: ReadonlyMap<ElementId, PartInstance>;
  /** False: something on the way could not be followed, so a total would be wrong. */
  readonly complete: boolean;
}

/**
 * The grilles whose air reaches a unit through the ceiling plenum: return grilles in the rooms it serves, with
 * nothing on their necks. No duct says which unit they belong to, so a room with a second unit is left unknown.
 */
function plenumGrilles(elements: ModelState["elements"], part: PartInstance, reads: Set<ElementId>): Trace {
  const leaves = leafSpaceIndex(elements);
  const served = new Set<ElementId>();
  for (const zone of zonesServedBy(elements, part.id).filter(isLiveElement)) {
    reads.add(zone.id);
    for (const room of zoneSpaceIds(zone).flatMap(leaves)) served.add(room);
  }
  let complete = served.size > 0;
  for (const zone of elementsOfKind(elements, "zone")) {
    if (!isLiveElement(zone) || !zone.servedBy || zone.servedBy === part.id) continue;
    if (zoneSpaceIds(zone).flatMap(leaves).some(room => served.has(room))) complete = false;
  }
  const visited = new Set<string>();
  const terminals = new Map<ElementId, PartInstance>();
  for (const el of elementsOfKind(elements, "part")) {
    const type = isLiveElement(el) ? elements[el.typeId] : undefined;
    if (type?.kind !== "part_type" || type.definition.category !== "air_terminal") continue;
    const necks = type.definition.connectors.filter(c => c.domain === "duct" && c.systemKind === "return_air" && !c.openAsDesigned && !el.links?.[c.id]);
    const room = necks.length ? spaceAt(elements, el.levelId, el.position) : undefined;
    if (!room || !served.has(room.id)) continue;
    for (const id of [el.id, el.typeId, room.id]) reads.add(id);
    for (const c of necks) visited.add(partNode(el.id, c.id));
    terminals.set(el.id, el);
  }
  return { kind: "return_air", visited, terminals, complete };
}

function traceTerminals(elements: ModelState["elements"], part: PartInstance, def: PartTypeDefinition, kind: AirStream, reads: Set<ElementId>): Trace {
  const matches = (c: PartConnector) => c.domain === "duct" && c.systemKind === kind;
  const direction = kind === "supply_air" ? "out" : "in";
  const visited = new Set<string>();
  const terminals = new Map<ElementId, PartInstance>();
  const pending = def.connectors.filter(c => matches(c) && c.flowDirection === direction).map(c => partNode(part.id, c.id));
  let complete = true;
  while (pending.length) {
    const node = pending.pop();
    if (node === undefined) break;
    if (visited.has(node)) continue;
    visited.add(node);
    const hash = node.indexOf("#");
    const el = elements[hash < 0 ? node : node.slice(0, hash)];
    if (el) reads.add(el.id);
    if (!el || !isLiveElement(el)) {
      complete = false;
      continue;
    }
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      reads.add(el.systemId);
      const system = elements[el.systemId];
      if (system?.kind !== "mep_system" || !isLiveElement(system) || system.systemKind !== kind) {
        complete = false;
        continue;
      }
    } else if (el.kind === "part") {
      reads.add(el.typeId);
      const type = elements[el.typeId];
      const port = hash < 0 ? "" : node.slice(hash + 1);
      if (type?.kind !== "part_type" || !isLiveElement(type) || !type.definition.connectors.some(c => c.id === port && matches(c))) {
        complete = false;
        continue;
      }
      if (el.id !== part.id) {
        const role = connectorRoleOf(elements, el, port);
        if (role === "load" && type.definition.category === "air_terminal") {
          terminals.set(el.id, el);
          continue;
        }
        // A second source shares the outlets. A non-terminal load cannot be counted as a room outlet.
        if (role !== "passthrough") {
          complete = false;
          continue;
        }
      }
    } else {
      complete = false;
      continue;
    }
    pending.push(...runNeighbours(elements, node));
  }
  return { kind, visited, terminals, complete };
}

function terminalFlows(elements: ModelState["elements"], trace: Trace) {
  const outlets: Array<{ id: ElementId; levelId: ElementId; mark: string; cfm: number | null; spaceId: ElementId | null }> = [];
  let complete = trace.complete;
  let total = 0;
  for (const { id, mark, levelId, position } of trace.terminals.values()) {
    const result = resolveAirTerminalFlow(elements, id);
    // A room-facing opening is not another duct collar. Count only complete, connected necks of this service.
    const necks = result.connectors.filter(c => c.role === trace.kind && !c.openAsDesigned);
    let flow: number | null = result.usable && necks.length ? 0 : null;
    for (const neck of necks) {
      if (flow === null || neck.flowM3s === null || !neck.connectorId || !trace.visited.has(partNode(id, neck.connectorId))) {
        flow = null;
        break;
      }
      flow += to(neck.flowM3s, "cfm");
    }
    if (flow === null) complete = false;
    else total += flow;
    const room = spaceAt(elements, levelId, position);
    outlets.push({ id, levelId, mark: mark || id, cfm: flow, spaceId: room && isLiveElement(room) ? room.id : null });
  }
  outlets.sort((a, b) => a.id.localeCompare(b.id));
  const connectedCfm = complete && outlets.length ? total : null;
  return { outlets, connectedCfm };
}
