// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, draftElements, elementsOfKind, finish, guard, isLiveElement, refuse,
  leafSpaceIndex, paramValue, spaceAt, TrackedReader, zoneSpaceIds, zonesServedBy, type BimElement, type ElementKindItem,
  type ModelElementBase, type ModelState, type PackCommandDef, type PartInstance,
} from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { ownControllerSection } from "../controls/resolve";
import { mechanicalLogicalLinks, type MechanicalLogicalLink } from "../connections/couplings";

import { deviceProblem, deviceSchema, mappingEdit, RTU_POINTS, terminalNumbers, type RtuTag } from "./bacnet";
import { trends } from "./policies";

export { RTU_POINTS, type RtuTag };
const kind = "mechanical.rtu_controls";
const id = z.string().min(1).max(180);
const point = z.enum(RTU_POINTS.map(p => p.tag));
// An empty channel means a design requirement still waiting for termination.
const assignments = z.record(point, z.string().max(5));
const configuration = z.object({
  equipmentId: id, controllerId: id, sensorId: id.or(z.literal("")),
  spaceId: id.or(z.literal("")), network: z.string().trim().max(60),
  channels: assignments,
  // Older records have terminations but no declared independent proof method.
  fanProof: z.enum(["differential-pressure", "airflow-switch", "unassigned"]).optional(),
  exhaustId: id.or(z.literal("")).optional(),
});
export const observation = z.object({
  testId: id, witness: z.string().trim().min(1).max(120), date: z.iso.date(),
  result: z.enum(["pass", "fail"]), observation: z.string().trim().min(1).max(1200),
});
const stored = configuration.extend({
  kind: z.literal(kind), id: z.string(), template: z.literal("rtu-v1"),
  bacnet: deviceSchema.optional(), designRevision: z.number().int().nonnegative().optional(),
  history: z.array(observation.extend({ basis: z.string() })).optional(),
});
const edit = z.object({
  type: z.literal("mechanical.configure_rtu"), equipmentId: id, controllerId: id,
  expectedVersion: z.number().int().nonnegative().nullable().optional(),
  changes: configuration.omit({ equipmentId: true, controllerId: true, channels: true }).partial()
    .extend({ bacnet: mappingEdit.optional(), channels: z.partialRecord(point, z.string().max(5)).optional() }).strict(),
}).strict();
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes {
    "mechanical.configure_rtu": z.output<typeof edit>;
  }
}
export type RtuChanges = z.output<typeof edit>["changes"];
type Elements = ModelState["elements"];
export const recordId = (equipmentId: string) => asElementId("bas:" + equipmentId);

/** The kernel indexes open add-on kinds. Keep their data typed at the store boundary. */
type ControlsRecord = ModelElementBase & z.output<typeof stored>;
export function putControls(working: Record<string, BimElement | ControlsRecord>, value: ControlsRecord) {
  working[value.id] = value;
}

/** Pack reads are also callable directly from ctx.read, outside the kit helpers. */
export function missingRtuReads(scope: PackReadScope | undefined, mode: "simulation" | "review" | "drawings") {
  const kinds = ["part", "part_type", "service_link", kind, "space", "room", "zone"];
  if (mode !== "simulation") kinds.push("mep_system", "run_segment", "run_fitting", "load_point");
  if (mode === "drawings") kinds.push("view", "sheet", "viewport");
  return kinds.filter(name => !scope?.holdsAll(name));
}

/** Capture when a user starts a draft. Null means there was no assignment record. */
export function controlsVersion(elements: Elements, equipmentId: string) {
  return elements[recordId(equipmentId)]?.version ?? null;
}

function channelProblem(channels: z.output<typeof assignments>, expanded = false): string | null {
  const used = expanded ? terminalNumbers() : new Set<string>();
  for (const { tag, io } of RTU_POINTS) {
    const channel = channels[tag];
    if (!channel) continue;
    if (!channel.startsWith(io) || !/^(AI|AO|BI|BO)[1-9][0-9]{0,2}$/.test(channel)) return tag + " needs " + io + "1 through " + io + "999.";
    if (used.has(channel)) return channel + " is already assigned on this controller.";
    used.add(channel);
  }
  return null;
}

