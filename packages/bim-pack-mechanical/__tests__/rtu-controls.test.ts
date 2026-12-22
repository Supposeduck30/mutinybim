// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { builtinFormTemplate, evaluateFormSchedule, executeCommand, planCommit, type ModelState } from "@permitzip/bim-kernel";
import { hvacSystemSchematicGraph } from "../src/diagrams/hvac-system-schematic";
import { reviewRtu, type RtuChanges } from "../src";
import { RTU_READ, RTU_SIMULATION } from "../src/automation/review";

const model = createShowcaseDemoModel("automation-qa");
function configure(changes: RtuChanges, state = model) {
  return executeCommand(state, { type: "mechanical.configure_rtu", equipmentId: "rtu-1", controllerId: "ddc-1", changes });
}
function form(state: ModelState, kind: string) {
  return evaluateFormSchedule(state, { kind, elementId: "rtu-1", template: builtinFormTemplate(kind) });
}
function diagram(state: ModelState, showControls = true) {
  return hvacSystemSchematicGraph(state.elements, { systemScope: "rtu-1", showControls })
    .roots.flatMap(n => n.lines.map(l => l.text)).join(" ");
}

it("requires complete inputs on direct pack reads before diagnosing missing equipment and connections", () => {
  const unit = { equipmentId: "rtu-1" };
  const test = { ...unit, scenarioId: "fan-failure" };
  const slices = { holdsAll: (kind: string) => kind !== "service_link" };
  const commandsOnly = { holdsAll: (kind: string) => kind !== "run_segment" };
  expect(RTU_READ.run(model, unit)).toHaveProperty("refused");
  expect(RTU_READ.run(model, unit, slices)).toMatchObject({ refused: expect.stringMatching(/service_link.*reads.kinds/) });
  expect(RTU_SIMULATION.run(model, test, slices)).toHaveProperty("refused");
  expect(RTU_READ.run(model, unit, commandsOnly)).toMatchObject({ refused: expect.stringContaining("run_segment") });
  expect(RTU_SIMULATION.run(model, test, commandsOnly)).toHaveProperty("steps");
  expect(RTU_READ.run(model, unit, { holdsAll: () => true })).toMatchObject({ equipmentId: unit.equipmentId, issues: [] });
});

it("tracks commissioned air paths without invalidating a balance for an unrelated route edit", () => {
  const review = reviewRtu(model.elements, "rtu-1");
  if (!review || review.version === null) throw Error("Missing RTU-1 controls");
  const duct = model.elements["ra-loft-s1"];
  const pipe = model.elements["dhw-main-s5"];
  const grille = model.elements["rg-3"];
  if (duct?.kind !== "run_segment" || duct.size.shape !== "rect" || pipe?.kind !== "run_segment" || grille?.kind !== "part") {
    throw Error("Missing Showcase networks");
  }
  const command = {
    type: "mechanical.record_rtu_test", equipmentId: "rtu-1", testId: "balance", result: "pass",
    witness: "Example technician", date: "2026-12-18", observation: "Test fixture air balance.",
    expectedVersion: review.version, expectedBasis: review.basis,
  } as const;
  const saved = executeCommand(model, command);
  if (!saved.ok) throw Error(saved.error.message);
  for (const id of [duct.id, duct.systemId, grille.id, grille.typeId]) expect(saved.readSet[id]).toBe(model.elements[id]?.version);
  expect(saved.readSet[pipe.id]).toBeUndefined();
  const status = (elements: ModelState["elements"]) =>
    reviewRtu(elements, "rtu-1")?.commissioning.find(t => t.id === "balance")?.status;
  const resized = { ...duct, size: { ...duct.size, width: duct.size.width + 25 }, version: duct.version + 1 };
  const revised = { ...saved.model.elements, [duct.id]: resized };
  expect(reviewRtu(revised, "rtu-1")?.airflow.returnCfm).toBe(review.airflow.returnCfm);
  expect(status(revised)).toBe("retest");
  expect(status({ ...saved.model.elements, [grille.id]: { ...grille, version: grille.version + 1 } })).toBe("retest");
  expect(status({ ...saved.model.elements, [pipe.id]: { ...pipe, version: pipe.version + 1 } })).toBe("pass");
  expect(executeCommand({ ...model, elements: { ...model.elements, [duct.id]: resized } }, command).ok).toBe(false);
});

