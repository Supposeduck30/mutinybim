// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { asElementId, draftElements, finish, guard, paramValue, refuse, TrackedReader, type ModelState, type PackCommandDef } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { controlPoints, controlContext, controlsVersion, missingRtuReads, observation, putControls, recordId } from "./controls";
import { csvRows, rtuMap } from "./bacnet";
import { rtuOperation, simulateRtu } from "./sequence";
import { commissioningPlan } from "./commissioning";
import { supportsRtuDrawings } from "./drawing-set";
import { limits } from "./policies";
import { supplyReview, traceAirflow } from "./airflow";

const proofSchema = z.object({
  request: z.boolean(), feedback: z.enum(["on", "off", "unknown"]), delayElapsed: z.boolean(),
}).strict();
export type FanProofInput = z.input<typeof proofSchema>;

export function fanProof(mapped: boolean, test?: FanProofInput) {
  if (!mapped || !test || test.feedback === "unknown") return "inconclusive";
  if (test.request === (test.feedback === "on")) return "pass";
  return test.delayElapsed ? "mismatch" : "pending";
}

/** Change this edition when the sequence, point definitions or acceptance criteria change. */
const edition = "rtu-2026.3";

export function reviewRtu(elements: ModelState["elements"], equipmentId: string, proof?: FanProofInput) {
  const context = controlContext(elements, equipmentId);
  return context ? reviewContext(elements, context, proof) : null;
}

