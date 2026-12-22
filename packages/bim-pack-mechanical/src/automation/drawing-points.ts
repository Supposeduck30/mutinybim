// SPDX-License-Identifier: Apache-2.0
import type { UnitController, UnitControls, UnitPoint } from "../controls/unit-controls";
import type { Drawing } from "./drawing-paper";
import type { UnitPicture, UnitPictureSection } from "./drawing-unit";

/**
 * Control point tags and controllers on the Building Automation sheets. A tag
 * is a control point in the model; a dashed one is only proposed by the unit's
 * sections. The circle holds the terminal its record gives, or the kind of
 * point ("BO") when no record gives one.
 */

const isOutput = (p: UnitPoint): boolean => p.type === "BO" || p.type === "AO";

/** One tag box with its terminal, standing on `y`. */
export function drawPoint(p: Drawing, x: number, y: number, point: UnitPoint, label: string, above = false): void {
  const sign = above ? -1 : 1;
  p.box(x - 18, y - 5, 36, 10, "medium", point.id === null);
  p.text(x, y, point.tag, 4.1, "center", 34, true);
  p.line(x, y + 5 * sign, x, y + 10 * sign, "thin", true);
  p.circle(x, y + 18 * sign, 8, "medium");
  p.text(x, y + 18 * sign, point.terminal || point.type, 3.6, "center", 14, true);
  if (label) p.text(x, y + 34 * sign, label, 3.7, "center", 43, true);
}

function probe(p: Drawing, x: number, y: number, end: number): void {
  p.circle(x, y, 1.6, "medium");
  p.line(x, y + Math.sign(end - y) * 1.6, x, end, "thin");
}

/** A differential switch, with taps either side of the section. */
function pressureTaps(p: Drawing, x: number, y: number, span: number, end: number, highSide: "left" | "right"): void {
  const high = highSide === "left" ? x - span : x + span;
  const low = 2 * x - high;
  const join = end + 5 * Math.sign(y - end);
  for (const tap of [high, low]) {
    probe(p, tap, y, join);
    p.text(tap + (tap < x ? 4 : -4), y, tap === high ? "+" : "-", 3.8, "center", 4, true);
    p.poly([[tap, join], [x + (tap < x ? -10 : 10), join], [x + (tap < x ? -10 : 10), end]], "thin");
  }
}

const others = (points: readonly UnitPoint[]): string => (points.length > 0 ? `ALSO ${points.map((q) => q.tag).join(", ")}` : "");

/** The section a point stands at when its record names none: outdoor readings at the intake, supply readings after the last section. */
function placeOf(point: UnitPoint, picture: UnitPicture, byRole: (role: string) => UnitPictureSection | undefined): UnitPictureSection | "supply" | null {
  if (point.sectionId !== null) return picture.sections.get(point.sectionId) ?? null;
  if (point.purpose.startsWith("supply.")) return "supply";
  if (point.purpose.startsWith("outdoor.")) return byRole("intake") ?? picture.sections.get("oa_damper") ?? null;
  return null;
}