it("keeps a persistent point ID through I/O reassignment on both drawings, schedule and CSV", () => {
  const before = reviewRtu(model.elements, "rtu-1")!;
  expect(before.points.filter(p => p.mapped)).toHaveLength(6);
  expect(before.issues).toEqual([]);
  const open = configure({ channels: { ZCO2: "" } });
  if (!open.ok) throw Error(open.error.message);
  expect(reviewRtu(open.model.elements, "rtu-1")!.issues).toContain("ZCO2 is unassigned.");
  expect(diagram(open.model)).toContain("ZCO2 OPEN");
  expect(diagram(model, false)).not.toContain("ZCO2");
  expect(form(open.model, "mechanical.rtu_points").grid.rows[4]).toContain("OPEN");
  const result = configure({ channels: { ZCO2: "AI3" } }, open.model);
  if (!result.ok) throw Error(result.error.message);
  const after = reviewRtu(result.model.elements, "rtu-1")!;
  expect(after.points.map(p => p.id)).toEqual(before.points.map(p => p.id));
  expect(after.airflow).toEqual(before.airflow);
  expect(after.csv.split("\r\n").find(line => line.includes("rtu-1/ZCO2"))).toContain('"AI3","zts-1","104 DESIGN STUDIO","ppm"');
  expect(after.issues).toEqual([]);
  expect(diagram(result.model)).toContain("ZCO2 AI3");
  expect(form(result.model, "mechanical.rtu_points").grid.rows[4]).toContain("AI3");
  expect(form(open.model, "mechanical.rtu_points").grid.rows[4]).toContain("OPEN");
});

it("traces only ducted returns and invalidates field evidence on a grille rebalance", () => {
  const before = reviewRtu(model.elements, "rtu-1")!;
  expect(before.airflow.returnCfm).toBe(1700);
  const changed = executeCommand(model, { type: "set_parameters", scope: "instance", id: "rg-3", values: { airflow: 360 } });
  if (!changed.ok) throw new Error(changed.error.message);
  const after = reviewRtu(changed.model.elements, "rtu-1")!;
  expect(after.airflow.returnCfm).toBe(1690);
  expect(after.basis).not.toEqual(before.basis);
  const missing = { ...model.elements };
  delete missing["ra-loft-s1"];
  const broken = reviewRtu(missing, "rtu-1")!;
  expect(broken.airflow.returnCfm).toBeNull();
  expect(broken.airflow.connectedCfm).toBe(2000);
});

it("matches the seven scheduled room flows using connected outlets only", () => {
  const rows = form(model, "mechanical.rtu_spaces").grid.rows;
  expect(rows).toHaveLength(7);
  expect(rows.filter(r => r.includes("Assumed by area")).map(r => r[2])).toEqual([]);
  expect(rows.filter(r => r.includes("Connected outlets")).map(r => r[2])).toEqual(["120 CFM", "340 CFM", "640 CFM", "120 CFM", "260 CFM", "100 CFM", "420 CFM"]);
  expect(reviewRtu(model.elements, "rtu-1")!.airflow).toMatchObject({ connectedCfm: 2000, ratedCfm: 2000, outdoorCfm: 400, differenceCfm: 0, assumed: [] });
});

it("prevents invalid channel types, duplicate inputs and a sensor assigned outside its room", () => {
  expect(configure({ channels: { ZCO2: "AI2" } }).ok).toBe(false);
  expect(configure({ channels: { ZCO2: "AO2" } }).ok).toBe(false);
  expect(configure({ channels: { "SF-STS": "BI0" } }).ok).toBe(false);
  expect(configure({ spaceId: "sp-103" }).ok).toBe(false);
  expect(configure({ sensorId: "sd-1" }).ok).toBe(false);
});

it("requires the room sensor to declare the measurement and the controller to remain connected", () => {
  const sensor = model.elements["zts-1"];
  if (sensor?.kind !== "part") throw Error("Missing sensor");
  const type = model.elements[sensor.typeId];
  if (type?.kind !== "part_type") throw Error("Missing sensor type");
  const temperatureOnly = { ...type, definition: { ...type.definition,
    sections: type.definition.sections?.map(s => ({ ...s, params: { zone_temperature: true } })) } };
  expect(configure({ channels: { ZCO2: "AI3" } }, { ...model, elements: { ...model.elements, [type.id]: temperatureOnly } }).ok).toBe(false);
  const elements = { ...model.elements };
  delete elements["bas-02-unit"];
  expect(reviewRtu(elements, "rtu-1")!.points.some(p => p.mapped)).toBe(false);
  expect(configure({ network: "B" }, { ...model, elements }).ok).toBe(false);
});

