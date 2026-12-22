// SPDX-License-Identifier: Apache-2.0
import type { Drawing, DrawingReview } from "./drawing-paper";
import { limits } from "./policies";

function cfm(value: number | null) {
  return value === null || value < -0.01 ? "CHECK" : Math.max(0, Math.round(value)).toLocaleString("en-US");
}

/** A field tag and its proposed physical terminal. Never substitute the BACnet instance. */
function point(p: Drawing, r: DrawingReview, x: number, y: number, tag: string, label: string, above = false) {
  const field = r.points.find(q => q.tag === tag) ?? r.bacnet.points.find(q => q.tag === tag);
  const sign = above ? -1 : 1;
  p.box(x - 18, y - 5, 36, 10, "medium");
  p.text(x, y, tag, 4.1, "center", 34, true);
  p.line(x, y + 5 * sign, x, y + 10 * sign, "thin", true);
  p.circle(x, y + 18 * sign, 8, "medium");
  p.text(x, y + 18 * sign, field?.mapped && field.channel ? field.channel : "OPEN", 3.6, "center", 14, true);
  if (label) p.text(x, y + 34 * sign, label, 3.7, "center", 54, true);
}

function fan(p: Drawing, x: number, y: number) {
  p.circle(x, y, 13, "heavy");
  p.circle(x, y, 2.5, "medium");
  for (let blade = 0; blade < 5; blade++) {
    const polar = (radius: number, offset: number): [number, number] => {
      const a = 2 * Math.PI * blade / 5 + offset;
      return [x + radius * Math.cos(a), y + radius * Math.sin(a)];
    };
    p.poly([polar(2.5, 0), polar(9, 0.1), polar(11, 0.42), polar(9, 0.72), polar(2.5, 0.38)], "thin");
  }
}

function damper(p: Drawing, x: number, y: number) {
  p.line(x, y - 16, x, y + 16, "medium");
  for (const d of [-12, -4, 4, 12]) p.line(x - 6, y + d + 2.5, x + 6, y + d - 2.5, "heavy");
}

function station(p: Drawing, x: number, y: number, left: boolean) {
  const d = left ? -5 : 5;
  p.box(x - 6, y - 16, 12, 32, "medium");
  for (let j = -12; j <= 12; j += 6) p.arrow(x - d, y + j, x + d, y + j);
}

function probe(p: Drawing, x: number, y: number, end: number) {
  p.circle(x, y, 1.6, "medium");
  p.line(x, y + Math.sign(end - y) * 1.6, x, end, "thin");
}

/** Differential switch, with taps on opposite sides of the device. */
function pressureTaps(p: Drawing, x: number, y: number, span: number, end: number, highSide: "left" | "right") {
  const high = highSide === "left" ? x - span : x + span;
  const low = 2 * x - high;
  const join = end + 5 * Math.sign(y - end);
  for (const tap of [high, low]) {
    probe(p, tap, y, join);
    p.text(tap + (tap < x ? 4 : -4), y, tap === high ? "+" : "-", 3.8, "center", 4, true);
    const port = x + (tap < x ? -10 : 10);
    p.poly([[tap, join], [port, join], [port, end]], "thin");
  }
}

function filter(p: Drawing, x: number, y: number) {
  p.box(x - 7, y - 16, 14, 32, "medium");
  // Clip both sets of hatch lines to the filter cartridge.
  for (let offset = -30; offset < 14; offset += 5) {
    const a = Math.max(0, -offset);
    const b = Math.min(32, 14 - offset);
    for (const d of [-1, 1]) p.line(x - 7 + offset + a, y + d * (a - 16), x - 7 + offset + b, y + d * (b - 16), "thin");
  }
}

function coil(p: Drawing, x: number, y: number, cooling: boolean) {
  p.box(x - 11, y - 16, 22, 32, "medium");
  p.line(x - 11, y + 16, x + 11, y - 16, "medium");
  p.text(x - 4, y - 8, cooling ? "DX" : "GAS", 3.8, "center", 12, true);
  p.text(x + 5, y + 9, cooling ? "-" : "+", 4.5, "center", 7, true);
}

function stream(p: Drawing, x: number, y: number, tag: string, flow: number | null) {
  p.text(x, y - 4, tag, 4.8, "center", 34, true);
  p.text(x, y + 6, cfm(flow), 4.6, "center", 34);
}

