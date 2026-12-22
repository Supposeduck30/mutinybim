// SPDX-License-Identifier: Apache-2.0
import { csvRows, type rtuMap } from "./bacnet";
import type { rtuOperation } from "./sequence";

type Check = {
  id: string; category: "Readiness" | "Point check" | "Functional" | "Turnover";
  title: string; procedure: string; expected: string;
};
type Entry = {
  testId: string; basis: string; witness: string; date: string; observation: string; result: "pass" | "fail";
};

const readiness: Check[] = [
  { id: "submittal", category: "Readiness", title: "Equipment selection",
    procedure: "Review the approved unit selection at the scheduled mixed-air conditions, including net sensible and latent duty, fan heat, staging and outdoor air at minimum and boost.",
    expected: "Record the selection reference, design capacities and any deviations from scheduled loads. Verify stages and accessories against the sequence." },
  { id: "startup", category: "Readiness", title: "Startup and safety releases",
    procedure: "Obtain startup and safety inspection reports, the approved test plan, interlock matrix, test authority and restoration procedure.",
    expected: "Document responsible parties and release for functional testing. Independent protection remains in service." },
  { id: "balance", category: "Readiness", title: "Air balance and calibration",
    procedure: "Compare the calibrated airflow station, fan, room outlets, each return riser, transfer, relief and exhaust with the air balance report and design schedules.",
    expected: "Record the measured flows and approved tolerances. Verify minimum outdoor airflow under occupied operation and relief at economizer flow." },
  { id: "integration", category: "Readiness", title: "Controller integration",
    procedure: "Identify the sole writer of each request, actuator and limit. Reconcile DDC objects with approved factory options, interlocks and timings. Witness priority release and fallback.",
    expected: "Record controller options, addresses and revision. The DDC sends requests only. Factory staging, protection and mitigation retain authority. No duplicate paths." },
];
const turnover: Check[] = [
  { id: "routing", category: "Turnover", title: "Alarm delivery and trend archive",
    procedure: "Trace representative events through each notification route and inspect retained trend exports, including a loss of quality and a recovery.",
    expected: "Record recipients and delivery times, acknowledgement and reset history, sample timestamps and units. Confirm retention and available storage." },
  { id: "restore", category: "Turnover", title: "Restore automatic operation",
    procedure: "Review test overrides, temporary values, priority arrays, actual schedule and automatic operation with the operator.",
    expected: "No test overrides remain. Record the final operating mode, outstanding issues and verification trend reference." },
  { id: "handover", category: "Turnover", title: "Closeout and operator handover",
    procedure: "Review deficiencies, corrections and retests. Deliver approved point list, final sequences, backup reference, trend logs, test records and operator training.",
    expected: "Document acceptance references and training date. Identify any deferred seasonal tests separately. This entry does not certify completion." },
];

/** Simulation supplies the procedure, never a field observation. Keep every attempt in entry order. */
export function commissioningPlan(mark: string, basis: string, log: readonly Entry[], map: ReturnType<typeof rtuMap>, operation: ReturnType<typeof rtuOperation>) {
  const checks: Check[] = [
    ...operation.tests.map(({ id, title, procedure, expected }): Check => ({ id, title, procedure, expected, category: "Functional" })),
    ...readiness,
    ...map.points.map((p): Check => ({
      id: "point-" + p.tag, category: "Point check", title: p.tag + " · " + p.name,
      procedure: "Trace " + (p.channel || "open terminal") + " to device " + (map.deviceId ?? "unassigned") + ", " + p.objectType + " " + p.instance +
        ". Check " + p.property + ", quality and " + p.access.toLowerCase() + " access against the approved list.",
      expected: p.description + ". Document the observed " + p.unit + " reading or states and independent reference.",
    })),
    ...turnover,
  ];
  const byTest = new Map<string, Entry[]>();
  for (const entry of log) {
    const group = byTest.get(entry.testId) ?? [];
    group.push(entry);
    byTest.set(entry.testId, group);
  }
  const commissioning = checks.map(test => {
    const history = (byTest.get(test.id) ?? []).map(({ basis: recorded, ...row }) => ({ ...row, current: recorded === basis }));
    const last = history.at(-1);
    const status = !last ? "pending" as const : !last.current ? "retest" as const : last.result;
    return { ...test, status, history };
  });
  const commissioningCsv = csvRows([
    ["Equipment", "Category", "Test ID", "Test", "Procedure", "Expected", "Current status", "Attempt", "Date", "Witness", "Result", "Observation", "Design"],
    ...commissioning.flatMap(c => {
      const row = [mark, c.category, c.id, c.title, c.procedure, c.expected, c.status];
      return c.history.length ? c.history.map((h, i) => [...row, String(i + 1), h.date, h.witness, h.result, h.observation, h.current ? "Current" : "Previous"])
        : [[...row, "", "", "", "", "", ""]];
    }),
  ]);
  return { commissioning, commissioningCsv };
}