it("invalidates proof if feedback is unassigned, including on the printed functional test", () => {
  const result = configure({ channels: { "SF-STS": "" }, network: '=TEST("1")' });
  if (!result.ok) throw Error(result.error.message);
  const after = reviewRtu(result.model.elements, "rtu-1", { request: true, feedback: "on", delayElapsed: true })!;
  expect(after.proof).toBe("inconclusive");
  expect(after.csv).toContain("'=TEST(");
  const results = (m: ModelState) => form(m, "mechanical.rtu_proof").grid.rows.map(r => r[4]);
  expect(results(model)).toEqual(["PENDING", "PASS", "MISMATCH", "INCONCLUSIVE", "PASS", "MISMATCH"]);
  expect(results(result.model)).toEqual(Array(6).fill("INCONCLUSIVE"));
});

it("refuses a stale draft when an assignment record has since been created", () => {
  const result = executeCommand(model, {
    type: "mechanical.configure_rtu", equipmentId: "rtu-1", controllerId: "ddc-1",
    expectedVersion: null, changes: { channels: { SAT: "AI9" } },
  });
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/changed while/) } });
});

it("keeps BACnet instances independent of I/O and checks reserved, unknown and duplicate assignments", () => {
  const r = reviewRtu(model.elements, "rtu-1")!;
  const tags = r.bacnet.points.map(p => p.tag);
  expect(r.bacnet.deviceId).toBe(1001);
  expect(tags).toHaveLength(29);
  expect(tags).toEqual(expect.arrayContaining(["ZRH", "DH-CMD"]));
  expect(tags).not.toContain("WHL-CMD");
  const sensorType = model.elements["showcase:room-sensor@1"];
  if (sensorType?.kind !== "part_type") throw new Error("Missing sensor type");
  const stripped = { ...sensorType, definition: { ...sensorType.definition, sections: sensorType.definition.sections?.map(s => ({
    ...s, params: { ...s.params, zone_humidity: false },
  })) } };
  const noRh = reviewRtu({ ...model.elements, [sensorType.id]: stripped }, "rtu-1")!;
  expect(noRh.bacnet.points.filter(p => !p.mapped).map(p => p.tag)).toEqual(["ZRH", "DH-CMD"]);
  expect(r.bacnet.points.every(p => p.mapped)).toBe(true);
  expect(new Set(r.operation.trends.map(t => t.tag))).toEqual(new Set(tags));
  for (const alarm of r.operation.alarms) expect(tags).toContain(alarm.tag);
  for (const instances of [{ ZCO2: 2 }, { UNKNOWN: 1 }, { ZCO2: 4194303 }, { SAT: -1 }, { OAT: 0.5 }]) {
    expect(configure({ bacnet: { instances } }).ok).toBe(false);
  }
  expect(configure({ bacnet: { deviceId: 4194303 } }).ok).toBe(false);
  expect(configure({ channels: { ZT: "AI11" } }).ok).toBe(false);
  const mapped = configure({ bacnet: { deviceId: 0, instances: { ZCO2: 4194302, OAT: 0 } } });
  if (!mapped.ok) throw Error(mapped.error.message);
  const next = reviewRtu(mapped.model.elements, "rtu-1")!;
  expect(next.bacnet.points.find(p => p.tag === "ZCO2")).toMatchObject({ instance: 4194302, channel: "AI3" });
  expect(next.bacnet.csv).toContain('"analog-input","4194302","Present_Value"');
  expect(form(mapped.model, "mechanical.rtu_bacnet").grid.rows[4]).toContain("4194302");
  expect(form(mapped.model, "mechanical.rtu_bacnet").notes.join(" ")).not.toContain("BA-103");
  expect(form(model, "mechanical.rtu_alarms").grid.rows).toHaveLength(r.operation.alarms.length);
  expect(form(model, "mechanical.rtu_sequence").grid.rows).toHaveLength(r.operation.sequence.length);
});