/** Design air balance at the occupied minimum, separate from the flow station readings. */
function mixedAir(p: Drawing, r: DrawingReview) {
  const { ratedCfm: sa, returnCfm: ra, outdoorCfm: oa, connectedCfm, grilles } = r.airflow;
  const ea = r.integration.exhaustCfm;
  const recirc = sa !== null && oa !== null && sa >= oa ? sa - oa : null;
  const relief = oa !== null && ea !== null ? oa - ea : null;
  const balanced = sa !== null && connectedCfm !== null && Math.abs(sa - connectedCfm) <= 0.01 &&
    relief !== null && relief >= 0 && ra !== null && recirc !== null && Math.abs(ra - recirc - relief) <= 0.01;
  p.heading(0, 34, 500, "01   PACKAGED ROOFTOP UNIT   /   MIXED AIR", "OCCUPIED MINIMUM   /   CFM");
  // One open throat between return and supply. A closed rectangle would interrupt recirculation.
  p.poly([[4, 96], [20, 80], [496, 80], [480, 96], [496, 112], [181, 112], [181, 185],
    [480, 185], [496, 201], [480, 217], [4, 217], [20, 201], [4, 185], [143, 185],
    [143, 112], [20, 112], [4, 96]], "heavy");
  stream(p, 39, 96, "RELIEF", balanced ? relief : null);
  station(p, 68, 96, true);
  p.line(68, 80, 68, 74, "thin");
  point(p, r, 68, 69, "RELIEF-CFM", "", true);
  damper(p, 105, 96);
  p.arrow(140, 96, 118, 96);
  p.text(105, 54, "RELIEF-SP   /   DESIGN CHECK", 4, "left", 132, true);
  p.text(105, 66, balanced ? "Verify flow and building pressure." : "Check supply, return, OA and EA.", 4, "left", 132);
  p.text(376, 54, "CONNECTED RETURN   /   BEFORE RELIEF", 4.1, "center", 230, true);
  const levels = new Map<string, number>();
  for (const g of grilles) levels.set(g.levelId, (levels.get(g.levelId) ?? 0) + (g.cfm ?? 0));
  const branches = [...levels].sort(([a], [b]) => a.localeCompare(b)).map(([id, flow]) => id + "   " + cfm(flow)).join("     +     ");
  const summary = branches.length > 52 ? levels.size + " levels   /   " + cfm(ra) : branches;
  p.text(376, 66, ra !== null ? summary + "   CFM" : "Trace return grilles", 4.3, "center", 230);
  stream(p, 454, 96, "RA", ra);
  for (const x of [228, 313, 398]) p.arrow(x, 96, x - 31, 96);
  p.arrow(162, 102, 162, 132);
  p.line(143, 146, 197, 146, "medium");
  for (const x of [148, 157, 166, 175]) p.line(x - 3, 140, x + 3, 152, "heavy");
  p.box(197, 141, 12, 10, "medium");
  p.text(203, 146, "M", 4.2, "center", 10, true);
  p.text(237, 146, "RECIRCULATION", 3.9, "center", 49, true);
  p.text(225, 161, cfm(recirc) + " CFM TO MIXER", 4.2, "center", 72);
  p.arrow(162, 159, 162, 199);

  stream(p, 39, 201, "OA", oa);
  probe(p, 39, 190, 166);
  point(p, r, 39, 161, "OAT", "INTAKE TEMP", true);
  station(p, 68, 201, false);
  p.line(68, 217, 68, 227, "thin");
  point(p, r, 68, 232, "OA-CFM", "MEASURED OA");
  damper(p, 105, 201);
  p.line(105, 185, 105, 166, "thin");
  point(p, r, 105, 161, "OA-CMD", "OA REQUEST", true);
  p.arrow(122, 201, 156, 201);
  p.arrow(168, 201, 201, 201);
  p.text(162, 211, "MIX", 3.7, "center", 30, true);
  filter(p, 224, 201);
  p.text(224, 179, "FILTER", 3.7, "center", 35, true);
  pressureTaps(p, 224, 207, 17, 227, "left");
  point(p, r, 224, 232, "FILTER", "FILTER SWITCH");
  p.arrow(242, 201, 261, 201);
  coil(p, 280, 201, true);
  p.line(280, 185, 280, 166, "thin");
  point(p, r, 280, 161, "DH-CMD", "DRY REQUEST", true);
  p.line(280, 217, 280, 222, "thin");
  p.poly([[268, 227], [268, 222], [312, 222], [312, 227]], "thin");
  point(p, r, 268, 232, "DX1-CMD", "DX 1");
  point(p, r, 312, 232, "DX2-CMD", "DX 2");
  p.arrow(299, 201, 318, 201);
  coil(p, 337, 201, false);
  p.line(337, 185, 337, 166, "thin");
  point(p, r, 337, 161, "HTG-CMD", "HEAT REQUEST", true);
  p.arrow(354, 201, 373, 201);
  fan(p, 394, 201);
  p.line(394, 214, 394, 227, "thin");
  point(p, r, 394, 232, "SF-CMD", "FAN REQUEST");
  if (r.integration.fanProof === "differential-pressure") {
    pressureTaps(p, 394, 192, 21, 166, "right");
    point(p, r, 394, 161, "SF-STS", "FAN DP SWITCH", true);
  } else if (r.integration.fanProof === "airflow-switch") {
    probe(p, 415, 192, 166);
    point(p, r, 415, 161, "SF-STS", "AIRFLOW SWITCH", true);
  } else {
    point(p, r, 394, 161, "SF-STS", "PROOF OPEN", true);
  }
  p.arrow(416, 201, 437, 201);
  stream(p, 458, 201, "SA", sa);
  probe(p, 438, 208, 227);
  point(p, r, 438, 232, "SAT", "SUPPLY TEMP");
  p.text(150, 233, "CONNECTED SUPPLY", 3.9, "center", 87, true);
  p.text(150, 247, cfm(connectedCfm) + " CFM", 4.4, "center", 87);
  p.text(150, 260, r.airflow.outlets.length + " OUTLETS", 3.8, "center", 87);
}