function reviewContext(elements: ModelState["elements"], context: NonNullable<ReturnType<typeof controlContext>>,
  proof?: FanProofInput, reader?: TrackedReader) {
  const { unit, controller, sensors, config, spaces, confirmed } = context;
  const equipmentId = unit.part.id;
  const active = controller && config?.controllerId === controller.part.id ? config : null;
  const spaceName = (id: string) => {
    const s = elements[id];
    return s?.kind === "space" ? [s.number, s.name].filter(Boolean).join(" ") : id;
  };
  const networkTrace = traceAirflow(elements, unit.part, unit.def);
  const airflow = supplyReview(elements, unit.part, unit.def, networkTrace);
  const issues: string[] = [];
  if (!supportsRtuDrawings(unit.def)) issues.push("This sequence requires a gas heating section and DX cooling coil.");
  if (!controller) issues.push("Connect exactly one DDC to the unit controls port.");
  else if (!active) issues.push("Configure this controller.");
  if (!confirmed || !active) issues.push("Confirm a linked sensor in a served space.");
  const integration = {
    fanProof: active?.fanProof ?? "unassigned" as const,
    exhaustId: active?.exhaustId ?? "",
    exhaustMark: context.exhaust?.part.mark || context.exhaust?.part.id || "UNASSIGNED",
    exhaustCfm: context.exhaust?.cfm ?? null,
    authority: "DDC requests / OEM outputs" as const,
  };
  if (!context.exhaust) issues.push("Assign an exhaust fan with design airflow and independent proof.");
  else if (integration.exhaustCfm !== limits.exhaust || airflow.returnCfm == null || airflow.connectedCfm == null ||
      Math.abs(airflow.connectedCfm - airflow.returnCfm - context.exhaust.cfm) > 0.01) {
    issues.push("Reconcile supply, return and exhaust with the " + limits.exhaust + " CFM exhaust sequence.");
  }
  const points = controlPoints(context);
  for (const p of points) {
    if (p.tag === "SF-STS" && integration.fanProof === "unassigned") issues.push("Select independent supply fan proof. A command or output echo cannot prove airflow.");
    else if (!p.mapped) issues.push(p.tag + (p.channel ? " needs a valid sensor." : " is unassigned."));
  }
  const label = unit.part.mark || equipmentId;
  const controllerMark = controller?.part.mark || controller?.part.id || "";
  const network = active?.network || "";
  const csv = csvRows([
    ["Point ID", "Equipment", "Controller", "Network", "Tag", "Function", "I/O", "Channel", "Source ID", "Space", "Unit", "Trend", "Check", "Status"],
    ...points.map(p => [p.id, label, controllerMark, network, p.tag, p.name, p.io, p.channel, p.sourceId || "",
      p.sourceId && p.sourceId === active?.sensorId ? spaceName(active.spaceId) : "", p.unit, p.trend, p.check, p.mapped ? "Assigned" : "Review"]),
  ]);
  const operation = rtuOperation();
  const humidity = !!active && confirmed && !!context.sensor?.def.sections?.some(s => s.role === "sensor" && s.params?.zone_humidity === true);
  if (!humidity) issues.push("Confirm a zone humidity sensor for ZRH before enabling dehumidification.");
  const bacnet = rtuMap(label, controllerMark, network, active?.bacnet, points, operation.trends, humidity, !!context.exhaust);
  if (active && bacnet.deviceId === null) issues.push("Assign a BACnet device ID and verify the proposed object list.");
  if (airflow.ratedCfm !== 2000 || airflow.outdoorCfm !== 400) issues.push("This example sequence assumes 2,000 CFM supply and 400 CFM outdoor air. Verify suitability.");
  if (airflow.differenceCfm == null || Math.abs(airflow.differenceCfm) > 0.01) issues.push("Reconcile connected supply airflow with the unit rating.");
  if (unit.def.connectors.some(c => c.systemKind === "return_air" && c.flowDirection === "in")) {
    if (airflow.returnCfm == null) issues.push("Trace the return grilles and verify their design airflow.");
    else if (airflow.connectedCfm !== null && airflow.returnCfm > airflow.connectedCfm + 0.01) issues.push("Return airflow exceeds connected supply. Verify transfer air.");
  }
  const supplied = new Set(airflow.outlets.filter(o => o.cfm != null && o.cfm > 0).map(o => o.spaceId));
  if (!spaces.size || [...spaces].some(id => !supplied.has(id)) || [...supplied].some(id => !id || !spaces.has(id))) {
    issues.push("Confirm connected supply outlets for each served space.");
  }
  // The controls record version also changes on each observation. Compare the
  // design revision and its actual dependencies so recording one test keeps the others current.
  const sources = [unit, controller, context.sensor, context.exhaust].map(d => d ? [d.part.id, d.part.version, d.part.typeId, elements[d.part.typeId]?.version] : null);
  // A changed route can invalidate a witnessed balance even if all the design CFM stayed the same.
  const routes = [...networkTrace.reads].sort().map(id => {
    const el = reader ? reader.find(id) : elements[id];
    return [id, el?.version];
  });
  const basis = JSON.stringify([edition, config?.designRevision, integration, sources, confirmed, [...spaces].sort(), routes,
    airflow.ratedCfm, airflow.outdoorCfm, airflow.connectedCfm, airflow.outlets.map(o => [o.id, o.spaceId, o.cfm]),
    airflow.returnCfm, airflow.grilles.map(o => [o.id, o.levelId, o.spaceId, o.cfm])]);
  const field = commissioningPlan(label, basis, config?.history ?? [], bacnet, operation);
  const sequence = String(paramValue(unit.def, unit.part.values, "sequence_of_operation") ?? "");
  return {
    version: controlsVersion(elements, equipmentId), basis, bacnet, operation, integration, ...field,
    equipmentId: unit.part.id, mark: label, controllerId: controller?.part.id ?? null, controllerMark, network,
    sensorId: active?.sensorId || null, spaceId: active?.spaceId || null, confirmed: !!active && confirmed,
    sensors: sensors.map(s => ({ id: s.part.id, mark: s.part.mark || s.part.id, spaceId: s.spaceId ?? null,
      space: s.spaceId ? spaceName(s.spaceId) : "", eligible: !!s.spaceId && spaces.has(s.spaceId) })),
    spaces: [...spaces].map(id => ({ id, name: spaceName(id) })),
    schedule: unit.def.scheduleKey || "", sequence, points, airflow, issues, csv,
    proof: fanProof(points.filter(p => p.tag === "SF-CMD" || p.tag === "SF-STS").every(p => p.mapped), proof),
  };
}

