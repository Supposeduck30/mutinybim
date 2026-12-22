// SPDX-License-Identifier: Apache-2.0
/** Review Showcase RTU-1. The optional edits only change the BIM design. */
import { automation, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["part", "part_type", "service_link", "mechanical.rtu_controls", "space", "room", "zone", "mep_system", "run_segment", "run_fitting", "load_point"],
  },
  parameters: {
    assignCo2: { type: "boolean", label: "Move zone CO2 to AI4 on DDC-1", default: false },
    remap: { type: "boolean", label: "Move the ZCO2 BACnet object to analog input 103", default: false },
    scenario: { type: "text", label: "Scenario or field test ID", default: "fan-failure", maxLength: 40 },
    field: { type: "choice", label: "Field record", default: "none", choices: [
      { value: "none", label: "Do not record" }, { value: "pass", label: "Observed pass" }, { value: "fail", label: "Observed failure" },
    ] },
    date: { type: "text", label: "Field date (YYYY-MM-DD)", default: "", maxLength: 10 },
    witness: { type: "text", label: "Field witness", default: "", maxLength: 120 },
    observation: { type: "text", label: "Actual field observation", default: "", maxLength: 400 },
  },
  run(ctx, { assignCo2, remap, scenario, field, date, witness, observation }) {
    const equipmentId = "rtu-1";
    if (!ctx.model.ofKind("part").some((p) => p.id === equipmentId)) {
      ctx.report("Open Showcase to review rooftop controls", "This example needs RTU-1.");
      return;
    }
    if (field !== "none") {
      if (assignCo2 || remap) throw new Error("Record a field observation separately from a design change.");
      const before = automation.review(ctx, { equipmentId });
      if (before.version === null) throw new Error("Configure RTU-1 first.");
      ctx.note({ publicNote: "Record a reported RTU-1 field observation for the selected acceptance test." });
      automation.recordTest(ctx, {
        equipmentId, expectedVersion: before.version, expectedBasis: before.basis, testId: scenario,
        result: field === "pass" ? "pass" : "fail", date, witness, observation,
      });
    }
    if (assignCo2 || remap) {
      const notes = [];
      if (remap) notes.push("Change the proposed ZCO2 object on DDC-1 to analog input 103.");
      if (assignCo2) notes.push("Assign the RTU-1 zone CO2 point to AI4 on DDC-1 so the point schedule identifies the room sensor termination.");
      ctx.note({ publicNote: notes.join(" ") });
      automation.configure(ctx, {
        equipmentId, controllerId: "ddc-1",
        changes: {
          ...(assignCo2 ? { sensorId: "zts-1", spaceId: "sp-104", channels: { ZCO2: "AI4" } } : {}),
          ...(remap ? { bacnet: { instances: { ZCO2: 103 } } } : {}),
        },
      });
    }
    // Synthetic mismatch test. The fan was requested on and still reports off after the delay.
    const review = automation.review(ctx, {
      equipmentId, proof: { request: true, feedback: "off", delayElapsed: true },
    });
    ctx.report("RTU-1 assignments", {
      controller: review.controllerMark, sensor: review.sensorId, space: review.spaceId,
      confirmed: review.confirmed, points: review.points, issues: review.issues,
    });
    ctx.report("Simulated fan proof after the delay", review.proof);
    ctx.report("RTU-1 supply airflow", review.airflow);
    const byLevel: Record<string, number> = {};
    for (const grille of review.airflow.grilles) {
      if (grille.cfm !== null) byLevel[grille.levelId] = (byLevel[grille.levelId] ?? 0) + grille.cfm;
    }
    ctx.report("RTU-1 connected return by level (CFM)", review.airflow.returnCfm === null ? "Unverified" : byLevel);
    ctx.report("Proposed BACnet objects", {
      device: review.bacnet.deviceId,
      points: review.bacnet.points.map(p => [p.tag, p.objectType, p.instance, p.channel, p.mapped]),
    });
    if (field === "none") {
      const trace = automation.simulate(ctx, { equipmentId, scenarioId: scenario });
      ctx.report("Offline controls test", {
        scenario, sequence: review.operation.sequence.map(s => s.title),
        test: review.operation.tests.find(t => t.id === scenario), alarms: review.operation.alarms.length,
        trends: review.operation.trends.length, events: trace.events, samples: trace.samples.length,
      });
    }
    ctx.report("Field checklist", review.commissioning.map(t => [t.id, t.status]));
  },
});