function zoneAndExhaust(p: Drawing, r: DrawingReview) {
  const sensor = r.sensors.find(s => s.id === r.sensorId);
  p.heading(520, 34, 250, "02   ZONE AND EXHAUST", r.pages[1]);
  p.box(524, 50, 242, 80, "thin", true);
  p.text(533, 61, r.confirmed && sensor ? sensor.space.toUpperCase() : "CONTROL SPACE OPEN", 4.5, "left", 155, true);
  p.text(757, 61, sensor?.mark || "SENSOR OPEN", 4.5, "right", 63, true);
  point(p, r, 555, 81, "ZT", "TEMPERATURE");
  point(p, r, 615, 81, "ZCO2", "CO2");
  point(p, r, 675, 81, "ZRH", "HUMIDITY");
  point(p, r, 735, 81, "OVR", "LOCAL PUSH");
  p.text(526, 141, r.spaces.length + " served spaces   /   Verify override location and room sensor coverage.", 3.9, "left", 238);
  p.line(520, 153, 770, 153, "thin");
  p.text(525, 167, (r.integration.exhaustMark || "FAN OPEN") + "   /   EXHAUST", 4.5, "left", 144, true);
  p.text(765, 167, "SEPARATE AIR PATH", 4, "right", 90, true);
  p.poly([[523, 201], [539, 185], [766, 185], [750, 201], [766, 217], [539, 217], [523, 201]], "heavy");
  stream(p, 560, 201, "EA", r.integration.exhaustCfm);
  station(p, 597, 201, true);
  p.arrow(631, 201, 611, 201);
  fan(p, 652, 201);
  p.arrow(698, 201, 679, 201);
  p.text(725, 197, "FROM", 4.2, "center", 35, true);
  p.text(725, 206, "SPACES", 4.2, "center", 35, true);
  p.line(597, 217, 597, 227, "thin");
  point(p, r, 597, 232, "EA-CFM", "MEASURED EA");
  p.line(652, 214, 652, 227, "thin");
  point(p, r, 652, 232, "EF-CMD", "FAN ENABLE");
  probe(p, 687, 208, 222);
  p.poly([[687, 222], [711, 222], [711, 227]], "thin");
  point(p, r, 711, 232, "EF-STS", "AIRFLOW SWITCH");
}

function block(p: Drawing, x: number, w: number, title: string, detail: string) {
  p.box(x, 305, w, 28, "medium");
  p.text(x + w / 2, 314, title, 4.4, "center", w - 5, true);
  p.text(x + w / 2, 325, detail, 4, "center", w - 5);
}

function ventilation(p: Drawing, r: DrawingReview) {
  p.heading(0, 288, 475, "03   CONTROL FLOW   /   OCCUPIED VENTILATION", r.pages[1]);
  const steps = [
    ["OCC OR OVR", "Safety clear"],
    ["SF-CMD", "Request fan"],
    ["SF-STS", "Prove for " + limits.proofSec + " s"],
    ["OA-SP vs OA-CFM", "Compare CFM"],
    ["OA-CMD", "Trim request %"],
  ] as const;
  steps.forEach(([title, detail], i) => {
    const x = 2 + 98 * i;
    block(p, x, 79, title, detail);
    if (i) p.arrow(x - 19, 319, x, 319);
  });
  p.text(3, 349, "VENTILATION ENABLE", 4.1, "left", 152, true);
  p.paragraph(3, 361, 152, "Measure outdoor airflow in CFM. The damper request is a percentage.", 4, 8);
  p.arrow(237.5, 333, 237.5, 349);
  p.text(237.5, 358, "NO PROOF", 4.1, "center", 133, true);
  p.text(237.5, 368, "Hold loads and normal OA.", 4, "center", 133);
  p.poly([[433.5, 333], [433.5, 356], [335.5, 356]], "medium", true);
  p.arrow(335.5, 356, 335.5, 333, true);
  p.text(384.5, 368, "OA-CFM   /   STATION FEEDBACK", 3.9, "center", 164, true);

  const notes = [
    "A trip or lost fan proof withdraws normal requests immediately. Fault annunciation uses a separate timer.",
    "With valid inputs, free cooling takes priority over CO2 boost and minimum ventilation. Verify actual OA, relief and exhaust together at each target.",
    "Gas and DX sections are schematic. Verify component order, station clearances, tap locations and damper failure positions with the unit supplier.",
  ];
  notes.forEach((note, i) => {
    const y = 389 + i * 20;
    p.poly([[9, y - 5], [14, y], [9, y + 5], [4, y], [9, y - 5]], "medium");
    p.text(9, y, String(i + 1), 3.7, "center", 6, true);
    p.paragraph(21, y, 452, note, 4.2, 8);
  });
}