function record(el: object | undefined) {
  const r = stored.safeParse(el);
  if (!r.success || recordId(r.data.equipmentId) !== r.data.id || channelProblem(r.data.channels, !!r.data.bacnet) || deviceProblem(r.data.bacnet)) return null;
  return r.data;
}

export const RTU_CONTROL_KIND: ElementKindItem = {
  kind, label: "Rooftop unit controls", nature: "intent", upgrade: { newForOlderPeers: true },
  read: el => record(el) ? { ok: true } : { ok: false, reason: "Invalid rooftop controls or duplicate channel." },
};

export function controlEquipment(elements: Elements) {
  return elementsOfKind(elements, "part").filter(part => {
    const type = elements[part.typeId];
    return isLiveElement(part) && type?.kind === "part_type" && isLiveElement(type) && type.definition.connectors.some(c => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out");
  }).sort((a, b) => Number(!!elements[recordId(b.id)]) - Number(!!elements[recordId(a.id)]) || (a.mark || a.id).localeCompare(b.mark || b.id));
}

function device(elements: Elements, key: string) {
  const part = elements[key];
  if (part?.kind !== "part" || !isLiveElement(part)) return null;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type" || !isLiveElement(type)) return null;
  return { part, def: type.definition };
}

function exhaustFan(elements: Elements, key: string) {
  const fan = device(elements, key);
  if (!fan?.def.connectors.some(c => c.domain === "duct" && c.systemKind === "exhaust_air" && c.flowDirection === "in")) return null;
  const cfm = paramValue(fan.def, fan.part.values, "exhaust_cfm");
  return typeof cfm === "number" && Number.isFinite(cfm) && cfm > 0 ? { ...fan, cfm } : null;
}

export function exhaustFans(elements: Elements) {
  return elementsOfKind(elements, "part").flatMap(part => {
    const fan = exhaustFan(elements, part.id);
    return fan ? [{ id: part.id, mark: part.mark || part.id, cfm: fan.cfm }] : [];
  });
}

export function controlContext(elements: Elements, equipmentId: string, links?: readonly MechanicalLogicalLink[]) {
  const unit = device(elements, equipmentId);
  if (!unit || !unit.def.connectors.some(c => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out")) return null;
  const intent = elements[recordId(equipmentId)];
  const config = intent && isLiveElement(intent) ? record(intent) : null;
  const inputs = (links ?? mechanicalLogicalLinks(elements)).filter(l => l.kind === "control" || l.kind === "signal");
  // A description alone cannot create a controls interface. Check both physical ports.
  const sources = (target: PartInstance, role: "sensor" | "controls") => inputs.flatMap(l => {
    if (l.targetId !== target.id || !isLiveElement(l.link)) return [];
    const from = device(elements, l.sourceId);
    const to = device(elements, target.id);
    if (!from?.def.sections?.some(s => s.role === role) ||
        !from.def.connectors.some(c => c.id === l.sourcePort && c.systemKind === "electrical.controls" && c.flowDirection !== "in") ||
        !to?.def.connectors.some(c => c.id === l.targetPort && c.systemKind === "electrical.controls" && c.flowDirection !== "out")) return [];
    return [{ ...from, linkId: l.link.id }];
  });
  const controllers = sources(unit.part, "controls");
  const controller = controllers.length === 1 ? controllers[0] : undefined;
  // A unit with its own controller takes its room sensor directly.
  const onboard = controllers.length === 0 && ownControllerSection(elements, unit.part) !== null;
  const reportsTo = controller ?? (onboard ? unit : undefined);
  const sensors = reportsTo ? sources(reportsTo.part, "sensor").map(s => ({
    ...s,
    measuresTemperature: s.def.sections?.some(sec => sec.role === "sensor" && sec.params?.zone_temperature === true),
    measuresCO2: s.def.sections?.some(sec => sec.role === "sensor" && sec.params?.zone_co2 === true),
    spaceId: spaceAt(elements, s.part.levelId, s.part.position)?.id,
  })) : [];
  const zones = zonesServedBy(elements, unit.part.id).filter(isLiveElement);
  const leaves = leafSpaceIndex(elements);
  const spaces = new Set(zones.flatMap(z => zoneSpaceIds(z).flatMap(leaves)));
  const sensor = sensors.find(s => s.part.id === config?.sensorId);
  const confirmed = !!sensor?.spaceId && spaces.has(sensor.spaceId) && config?.spaceId === sensor.spaceId;
  const exhaust = config?.exhaustId && config.controllerId === controller?.part.id ? exhaustFan(elements, config.exhaustId) : null;
  return { unit, exhaust, controllers, controller, sensors, sensor, zones, spaces, confirmed, config, onboard };
}

/** Project the same validated channel and source on every output, including the live drawing. */
export function controlPoints(context: NonNullable<ReturnType<typeof controlContext>>) {
  const { unit, sensor, confirmed, controller, config } = context;
  const active = controller && config?.controllerId === controller.part.id ? config : null;
  return RTU_POINTS.map(p => {
    const room = p.tag === "ZT" || p.tag === "ZCO2";
    const sourceId = room ? active?.sensorId || null : unit.part.id;
    const channel = active?.channels[p.tag] || "";
    const supported = p.tag === "ZT" ? sensor?.measuresTemperature : p.tag === "ZCO2" ? sensor?.measuresCO2 : true;
    const independent = p.tag !== "SF-STS" || (!!active?.fanProof && active.fanProof !== "unassigned");
    const mapped = independent && !!channel && !!supported && (!room || confirmed);
    const rule = trends.find(t => t.tag === p.tag);
    const trend = rule?.intervalSec ? rule.intervalSec / 60 + " min" : rule?.method ?? "Review";
    return { ...p, trend, id: unit.part.id + "/" + p.tag, channel, sourceId, mapped };
  });
}

export function controlsOnDrawing(elements: Elements, links: readonly MechanicalLogicalLink[], reads: Set<PartInstance["id"]>) {
  const labels = new Map<string, string[]>();
  for (const link of links) {
    const key = recordId(link.targetId);
    if (!elements[key]) continue;
    const ctx = controlContext(elements, link.targetId, links);
    if (!ctx?.controller || ctx.controller.linkId !== link.link.id || ctx.config?.controllerId !== link.sourceId) continue;
    reads.add(key);
    for (const z of ctx.zones) reads.add(z.id);
    if (ctx.sensor?.spaceId) reads.add(ctx.sensor.spaceId);
    const points = controlPoints(ctx);
    const summary = (...tags: RtuTag[]) => points.filter(p => tags.includes(p.tag)).map(p => p.tag + " " + (p.mapped ? p.channel : "OPEN")).join(" / ");
    labels.set(link.sourceId, [summary("SF-CMD", "SF-STS"), summary("SAT", "OA-CMD")]);
    if (ctx.sensor) labels.set(ctx.sensor.part.id, [summary("ZT", "ZCO2")]);
  }
  return labels;
}

export const CONFIGURE_RTU: PackCommandDef = {
  type: edit.shape.type.value, schema: edit,
  execute(model, input) {
    return guard(() => {
      const parsed = edit.safeParse(input);
      if (!parsed.success) refuse("invalid_value", "Check the unit, controller, I/O and BACnet tags. Device and object instances must be integers from 0 to 4194302.");
      const { equipmentId, controllerId, changes } = parsed.data;
      const reader = new TrackedReader(model);
      const context = controlContext(model.elements, equipmentId);
      if (!context?.controller || context.controller.part.id !== controllerId) refuse("invalid_value", "Connect one controller to the unit's control input.");
      const { controller, unit, sensors, spaces, zones, config } = context;
      for (const d of [unit, controller]) { reader.get(d.part.id); reader.get(d.part.typeId); }
      reader.get(controller.linkId);
      const key = recordId(equipmentId);
      const prior = reader.find(key);
      if (prior && (!config || !isLiveElement(prior))) refuse("already_exists", "This controls record is unavailable.", [key]);
      const expected = parsed.data.expectedVersion;
      if (expected !== undefined && expected !== (prior?.version ?? null)) {
        refuse("invalid_value", "Controls changed while you were editing. Discard the draft and review the latest assignments.", [key]);
      }
      const fresh = config?.controllerId !== controllerId;
      const channels = Object.fromEntries(RTU_POINTS.map(({ tag }) =>
        [tag, changes.channels?.[tag] ?? (fresh ? "" : config.channels[tag])])) as Record<RtuTag, string>;
      const existing = fresh ? undefined : config.bacnet;
      const deviceId = changes.bacnet?.deviceId ?? existing?.deviceId;
      if (changes.bacnet && deviceId === undefined) refuse("invalid_value", "Set the BACnet device ID before assigning objects.");
      const bacnet = deviceId === undefined ? undefined : {
        deviceId, instances: { ...existing?.instances, ...changes.bacnet?.instances },
      };
      const issue = channelProblem(channels, !!bacnet) ?? deviceProblem(bacnet);
      if (issue) refuse("invalid_value", issue);
      const fanProof = changes.fanProof ?? (fresh ? undefined : config.fanProof) ?? "unassigned";
      const exhaustId = changes.exhaustId ?? (fresh ? "" : config.exhaustId ?? "");
      if (exhaustId) {
        const fan = exhaustFan(model.elements, exhaustId);
        if (!fan || exhaustId === equipmentId) refuse("invalid_value", "Select a separate exhaust fan with a rated exhaust airflow.");
        reader.get(fan.part.id);
        reader.get(fan.part.typeId);
      }
      // The pilot supports one unit per DDC. Never silently share a termination.
      for (const el of elementsOfKind(model.elements, kind as BimElement["kind"])) {
        if (el.id === key || !isLiveElement(el)) continue;
        const other = record(el);
        if (bacnet && other?.bacnet?.deviceId === bacnet.deviceId) refuse("in_use", "This BACnet device ID is already used by another controller.", [el.id]);
        if (exhaustId && other?.exhaustId === exhaustId) refuse("in_use", "This exhaust fan already has a control owner.", [el.id]);
        if (other?.controllerId === controllerId) refuse("in_use", "This DDC already serves a different rooftop unit.", [el.id]);
      }
      const spaceId = changes.spaceId ?? (fresh ? "" : config.spaceId);
      const sensorId = changes.sensorId ?? (fresh ? "" : config.sensorId);
      if (spaceId || sensorId || channels.ZT || channels.ZCO2) {
        const sensor = sensors.find(s => s.part.id === sensorId);
        if (!sensor?.spaceId || sensor.spaceId !== spaceId || !spaces.has(sensor.spaceId)) refuse("invalid_value", "Confirm a linked room sensor in a served space for zone inputs.");
        if (channels.ZT && !sensor.measuresTemperature) refuse("invalid_value", "The room sensor must declare zone_temperature for ZT.");
        if (channels.ZCO2 && !sensor.measuresCO2) refuse("invalid_value", "The room sensor must declare zone_co2 for ZCO2.");
        for (const ref of [sensor.part.id, sensor.part.typeId, sensor.linkId, sensor.spaceId, ...zones.map(z => z.id)]) reader.get(ref);
      }
      const network = changes.network ?? (fresh ? "" : config.network);
      if (bacnet && !network) refuse("invalid_value", "Enter the network name for this BACnet device.");
      const changed = fresh || fanProof !== (config.fanProof ?? "unassigned") || exhaustId !== (config.exhaustId ?? "") || network !== config.network || spaceId !== config.spaceId || sensorId !== config.sensorId
        || deviceId !== existing?.deviceId || RTU_POINTS.some(p => config.channels[p.tag] !== channels[p.tag])
        || Object.entries(changes.bacnet?.instances ?? {}).some(([tag, n]) => existing?.instances[tag] !== n);
      const working = draftElements(model.elements);
      const next: ControlsRecord = {
        ...(prior ?? { version: 0, authoredRev: {}, partition: unit.part.partition }),
        designRevision: (config?.designRevision ?? 0) + Number(changed),
        ...(bacnet ? { bacnet } : {}),
        kind, id: key, template: "rtu-v1", fanProof, exhaustId, equipmentId, controllerId, sensorId, spaceId, network, channels,
      };
      if (fresh && !bacnet) delete next.bacnet;
      putControls(working, next);
      return finish(reader, working, [key], [], () => [], {
        summary: ["Updated rooftop control assignments for " + (unit.part.mark || equipmentId) + "."],
      });
    });
  },
};
