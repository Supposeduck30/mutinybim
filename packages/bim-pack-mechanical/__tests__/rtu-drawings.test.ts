// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { diagramItemsOf, executeCommand, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { planRtuDrawings, reviewRtu, sequenceProgramOf } from "../src";
import { RTU_GRAPHS } from "../src/automation/drawings";

const initial = createShowcaseDemoModel("rtu-drawings");

function notes(model: ModelState, page: number) {
  const view = model.elements["view-ba" + page];
  if (view?.kind !== "view") throw new Error("Missing native controls view");
  return diagramItemsOf(model.elements, view, "imperial").flatMap(item =>
    item.note?.paragraphs.flatMap(p => p.runs.map(r => r.text)) ?? []);
}

it("limits drawing dependencies to the connected air networks", () => {
  const duct = initial.elements["ra-loft-s1"];
  const grille = initial.elements["rg-3"];
  if (duct?.kind !== "run_segment" || grille?.kind !== "part") throw Error("Missing return network");
  for (const graph of RTU_GRAPHS) {
    const { reads } = graph.build(initial.elements, { roots: ["rtu-1"] }, { units: "imperial" });
    expect(reads).toEqual(expect.arrayContaining([duct.id, duct.systemId, grille.id, grille.typeId, "sd-1"]));
    expect(reads).not.toContain("dhw-main-s5");
  }
});

it("shows wired terminals on the control flow sheet while BACnet addressing is open", () => {
  const current = initial.elements["bas:rtu-1"];
  if (!current) throw Error("Missing controls record");
  const legacy = { ...current, bacnet: undefined };
  const model = { ...initial, elements: { ...initial.elements, [current.id]: legacy } };
  const r = reviewRtu(model.elements, "rtu-1");
  if (!r) throw Error("Missing RTU-1");
  expect(r.bacnet.deviceId).toBeNull();
  expect(notes(model, 101)).toEqual(expect.arrayContaining(r.points.map(point => point.channel)));
  expect(notes(model, 104)).toContain("OPEN");
});

it("prints complete native controls sheets within the drawing area", () => {
  const review = reviewRtu(initial.elements, "rtu-1")!;
  for (const n of [101,102,103,104]) {
    expect(sheetProof(initial, "sheet-ba" + n).findings).toEqual([]);
    expect(notes(initial,n).join(" ")).not.toMatch(/undefined|NaN|…/);
  }
  // A second unit, with electric heat and hot gas reheat, prints from the same steps.
  for (const n of [202,203]) expect(sheetProof(initial, "sheet-ba" + n).findings).toEqual([]);
  const flow = notes(initial,101);
  expect(flow).toEqual(expect.arrayContaining(["FAN DP SWITCH", "EF-CMD", "EF-STS", "RELIEF-CFM", "EA-CFM", "OA-CFM"]));
  const sequence = notes(initial,102).join(" ");
  const program = sequenceProgramOf(initial.elements, "rtu-1")!;
  expect(program.steps.length).toBeGreaterThan(9);
  for (const { step } of program.steps) expect(sequence).toContain(step.title.toUpperCase());
  expect(notes(initial,103)).toEqual(expect.arrayContaining(program.alarms.map(a => a.tag)));
  expect(notes(initial,104)).toEqual(expect.arrayContaining(review.bacnet.points.map(p => p.tag)));
  expect(program.tests.every(t => t.status === "pending")).toBe(true);
});

it("redraws proof symbols, terminals and cross-references from the current elements", () => {
  const changed = executeCommand(initial, {
    type: "mechanical.configure_rtu", equipmentId: "rtu-1", controllerId: "ddc-1",
    changes: { fanProof: "airflow-switch", channels: { "SF-STS":"BI21" }, bacnet: { instances: { "SF-STS": 142 } } },
  });
  if (!changed.ok) throw new Error(changed.error.message);
  const flow = notes(changed.model,101);
  expect(flow).not.toContain("FAN DP SWITCH");
  expect(flow.filter(t => t === "AIRFLOW SWITCH")).toHaveLength(2);
  expect(flow).toContain("BI21");
  expect(notes(changed.model,104)).toEqual(expect.arrayContaining(["BI21","142"]));
  expect(notes(initial,101)).toContain("FAN DP SWITCH");
  const sheet = initial.elements["sheet-ba104"];
  if (sheet?.kind !== "sheet") throw new Error("Missing sheet");
  const renumbered = { ...initial, elements: { ...initial.elements, [sheet.id]: { ...sheet, number: "BA-410" } } };
  expect(notes(renumbered,101)).toContain("BA-410");
  expect(notes(renumbered,101).join(" ")).not.toContain("BA-104");
  expect(planRtuDrawings(renumbered.elements,"rtu-1")).toHaveProperty("refused");
});

it("requires a physical proof method, independent exhaust and a single authority", () => {
  const cmd = { type: "mechanical.configure_rtu" as const, equipmentId: "rtu-1", controllerId: "ddc-1" };
  expect(executeCommand(initial, { ...cmd, changes: { exhaustId: "zts-1" } }).ok).toBe(false);
  expect(executeCommand(initial, { ...cmd, changes: { channels: { "SF-STS":"BI16" } } }).ok).toBe(false);
  const current = initial.elements["bas:rtu-1"]!;
  const legacy = { ...current, fanProof: undefined, exhaustId: undefined };
  const elements = { ...initial.elements, [current.id]: legacy };
  const r = reviewRtu(elements,"rtu-1",{request:true,feedback:"on",delayElapsed:true})!;
  expect(r.proof).toBe("inconclusive");
  expect(r.issues.join(" ")).toMatch(/independent supply fan proof/);
  expect(r.bacnet.points.filter(p => p.access !== "Read only").map(p => p.tag)).toEqual(["OCC"]);
  expect(r.bacnet.points.find(p => p.tag === "SF-STS")?.mapped).toBe(false);
});
