// SPDX-License-Identifier: Apache-2.0
import { composeCasingSchematic, type ParamValue, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { unitStatePoints } from "@permitzip/bim-pack-thermal";
import { unitAirBalance, type UnitAirBalance, type UnitDescription } from "../units/unit-description";
import type { Drawing } from "./drawing-paper";

/** Where one section landed on the drawing, for whatever is tagged to it. */
export interface UnitPictureSection {
  readonly id: string;
  readonly role: string;
  /** Centre along the drawing, and the duct walls above and below it. */
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}
export interface UnitPicture {
  readonly sections: ReadonlyMap<string, UnitPictureSection>;
  /** Inside the supply opening. */
  readonly supplyEnd: { readonly x: number; readonly y: number };
}

export interface UnitPictureInput {
  readonly def: PartTypeDefinition;
  readonly unit: UnitDescription;
  readonly values: Readonly<Record<string, ParamValue>>;
  /** Airflow summed from the return grilles. Null: not known. */
  readonly returnCfm: number | null;
  /** Airflow summed from the supply outlets the unit reaches. */
  readonly outlets: { readonly cfm: number | null; readonly count: number };
}

const FRAME = { left: 4, right: 496, upperRightAtPlenum: 408, upper: 96, lower: 201, casing: 32, end: 36 } as const;
const cfm = (value: number | null) => (value === null ? "MISSING" : Math.round(value).toLocaleString("en-US"));

/**
 * The unit as one duct, laid out from its own sections and links, in the look
 * of the first Building Automation flow sheet. A straight cooling unit, a gas
 * unit with an economizer and an electric heat unit with reheat and relief all
 * come out of the same call. The numbers are the unit's state points.
 */
export function drawUnitPicture(p: Drawing, input: UnitPictureInput): UnitPicture | null {
  const { def, unit } = input;
  const at = p.paper(FRAME.left, FRAME.lower);
  const plenum = unit.returnPath === "plenum";
  const drawn = composeCasingSchematic(def, {
    nodeId: p.nodeId,
    values: { ...def.typeValues, ...input.values },
    frame: { left: at.x, right: p.paper(FRAME.right, 0).x, ...(plenum ? { upperRight: p.paper(FRAME.upperRightAtPlenum, 0).x } : {}), upperY: p.paper(0, FRAME.upper).y, lowerY: at.y, casingMm: FRAME.casing * p.mm, endMm: FRAME.end * p.mm },
  });
  if ("refused" in drawn) {
    p.box(FRAME.left, 80, FRAME.right - FRAME.left, 137, "medium", true);
    p.text(250, 138, "COMPONENTS NOT LISTED", 6, "center", 480, true);
    p.text(250, 152, drawn.refused, 4.4, "center", 480);
    p.text(250, 163, "Add the unit's sections and links to its type, for example with parts.unitAirPath, to draw it here.", 4.4, "center", 480);
    return null;
  }
  p.items.push(...drawn.items);

  const sections = new Map<string, UnitPictureSection>();
  for (const [id, s] of drawn.sections) {
    const c = p.from(s.box.center);
    const half = s.row === "throat" ? s.box.heightMm / 2 / p.mm : FRAME.casing / 2;
    sections.set(id, { id, role: s.section.role, x: c.x, top: c.y - half, bottom: c.y + half });
  }
  for (const point of unitStatePoints(def)) {
    const s = drawn.sections.get(point.sectionId);
    if (s) {
      const c = p.from(s.after);
      p.numbered(c.x, c.y, point.number);
    }
  }

  const air = unitAirBalance(unit, input.returnCfm);
  const stream = (x: number, y: number, tag: string, flow: number | null) => {
    p.text(x, y - 5, tag, 4.8, "center", 34, true);
    p.text(x, y + 6, cfm(flow), 4.4, "center", 34);
  };
  let supplyEnd = { x: FRAME.right - 40, y: FRAME.lower as number };
  for (const o of drawn.openings) {
    const c = p.from(o.at);
    if (o.row === "main" && o.direction === "out") {
      stream(c.x - 32, c.y, "SA", air.supplyCfm);
      supplyEnd = { x: c.x - 58, y: c.y };
    } else if (o.row === "main") {
      const outside = sections.get(o.sectionId)?.role === "intake";
      stream(c.x + 32, c.y, outside ? "OA" : "RA", outside ? air.outdoorCfm : air.returnCfm);
    } else if (o.row === "upper") {
      stream(c.x - 36, c.y, "RA", air.returnCfm);
      if (plenum) {
        // What the return opening is open to, clear of the opening itself.
        p.box(c.x + 12, c.y - 20, FRAME.right - c.x - 12, 40, "medium", true);
        p.text((c.x + 12 + FRAME.right) / 2, c.y - 6, "CEILING PLENUM", 4.2, "center", 70, true);
        p.text((c.x + 12 + FRAME.right) / 2, c.y + 6, "Open return", 4, "center", 70);
        p.arrow(c.x + 12, c.y, c.x - 10, c.y);
      }
    } else stream(c.x + 30, c.y, "RELIEF", air.reliefCfm);
  }

  const throat = [...drawn.sections.values()].filter((s) => s.row === "throat").at(-1);
  if (throat) {
    const c = p.from(throat.min);
    p.text(c.x - 4, 121, "RECIRCULATION", 3.9, "right", 60, true);
    p.text(c.x - 4, 131, cfm(air.recirculatedCfm) + (air.recirculatedFrom === "supply_less_outdoor" ? " (SA - OA)" : ""), 4.2, "right", 60);
    const linked = [...drawn.sections.values()].find((s) => s.row === "main" && s.section.role === "damper" && s.section.params?.["actuators"] === "linked");
    if (linked) {
      // One motor, linked to both dampers.
      const oa = p.from(linked.box.center).x;
      p.line(oa, FRAME.lower - FRAME.casing / 2, oa, c.y + 5, "thin", true);
      p.line(oa + 5, c.y, c.x, c.y, "thin", true);
      p.box(oa - 5, c.y - 5, 10, 10, "medium");
      p.text(oa, c.y, "M", 4.2, "center", 9, true);
    }
  }

  // Clear of the relief tag at the upper left.
  p.text(FRAME.right, 46, "AIRFLOWS IN CFM AT MINIMUM OUTDOOR AIR", 4.1, "right", 380, true);
  const wrong = airflowProblems(air, input.outlets);
  p.text(FRAME.right, 54.5, wrong.length ? "AIRFLOWS DON'T BALANCE: " + wrong.join(" ") : balanceWords(air), 4, "right", 380, wrong.length > 0);
  p.text(FRAME.right, 63, returnWords(unit, air) + " " + (input.outlets.cfm === null ? "Supply outlet airflow is missing." : cfm(input.outlets.cfm) + " CFM at " + input.outlets.count + " supply outlets."), 4, "right", 380);
  const missing = [
    ...(def.sections?.some((s) => s.role === "damper" && s.params?.["control"] === "modulating" && s.params["actuators"] === undefined) ? ["damper actuator not stated"] : []),
    // Sensors and controllers are on no air path: panel 02 and the tags show them.
    ...drawn.unlinked.filter((s) => s.role !== "sensor" && s.role !== "controls").map((s) => s.name + " is not linked, so not drawn"),
  ];
  if (missing.length) p.text(FRAME.right, 71.5, "MISSING: " + missing.join("; "), 4, "right", 380, true);
  return { sections, supplyEnd };
}

/** Every pair of airflows that disagrees, with the gap. Nothing is adjusted to close it. */
function airflowProblems(air: UnitAirBalance, outlets: UnitPictureInput["outlets"]): string[] {
  const out: string[] = [];
  if (air.gapCfm !== null && air.gapCfm !== 0 && air.recirculatedCfm !== null) {
    out.push(`Return leaves ${cfm(air.recirculatedCfm)} CFM to recirculate, but supply less outdoor air is ${cfm(air.recirculatedCfm - air.gapCfm)}. Gap ${cfm(Math.abs(air.gapCfm))}.`);
  }
  if (air.supplyCfm !== null && outlets.cfm !== null && Math.abs(outlets.cfm - air.supplyCfm) > 0.5) {
    out.push(`The supply outlets take ${cfm(Math.abs(outlets.cfm - air.supplyCfm))} CFM ${outlets.cfm > air.supplyCfm ? "more" : "less"} than the unit supplies.`);
  }
  return out;
}

function balanceWords(air: UnitAirBalance): string {
  if (air.gapCfm === null) return "Balance not checked: " + (air.returnCfm === null ? "no return airflow." : "supply or outdoor airflow is missing.");
  return air.hasRelief ? "Return less relief equals supply less outdoor air." : "Return equals supply less outdoor air. No relief on this unit.";
}

function returnWords(unit: UnitDescription, air: UnitAirBalance): string {
  const path = unit.returnPath === "plenum" ? "Ceiling plenum return" : unit.returnPath === "ducted" ? "Ducted return" : "Return path not in the model";
  return path + (air.returnCfm === null ? "." : ", " + cfm(air.returnCfm) + " CFM at the grilles.");
}