it("separates the offline run from field evidence, retains failed observations and invalidates changed designs", () => {
  const initial = reviewRtu(model.elements, "rtu-1")!;
  expect(initial.operation.tests.every(t => t.passed)).toBe(true);
  expect(initial.commissioning.every(t => t.status === "pending")).toBe(true);
  expect(initial.commissioning).toHaveLength(54);
  expect(initial.commissioning.find(c => c.id === "point-ZCO2")?.expected).toContain("Verify calibration");
  expect(initial.commissioningCsv).not.toContain("undefined");
  expect(initial.commissioning.filter(t => t.category === "Point check").map(t => t.id))
    .toEqual(initial.bacnet.points.map(p => "point-" + p.tag));
  const command = {
    type: "mechanical.record_rtu_test", equipmentId: "rtu-1", testId: "occupied", result: "fail",
    witness: "Example technician", date: "2026-12-18", observation: "Test fixture, missing proof at start.",
    expectedVersion: initial.version!, expectedBasis: initial.basis,
  } as const;
  for (const bad of [{ date: "2026-02-30" }, { witness: "  " }, { observation: "" }, { testId: "other" }, { expectedBasis: "stale" }]) {
    expect(executeCommand(model, { ...command, ...bad }).ok).toBe(false);
  }
  const failed = planCommit(model, [], {
    baseRevision: model.revision, actor: { id: "operator", name: "Operator", kind: "human" },
    idempotencyKey: "field-observation-1", command,
  });
  if (!failed.ok) throw Error(failed.error.message);
  expect(executeCommand(failed.model, command).ok).toBe(false);
  const prior = reviewRtu(failed.model.elements, "rtu-1")!;
  expect(prior.commissioning.find(t => t.id === "occupied")?.status).toBe("fail");
  const retest = executeCommand(failed.model, { ...command, expectedVersion: prior.version!, result: "pass", observation: "Fixture restored proof." });
  if (!retest.ok) throw Error(retest.error.message);
  const entry = (m: ModelState) => reviewRtu(m.elements, "rtu-1")!.commissioning.find(t => t.id === "occupied");
  expect(entry(retest.model)).toMatchObject({ status: "pass", history: [{ result: "fail", current: true }, { result: "pass", current: true }] });
  const stable = configure({ channels: { SAT: "AI1" } }, retest.model);
  if (!stable.ok) throw Error(stable.error.message);
  expect(entry(stable.model)?.status).toBe("pass");
  const remap = configure({ bacnet: { instances: { OAT: 77 } } }, retest.model);
  if (!remap.ok) throw Error(remap.error.message);
  expect(entry(remap.model)).toMatchObject({ status: "retest", history: [{ current: false }, { current: false }] });
  const log = reviewRtu(remap.model.elements, "rtu-1")!.commissioningCsv;
  expect(log).toContain('"retest","1","2026-12-18","Example technician","fail"');
  expect(log).toContain('"pass","Fixture restored proof.","Previous"');
  expect(form(remap.model, "mechanical.rtu_commissioning").grid.rows.flat()).toContain("RETEST");
});

it("opens legacy terminations without inventing a device and reserves each device across network labels", () => {
  const current = model.elements["bas:rtu-1"]!;
  const legacy = { ...current, bacnet: undefined, history: undefined, designRevision: undefined };
  const state = { ...model, elements: { ...model.elements, [current.id]: legacy } };
  const r = reviewRtu(state.elements, "rtu-1")!;
  expect(r.points.every(p => p.mapped)).toBe(true);
  expect(r.bacnet.deviceId).toBeNull();
  expect(r.bacnet.points.some(p => p.mapped)).toBe(false);
  expect(configure({ bacnet: { instances: { SAT: 40 } } }, state).ok).toBe(false);
  expect(configure({ bacnet: { deviceId: 0 } }, state).ok).toBe(true);

  const other = { ...current, id: "bas:other", equipmentId: "other", controllerId: "other-ddc", network: "BAS-02" } as unknown as typeof current;
  const shared = { ...model, elements: { ...model.elements, [other.id]: other } };
  expect(configure({ bacnet: { deviceId: 1001 } }, shared)).toMatchObject({
    ok: false, error: { message: expect.stringContaining("BACnet device ID") },
  });
  expect(configure({ bacnet: { deviceId: 1002 } }, shared)).toMatchObject({
    ok: false, error: { message: expect.stringContaining("control owner") },
  });
  expect(configure({ bacnet: { deviceId: 1002 }, exhaustId: "" }, shared).ok).toBe(true);
});
