// SPDX-License-Identifier: Apache-2.0
import type { Drawing, DrawingReview } from "./drawing-paper";
import { limits as L } from "./policies";
import { simulateRtu } from "./sequence";

export function drawModes(p: Drawing, r: DrawingReview) {
  p.heading(0, 35, 770, "01    OPERATING MODES   /   LOCAL SCHEDULE AND REQUEST PRIORITY", r.pages[0]);
  const modes = [
    ["01   OFF", "No load or occupancy"],
    ["02   SETBACK", L.setbackHeat + " / " + L.setbackCool + " °F"],
    ["03   WARM-UP", "Heating lead"],
    ["04   COOL-DOWN", "Cooling lead"],
    ["05   OCCUPIED", L.heating + " / " + L.cooling + " °F"],
    ["06   OVERRIDE", L.overrideSec/60 + " min local"],
    ["07   LOCKOUT", "Protection first"],
  ] as const;
  modes.forEach(([label, detail], i) => {
    const x = i * 111;
    p.box(x,49,104,28, i === 6 ? "heavy" : "medium");
    p.text(x+52,58,label,4.2,"center",98,true);
    p.text(x+52,69,detail,3.8,"center",98);
  });
  const columns = [
    { title: "02    ENABLE AND CONDITIONING", ids: ["01","02","03","04","05"] },
    { title: "03    VENTILATION AND HUMIDITY", ids: ["06","07","08","09","14"] },
    { title: "04    FAULTS AND RECOVERY", ids: ["10","11","12","13"] },
  ];
  columns.forEach(({title, ids}, i) => {
    const x = i*260;
    p.heading(x,94,250,title);
    let y = 111;
    for (const id of ids) {
      const c = r.operation.sequence.find(row => row.id === id);
      if (!c) throw new Error("Missing rooftop sequence clause " + id);
      p.text(x,y,c.id + "   " + c.title.toUpperCase(),4.8,"left",249,true);
      p.paragraph(x,y+11,249,c.text,4.35,8.1);
      y += 50;
    }
  });
  p.text(520,311,"FIELD CHECK   /   PROOF AND RELEASE",4.8,"left",249,true);
  p.paragraph(520,322,249,"Verify the independent contact changes with air movement. Confirm the fan request can be present without proof. Check local authority after supervisory release.",4.35,8.1);
  p.heading(0,373,495,"05    NEUTRAL AIR BALANCE   /   DESIGN CFM",r.pages[3]);
  const targets = [["Occupied", L.minimumOutdoor], ["CO2 boost", L.boostOutdoor], ["Free cooling", L.supply]] as const;
  p.table(0,386,[100,71,78,75,81,90],["Operating case","Supply","OA-SP","EA","RELIEF-SP","Recirculated"],
    targets.map(([name,target]) => [
      name, String(L.supply), String(target), String(L.exhaust),
      String(Math.max(0,target-L.exhaust)), String(L.supply-target),
    ]),15,3.9);
  p.paragraph(0,460,490,"Neutral balance assumes no other transfer or infiltration. Verify building pressure and the actual relief path at all three flows. Compare OA-CFM, EA-CFM and RELIEF-CFM with calibrated readings.",3.8,6.8);
  p.heading(516,373,254,"06    UNIT INTERFACE",r.pages[2]);
  p.paragraph(516,393,251,"The DDC requests operation. The packaged controller owns final actuator positions, compressor staging, minimum run times, safeties and mitigation. A fan may run under local protection after a request ends.",3.8,6.8);
  p.paragraph(516,448,251,"Times shown are project simulation settings. Reconcile economizer delay, stage availability and humidity options with the approved unit configuration before release.",3.8,6.8);
}

/** A timing diagram of the actual offline test. The stepped rows are held values, including bad quality. */
function fanTest(p: Drawing, r: DrawingReview) {
  const test = r.operation.tests.find(t => t.id === "fan-failure");
  if (!test) throw new Error("Missing rooftop fan proof test.");
  const { steps, samples, events } = simulateRtu(test.id);
  const last = steps.at(-1)?.atSec;
  if (last === undefined) throw new Error("The rooftop fan proof test returned no readings.");
  const sx = (t: number) => 540 + 215*t/(last+3);
  const proof = samples.filter(s => s.tag === "SF-STS");
  const alarm = events.filter(e => e.id === "FAN-START");
  const changes = (tag: string) => steps.map(s => ({ t: s.atSec, high: s.outputs[tag] === true }));
  const signals = [
    { label: "SF-CMD", data: changes("SF-CMD") },
    { label: "SF-STS", data: proof.map(s => ({t: s.atSec, high: s.value === null ? null : s.value === true})) },
    { label: "FAN-START", data: [{ t: 0, high: false }, ...alarm.map(e => ({ t: e.atSec, high: e.state === "active" }))] },
    { label: "DX1-CMD", data: changes("DX1-CMD") },
  ];
  const times = new Set([0, ...proof.map(s => s.atSec), ...alarm.map(e => e.atSec),
    ...steps.filter(s => s.outputs["DX1-CMD"]).map(s => s.atSec).slice(0,1)]);
  [...times].sort((a,b) => a-b).forEach((t,i) => {
    p.line(sx(t),350,sx(t),432,"thin",true);
    p.text(sx(t),i%2 ? 448 : 440,t+" s",3.1,"center",26,true);
  });
  signals.forEach(({ label, data },i) => {
    const y = 363 + i*22;
    p.text(501,y-5,label,3.3,"left",37,true);
    let prior: number | undefined;
    data.forEach(({t,high},j) => {
      const level = high === null ? y-5 : high ? y-10 : y;
      if (prior !== undefined && prior !== level) p.line(sx(t),prior,sx(t),level,"medium");
      p.line(sx(t),level,sx(data[j+1]?.t ?? last+3),level,"heavy", high === null);
      prior = level;
    });
  });
  p.paragraph(501,462,265,test.expected + " Dashed midline indicates unavailable feedback.",3.45,6.1);
}