/** Each wired point at its section: outputs below, inputs above. Returns the marks the picture has no place for. */
export function drawPointTags(p: Drawing, picture: UnitPicture, points: readonly UnitPoint[]): string[] {
  const byRole = (role: string) => [...picture.sections.values()].find((s) => s.role === role);
  const at = new Map<UnitPictureSection | "supply", UnitPoint[]>();
  const left: string[] = [];
  for (const point of points) {
    const place = placeOf(point, picture, byRole);
    if (place) at.set(place, [...(at.get(place) ?? []), point]);
    else left.push(point.tag);
  }
  // The main duct is the lowest row; a section above it has the other duct under it.
  const lowest = Math.max(...[...picture.sections.values()].map((s) => s.bottom));
  for (const [place, here] of at) {
    const outputs = here.filter(isOutput);
    const inputs = here.filter((q) => !isOutput(q));
    if (place === "supply") {
      const [first, ...rest] = [...inputs, ...outputs];
      if (!first) continue;
      probe(p, picture.supplyEnd.x, picture.supplyEnd.y + 7, picture.supplyEnd.y + 26);
      drawPoint(p, picture.supplyEnd.x, picture.supplyEnd.y + 31, first, others(rest));
      continue;
    }
    if (place.bottom < lowest - 1) {
      // Closer to the duct than the rest: the heading is just above.
      const [first, ...rest] = [...inputs, ...outputs];
      if (!first) continue;
      p.line(place.x, place.top, place.x, place.top - 6, "thin");
      drawPoint(p, place.x, place.top - 11, first, "", true);
      if (rest.length > 0) p.text(place.x + 21, place.top - 11, others(rest), 3.7, "left", 60, true);
      continue;
    }
    const under = outputs[0] ?? inputs[1];
    const over = inputs[0] ?? outputs[1];
    const rest = here.filter((q) => q !== under && q !== over);
    if (under) {
      p.line(place.x, place.bottom, place.x, place.bottom + 10, "thin");
      drawPoint(p, place.x, place.bottom + 15, under, others(rest));
    }
    if (over) {
      if (/differential/i.test(over.signal)) pressureTaps(p, place.x, place.top + 7, 16, place.top - 19, place.role === "fan" ? "right" : "left");
      else p.line(place.x, place.top, place.x, place.top - 19, "thin");
      drawPoint(p, place.x, place.top - 24, over, under ? "" : others(rest), true);
    }
  }
  return left;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const AREA = { left: 494, right: 770, top: 288 } as const;

/**
 * Panel 04: the controllers this unit's points land on, what is wired to each
 * and the controller above them, in x 494 to 770, y 288 to 441. Returns false,
 * drawing nothing, when no point lands on a controller.
 */
export function drawControllers(p: Drawing, controls: UnitControls, nameOf: (id: string) => string, ref = ""): boolean {
  const listed = controls.controllers.slice(0, 3);
  if (listed.length === 0) return false;
  p.heading(AREA.left, AREA.top, AREA.right - AREA.left, "04   CONTROLLERS   /   WIRED POINTS", ref);
  const pitch = listed.length > 2 ? 40 : 52;
  listed.forEach((c, i) => controllerRow(p, c, 303 + i * pitch, nameOf));
  let y = 303 + listed.length * pitch + 2;
  const notes = [
    ...(controls.controllers.length > listed.length ? [`Also ${controls.controllers.slice(3).map((c) => c.mark).join(", ")}.`] : []),
    ...(controls.loose.length > 0 ? [`NO CONTROLLER: ${controls.loose.join(", ")}.`] : []),
    `${count(controls.controllers.reduce((n, c) => n + c.wired - c.terminals, 0), "wired point")} with no terminal assigned.`,
  ];
  for (const note of notes) y = p.paragraph(AREA.left + 2, y, AREA.right - AREA.left - 2, note, 4, 7) + 1;
  return true;
}

function controllerRow(p: Drawing, c: UnitController, y: number, nameOf: (id: string) => string): void {
  const [x, w, h] = [AREA.left + 2, 80, 28];
  p.box(x, y, w, h, "heavy");
  p.text(x + w / 2, y + 9, c.mark, 4.6, "center", w - 5, true);
  p.text(x + w / 2, y + 20, c.onboard ? "In the unit" : c.typeName || "Controller", 3.9, "center", w - 5);
  p.text(x, y + h + 7, c.supervisor ? `Under ${nameOf(c.supervisor)}` : `${c.terminals} of ${c.wired} terminals assigned`, 3.7, "left", w + 20);
  // One place is kept for "and 2 more".
  const chips = c.devices.length > 3 ? c.devices.slice(0, 2) : c.devices;
  const [from, gap, cw] = [x + w + 18, 6, 52];
  const bus = x + w + 9;
  chips.forEach((d, i) => {
    const cx = from + i * (cw + gap);
    p.box(cx, y, cw, h, "medium");
    p.text(cx + cw / 2, y + 9, d.mark, 4.3, "center", cw - 4, true);
    const ways = [d.inputs ? `${d.inputs} in` : "", d.outputs ? `${d.outputs} out` : ""].filter(Boolean).join(", ");
    p.text(cx + cw / 2, y + 20, ways || count(d.values, "value"), 3.9, "center", cw - 4);
    if (i > 0) p.line(cx + cw / 2, y + h, cx + cw / 2, y + h + 4, "thin", true);
  });
  // The first device is wired straight across; the rest join a signal line under the row.
  p.line(x + w, y + h / 2, from, y + h / 2, "medium", true);
  if (chips.length > 1) {
    p.poly([[bus, y + h / 2], [bus, y + h + 4], [from + (chips.length - 1) * (cw + gap) + cw / 2, y + h + 4]], "thin", true);
  }
  if (chips.length < c.devices.length) p.text(from + chips.length * (cw + gap), y + h / 2, `and ${c.devices.length - chips.length} more`, 4, "left", 50);
}