const query = z.object({ equipmentId: z.string().min(1), proof: proofSchema.optional() }).strict();
export const RTU_READ: PackReadDef = {
  id: "mechanical.rtu_controls", label: "Rooftop unit controls, points, airflow and fan proof",
  run(model, input, scope) {
    const args = query.safeParse(input);
    if (!args.success) return { refused: "Choose a rooftop unit ID and valid fan feedback." };
    const missing = missingRtuReads(scope, "review");
    if (missing.length) return { refused: "Add " + missing.join(", ") + " to reads.kinds before reviewing the controls." };
    return reviewRtu(model.elements, asElementId(args.data.equipmentId), args.data.proof)
      ?? { refused: "Select a live unit with a supply outlet." };
  },
};

const testEdit = observation.extend({
  type: z.literal("mechanical.record_rtu_test"), equipmentId: z.string().min(1),
  expectedVersion: z.number().int().nonnegative(), expectedBasis: z.string().min(1),
}).strict();
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes {
    "mechanical.record_rtu_test": z.output<typeof testEdit>;
  }
}

/** Append field observations. A simulated result can never populate this history. */
export const RECORD_RTU_TEST: PackCommandDef = {
  type: testEdit.shape.type.value, schema: testEdit,
  execute(model, input) {
    return guard(() => {
      const parsed = testEdit.safeParse(input);
      if (!parsed.success) refuse("invalid_value", "Enter the test, witness, date, observation and field result.");
      const { equipmentId, expectedVersion, expectedBasis, type: _type, ...entry } = parsed.data;
      const key = recordId(equipmentId);
      const reader = new TrackedReader(model);
      const stored = reader.find(key);
      const context = controlContext(model.elements, equipmentId);
      const review = context && reviewContext(model.elements, context, undefined, reader);
      if (!stored || !review || !context?.config || !review.controllerId || review.controllerId !== context.config.controllerId) {
        refuse("invalid_value", "Connect and configure the controller before recording a test.");
      }
      if (review.basis !== expectedBasis || stored.version !== expectedVersion) {
        refuse("invalid_value", "The design or test record changed. Reopen the latest test before saving.");
      }
      const test = review.commissioning.find(t => t.id === entry.testId);
      if (!test) refuse("invalid_value", "Choose a test from this unit's commissioning checklist.");
      if (entry.result === "pass" && (review.issues.length || review.operation.tests.some(t => t.id === entry.testId && !t.passed))) {
        refuse("invalid_value", "Resolve the design and test issues before recording a pass.");
      }
      for (const source of [context.unit, context.controller, context.sensor, context.exhaust]) {
        if (!source) continue;
        reader.get(source.part.id);
        reader.get(source.part.typeId);
      }
      if (context.controller) reader.get(context.controller.linkId);
      if (context.sensor) reader.get(context.sensor.linkId);
      for (const el of context.zones) reader.get(el.id);
      const history = [...(context.config.history ?? []), { ...entry, basis: review.basis }];
      const working = draftElements(model.elements);
      putControls(working, { ...stored, ...context.config, id: key, history });
      return finish(reader, working, [key], [], () => [], {
        summary: ["Recorded " + entry.result + " for " + review.mark + " / " + test.title + "."],
      });
    });
  },
};

const scenario = z.object({ equipmentId: z.string().min(1), scenarioId: z.string().min(1) }).strict();
export const RTU_SIMULATION: PackReadDef = {
  id: "mechanical.rtu_simulation", label: "Offline rooftop sequence, alarm events and trend samples",
  run(model, input, scope) {
    const args = scenario.safeParse(input);
    const missing = missingRtuReads(scope, "simulation");
    if (missing.length) return { refused: "Add " + missing.join(", ") + " to reads.kinds before simulating the controls." };
    if (!args.success || !controlContext(model.elements, args.data.equipmentId)) return { refused: "Choose a live supply unit and a test scenario." };
    if (!rtuOperation().tests.some(t => t.id === args.data.scenarioId)) return { refused: "Select a scenario from the sequence test list." };
    return simulateRtu(args.data.scenarioId);
  },
};