function ownership(p: Drawing, r: DrawingReview) {
  p.heading(494, 288, 276, "04   CONTROLLER RESPONSIBILITY", r.pages[3]);
  block(p, 496, 71, r.network || "NETWORK OPEN", "Supervisor");
  block(p, 589, 74, r.controllerMark || "DDC OPEN", "Device " + (r.bacnet.deviceId ?? "open"));
  block(p, 685, 83, r.mark, "Factory control");
  for (const x of [567, 663]) {
    p.arrow(x, 314, x + 22, 314, true);
    p.arrow(x + 22, 324, x, 324, true);
  }
  const priority = r.bacnet.points.find(q => q.tag === "OCC")?.priority;
  const rows = [
    ["SUPERVISOR", "Schedule OCC at " + (priority ? "priority " + priority : "an open priority") + ". Monitor COMM-FAIL. Verify local fallback."],
    ["PROJECT DDC", "Request unit functions and enable exhaust. Monitor independent fan proof and measured airflow."],
    ["FACTORY", "Control unit outputs, relief, staging, purge and reheat. Retain local protection and prevent dual writes."],
    ["SAFETY", "Monitor SAFETY. Confirm each independent trip and reset path."],
  ] as const;
  rows.forEach(([label, note], i) => {
    const y = 349 + i * 24;
    p.text(496, y, label, 4.1, "left", 49, true);
    p.paragraph(550, y, 218, note, 4.1, 8);
  });
}

function legend(p: Drawing, r: DrawingReview) {
  p.line(0, 446, 770, 446, "heavy");
  p.text(0, 456, "PROPOSED TERMINALS", 4.2, "left", 183, true);
  for (const [x, y, code, label] of [[9, 471, "AI", "Analog input"], [96, 471, "AO", "Analog output"],
    [9, 491, "BI", "Binary input"], [96, 491, "BO", "Binary output"]] as const) {
    p.circle(x, y, 7, "medium");
    p.text(x, y, code, 3.8, "center", 12, true);
    p.text(x + 12, y, label, 4, "left", 70);
  }
  p.text(194, 456, "CONNECTIONS", 4.2, "left", 190, true);
  p.arrow(194, 470, 218, 470);
  p.text(226, 470, "Airflow or logic direction", 4);
  p.line(194, 482, 218, 482, "medium", true);
  p.text(226, 482, "Signal or proposed interface", 4);
  p.line(194, 494, 216.4, 494, "thin");
  p.circle(218, 494, 1.6, "medium");
  p.text(226, 494, "Probe or tap", 4);
  p.text(395, 456, "AIR LEGEND", 4.2, "left", 180, true);
  p.text(395, 470, "OA   Outdoor air", 4);
  p.text(395, 482, "RA   Return air", 4);
  p.text(395, 494, "M    Actuator", 4);
  p.text(474, 470, "SA   Supply air", 4);
  p.text(474, 482, "EA   Exhaust air", 4);
  p.text(474, 494, "DX   Direct expansion", 4);
  p.text(579, 456, "RELATED SHEETS", 4.2, "left", 191, true);
  ["Sequence of operation", "Alarms and commissioning", "BACnet points and trends"].forEach((title, i) => {
    p.text(579, 470 + i * 12, r.pages[i + 1] ?? "", 4, "left", 52, true);
    p.text(636, 470 + i * 12, title, 4, "left", 134);
  });
}

/** Single-zone gas/DX template, drawn at paper scale in millimetres. */
export function drawAir(p: Drawing, r: DrawingReview): void {
  p.line(510, 30, 510, 276, "thin");
  mixedAir(p, r);
  zoneAndExhaust(p, r);
  p.line(0, 276, 770, 276, "heavy");
  p.line(485, 282, 485, 441, "thin");
  ventilation(p, r);
  ownership(p, r);
  legend(p, r);
}
