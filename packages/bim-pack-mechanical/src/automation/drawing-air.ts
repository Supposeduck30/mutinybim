// SPDX-License-Identifier: Apache-2.0
import type { Drawing, DrawingReview } from "./drawing-paper";
import { drawUnitPicture, type UnitPicture, type UnitPictureSection } from "./drawing-unit";
import { limits } from "./policies";

function cfm(value: number | null) {
  return value === null || value < -0.01 ? "MISSING" : Math.max(0, Math.round(value)).toLocaleString("en-US");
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

function stream(p: Drawing, x: number, y: number, tag: string, flow: number | null) {
  p.text(x, y - 4, tag, 4.8, "center", 34, true);
  p.text(x, y + 6, cfm(flow), 4.6, "center", 34);
}

/** The unit from its own sections and links (`drawUnitPicture`), then the point tags at their sections. */
function unit(p: Drawing, r: DrawingReview) {
  p.heading(0, 34, 500, "01   " + r.mark + "   /   UNIT AIR PATH", "MINIMUM OA   /   CFM");
  const picture = drawUnitPicture(p, { def: r.def, unit: r.unit, values: r.values, returnCfm: r.airflow.returnCfm, outlets: { cfm: r.airflow.connectedCfm, count: r.airflow.outlets.length } });
  if (!picture) return;
  unitPoints(p, r, picture);
}

/** Each point beside the section it reads or commands. One whose section the unit doesn't have is left to the points sheet. */
function unitPoints(p: Drawing, r: DrawingReview, picture: UnitPicture) {
  const at = (role: string) => [...picture.sections.values()].find(s => s.role === role);
  const intake = at("intake"), damper = picture.sections.get("oa_damper"), filter = at("filter"), coil = at("cooling_coil"), heat = at("heating_coil"), reheat = at("reheat"), fanAt = at("fan"), relief = at("relief") ?? at("powered_exhaust");
  const above = (s: UnitPictureSection | undefined, tag: string, label: string, dx = 0) => {
    if (!s) return;
    p.line(s.x + dx, s.top, s.x + dx, s.top - 19, "thin");
    point(p, r, s.x + dx, s.top - 24, tag, label, true);
  };
  const below = (s: UnitPictureSection | undefined, tag: string, label: string, dx = 0) => {
    if (!s) return;
    p.line(s.x + dx, s.bottom, s.x + dx, s.bottom + 10, "thin");
    point(p, r, s.x + dx, s.bottom + 15, tag, label);
  };
  above(intake, "OAT", "INTAKE TEMP");
  below(intake, "OA-CFM", "MEASURED OA");
  below(damper, "OA-CMD", "OA REQUEST");
  if (filter) {
    pressureTaps(p, filter.x, filter.bottom - 10, 14, filter.bottom + 10, "left");
    point(p, r, filter.x, filter.bottom + 15, "FILTER", "FILTER SWITCH");
  }
  below(coil, "DX1-CMD", "DX 1");
  above(coil, "DX2-CMD", "DX 2");
  below(reheat, "DH-CMD", "DRY REQUEST");
  above(heat, "HTG-CMD", "HEAT REQUEST");
  below(fanAt, "SF-CMD", "FAN REQUEST");
  if (fanAt && r.integration.fanProof === "differential-pressure") {
    pressureTaps(p, fanAt.x, fanAt.top + 7, 16, fanAt.top - 19, "right");
    point(p, r, fanAt.x, fanAt.top - 24, "SF-STS", "FAN DP SWITCH", true);
  } else if (fanAt && r.integration.fanProof === "airflow-switch") {
    probe(p, fanAt.x + 16, fanAt.top + 7, fanAt.top - 19);
    point(p, r, fanAt.x + 16, fanAt.top - 24, "SF-STS", "AIRFLOW SWITCH", true);
  } else above(fanAt, "SF-STS", "PROOF OPEN");
  if (relief) {
    // Closer to the duct than the rest: the heading is just above.
    p.line(relief.x, relief.top, relief.x, relief.top - 6, "thin");
    point(p, r, relief.x, relief.top - 11, "RELIEF-CFM", "", true);
  }
  const last = picture.supplyEnd;
  probe(p, last.x, last.y + 7, last.y + 26);
  point(p, r, last.x, last.y + 31, "SAT", "SUPPLY TEMP");
}

function zone(p: Drawing, r: DrawingReview) {
  const sensor = r.sensors.find(s => s.id === r.sensorId);
  p.heading(520, 34, 250, r.integration.exhaustId ? "02   ZONE AND EXHAUST" : "02   ZONE", r.pages[1]);
  p.box(524, 50, 242, 80, "thin", true);
  p.text(533, 61, r.confirmed && sensor ? sensor.space.toUpperCase() : "CONTROL SPACE OPEN", 4.5, "left", 155, true);
  p.text(757, 61, sensor?.mark || "SENSOR OPEN", 4.5, "right", 63, true);
  point(p, r, 555, 81, "ZT", "TEMPERATURE");
  point(p, r, 615, 81, "ZCO2", "CO2");
  point(p, r, 675, 81, "ZRH", "HUMIDITY");
  point(p, r, 735, 81, "OVR", "LOCAL PUSH");
  p.text(526, 141, r.spaces.length + " served spaces   /   Verify override location and room sensor coverage.", 3.9, "left", 238);
  // The relief is on the unit. This half is for a separate exhaust fan only.
  if (r.integration.exhaustId) exhaust(p, r);
}

function exhaust(p: Drawing, r: DrawingReview) {
  p.line(520, 153, 770, 153, "thin");
  p.text(525, 167, r.integration.exhaustMark + "   /   EXHAUST", 4.5, "left", 144, true);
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
    "The unit is drawn from its type's sections. Verify component order, station clearances, tap locations and damper failure positions with the unit supplier.",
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
  const terms = ["OA   Outdoor air", "RA   Return air", "SA   Supply air", "EA   Exhaust air", "DX   Direct expansion", "M    Damper motor", ...reheatAndHeat(r)];
  terms.forEach((term, i) => p.text(i % 2 ? 484 : 395, 468 + Math.floor(i / 2) * 9.5, term, 4, "left", 86));
  p.text(579, 456, "RELATED SHEETS", 4.2, "left", 191, true);
  ["Sequence of operation", "Alarms and commissioning", "BACnet points and trends", "Numbered state points"].forEach((title, i) => {
    p.text(579, 468 + i * 9.5, r.pages[i + 1] ?? "", 4, "left", 52, true);
    p.text(636, 468 + i * 9.5, title, 4, "left", 134);
  });
}

/** The coils this unit has whose short names need saying. */
function reheatAndHeat(r: DrawingReview): string[] {
  const terms: string[] = [];
  if (r.unit.reheat?.medium === "hot_gas") terms.push("HGR   Hot gas reheat");
  if (r.unit.heat?.medium === "electric") terms.push("EH    Electric heat");
  return terms;
}

/** One unit, its zone and its controls, drawn at paper scale in millimetres. */
export function drawAir(p: Drawing, r: DrawingReview): void {
  p.line(510, 30, 510, 276, "thin");
  unit(p, r);
  zone(p, r);
  p.line(0, 276, 770, 276, "heavy");
  p.line(485, 282, 485, 441, "thin");
  ventilation(p, r);
  ownership(p, r);
  legend(p, r);
}
