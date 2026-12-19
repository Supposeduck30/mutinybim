/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase S-506: S-501's double tee ends tied to their ledges as structural
 * connections. The same records reach the live schedule (one row per joint,
 * demand against the joint's capacity, the detail's number and sheet), the
 * plan's callout to the detail on S-504, the struct.connection lint rule and
 * the kernel's delete policy.
 */
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import { buildSheetSceneFor, evaluateScheduleV2, executeCommand, fieldProviderRegistry, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { CONNECTION_SCHEDULE, connectionIssues, connectionSchedule } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed";
import { CONNECTION_IDS, CONNECTION_SCHEDULE_VIEW, CONNECTION_SHEET } from "../src/seed/showcase-precast-connections";

const model: ModelState = createShowcaseDemoModel("showcase-precast-connections");

it("records UT-1 at each of the six tee ends, two pieces each, and links its detail on S-504", () => {
  const s = connectionSchedule(model);
  expect(s.rows.map((r) => r.id).sort()).toEqual([...CONNECTION_IDS].sort());
  expect(s.types).toEqual([expect.objectContaining({ mark: "UT-1", joints: 6, pieces: 12, detailView: "DT STEM TO IT LEDGE BEARING", detailReference: "1/S-504" })]);
  expect(s.levels).toEqual([expect.objectContaining({ level: "Level 2", joints: 6, pieces: { "UT-1": 12 } })]);
  expect(connectionIssues(model.elements, "imperial")).toEqual([]);
});

it("schedules the joints live on S-506 and prints the callout and the detail reference", () => {
  const ctx = { viewId: CONNECTION_SCHEDULE_VIEW, revision: model.revision, registry: fieldProviderRegistry() };
  expect(validateScheduleDefinition(model, CONNECTION_SCHEDULE, ctx)).toEqual([]);
  const result = evaluateScheduleV2(buildRowSet(model, CONNECTION_SCHEDULE, ctx), CONNECTION_SCHEDULE);
  expect(result.elementIds.flat().sort()).toEqual([...CONNECTION_IDS].sort());
  const page = sceneToSvg(buildSheetSceneFor(model, CONNECTION_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  for (const text of ["STRUCTURAL CONNECTION SCHEDULE", "UT-1", "DT-2", "IT-1", "7.20 kip", "12.00 kip", "1/S-504", "S-504", "DT STEM TO IT LEDGE BEARING"]) expect(page).toContain(text);
  expect(sheetProof(model, CONNECTION_SHEET).findings).toEqual([]);
});

it("flags a raised uplift with the lint rule, and follows a deleted tee through the delete policy", () => {
  const engine = new LintEngine(activeLintRules().filter((rule) => rule.id === "struct.connection"));
  engine.build(model);
  expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
  const raised = executeCommand(model, { type: "struct.update_connection", id: "s501-dt2-ut-e", demand: { tensionN: 60_000 } } as never);
  if (!raised.ok) throw new Error(raised.error.message);
  engine.build(raised.model);
  expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([
    expect.objectContaining({ rule: "struct.connection", severity: "error", message: expect.stringContaining("UT-1 at the end of DT-2: tension 13.49 kip is over its capacity of 12 kip") }),
  ]);
  const refused = executeCommand(model, { type: "delete_elements", ids: ["s501-dt2"], policy: "refuse" });
  expect(refused.ok).toBe(false);
  const cascaded = executeCommand(model, { type: "delete_elements", ids: ["s501-dt2"], policy: "cascade" });
  if (!cascaded.ok) throw new Error(cascaded.error.message);
  expect(connectionSchedule(cascaded.model).rows.map((r) => r.member)).not.toContain("DT-2");
  expect(connectionSchedule(cascaded.model).rows).toHaveLength(4);
});