export function drawTests(p: Drawing, r: DrawingReview) {
  p.heading(0,35,485,"01    ALARM MATRIX   /   LOCAL ACTION AND RESPONSE",r.pages[1]);
  p.table(0,48,[63,39,32,154,197],["Alarm","Priority","Delay","Trigger","Response / restoration"],
    r.operation.alarms.map(a => [a.id,a.priority,a.delaySec+" s",a.condition,a.response]),12.5,3.25);
  p.heading(501,35,269,"02    FUNCTIONAL CHECKS",r.pages[3]);
  p.table(501,48,[29,144,43,53],["ID","Scenario","Offline","Field"],
    r.operation.tests.map((t,i) => ["T"+String(i+1).padStart(2,"0"),t.title,t.passed ? "PASS" : "FAIL",
      r.commissioning.find(c => c.id === t.id)?.status.toUpperCase() ?? "PENDING"]),14.45,3.45);

  p.heading(0,337,485,"03    COMMISSIONING REGISTER   /   WITNESSED FIELD RESULTS");
  p.table(0,350,[140,69,69,69,69,69],["Stage","Tests","Pending","Pass","Fail","Retest"],
    ["Readiness","Point check","Functional","Turnover"].map(stage => {
      const checks = r.commissioning.filter(t => t.category === stage);
      return [stage,String(checks.length),...["pending","pass","fail","retest"].map(key => String(checks.filter(t => t.status === key).length))];
    }),14,3.7);
  p.paragraph(0,435,480,"Record date, witness, measured result and evidence in Building Automation / Commissioning. Recheck affected work after design changes. Simulation cannot complete a field test.",3.8,6.6);
  p.paragraph(0,472,480,"Safety trips latch until restored, acknowledged and reset. Verify alarm delivery, trend quality and priority release. Document removed overrides, backup and operator training.",3.8,6.6);
  p.heading(501,337,269,"04    FAN PROOF LOSS   /   OFFLINE TRACE");
  fanTest(p,r);
}

export function drawObjects(p: Drawing, r: DrawingReview) {
  const { points, deviceId } = r.bacnet;
  const device = [r.controllerMark || "UNASSIGNED", r.network || "NO NETWORK", "DEVICE " + (deviceId ?? "OPEN")].join("   /   ");
  p.heading(0,35,770,"01    PROPOSED PROJECT DDC   /   " + device,r.pages[0]);
  p.table(0,47,[59,104,65,44,43,60,64,63,46,222],["Tag","Function","Object type","Instance","Terminal","Units / states","Signal owner","Trend","Keep","Field verification"],
    points.map(row => {
      const t = r.operation.trends.find(trend => trend.tag === row.tag);
      if (!t) throw new Error("Missing trend definition for " + row.tag);
      return [row.tag,row.name,row.objectType,String(row.instance),row.mapped ? row.channel : "OPEN",row.unit,row.owner,
        t.intervalSec ? t.intervalSec/60 + " min" : t.method,t.retentionDays+" d",row.description];
    }),11.6,3.55);
  const notes = [
    ["02    ACCESS AND ADDRESSING","Object name = equipment mark + hyphen + tag. Read Present_Value. Only OCC accepts a supervisory schedule at priority 16. Release to local control on handoff. Confirm device and instance uniqueness before integration."],
    ["03    REQUEST BOUNDARY","Terminals and objects are proposed at the project DDC. Verify the approved factory interface and one command route per request. Confirm independent fan proof at the input and witness the response at the unit."],
    ["04    ARCHIVE AND TURNOVER","Log time, value, units and quality. Capture quality changes between intervals. Confirm clock alignment, retention and alarm delivery. Export the BACnet list and witnessed field record with the approved revision."],
  ] as const;
  notes.forEach(([title,note],i) => {
    p.heading(i*260,414,250,title);
    p.paragraph(i*260,435,247,note,3.8,6.8);
  });
}
