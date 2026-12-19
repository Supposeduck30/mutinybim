import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetCitation, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { elementValueSource, recordsOfKinds, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { barSizeSchema, fmt, passes, round, type BarSize } from "./aci-concrete";
import { footingThicknessMm } from "./bodies";
import { frameOf } from "./frame";
import { structuralLoadPath, type LoadPathResult } from "./load-path";
import { SPREAD_FOOTING_CALC_ID, spreadFooting, spreadFootingInputSchema } from "./spread-footing";

/**
 * The spread footing check as a live calculation sheet (`CALC_SHEET_POINT`):
 * placed on a drawing sheet for one pad footing, it reads the footing's plan
 * size and thickness and the gravity load path's service dead (with fixed
 * equipment) and live load from the model, runs `struct.spread_footing`, and
 * prints each ACI 318-19 check with its demand, capacity and clause.
 *
 * What the model does not hold (the allowable soil pressure, the bars, the
 * concrete and steel grades, the base plate) comes from the block's options,
 * and the sheet says so on each line: an allowable bearing pressure is the
 * geotechnical engineer's number, never this add-on's.
 *
 * Options the model would otherwise answer (`dead_kip` with `live_kip`,
 * `column_x_in` with `column_y_in`) are honoured, never silently replaced:
 * the line says it is the sheet's number and what the model gives. When the
 * loads come from the model and the take-down looks incomplete (no live load
 * reaches the pad, or a beam end next to its column stack bears on nothing),
 * the result says in words that it is not a pass.
 */

export const SPREAD_FOOTING_SHEET_ID = SPREAD_FOOTING_CALC_ID;

type Elements = Readonly<Record<string, BimElement>>;
const N_PER_KIP = 4448.2216152605;
const loadPaths = new WeakMap<Elements, LoadPathResult>();
function loadPathOf(model: ModelState): LoadPathResult {
  const hit = loadPaths.get(model.elements);
  if (hit) return hit;
  const r = structuralLoadPath(model);
  loadPaths.set(model.elements, r);
  return r;
}

/** An explicit pair of options (both or neither); a bad or lone value is refused, never replaced by the model's. */
function pairOption(opts: Readonly<Record<string, unknown>> | undefined, a: string, b: string, min: number): { readonly a: number; readonly b: number } | null | { readonly refused: string } {
  const va = opts?.[a];
  const vb = opts?.[b];
  if (va === undefined && vb === undefined) return null;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= min;
  if (!ok(va) || !ok(vb)) return { refused: `Give both ${a} and ${b} (numbers${min > 0 ? " above zero" : ", zero or more"}), or neither to read them from the model.` };
  return { a: va, b: vb };
}

/** Plan reach, beyond a column's half size, within which an unsupported beam end counts as missing from that column's load. */
const NEAR_COLUMN_MM = 1000;

/**
 * Why the load path's reaction on this pad looks incomplete, in words; empty
 * when it looks whole. A pad no live load reaches carries member self weight
 * at most (a deck, its occupancy or its bearing is missing), and a beam end
 * near its column stack that bears on nothing is load that never arrives.
 */
function loadGaps(model: ModelState, lp: LoadPathResult, footingLabel: string, columnIds: readonly string[], liveKip: number): string[] {
  const stack = new Set(columnIds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of lp.columns) {
      if (c.bearsOn?.kind === "column" && stack.has(c.bearsOn.id) && !stack.has(c.id)) {
        stack.add(c.id);
        grew = true;
      }
    }
  }
  const frame = frameOf(model);
  const columns = frame.columns.filter((c) => stack.has(c.id));
  const beams = new Map(frame.beams.map((b) => [b.id, b]));
  const loose = new Set<string>();
  for (const u of lp.unsupportedBeamEnds) {
    const b = beams.get(u.beamId);
    if (!b) continue;
    const at = u.end === "start" ? b.start : b.end;
    if (columns.some((c) => Math.hypot(at.x - c.position.x, at.y - c.position.y) <= c.radiusMm + NEAR_COLUMN_MM)) loose.add(b.label);
  }
  const gaps: string[] = [];
  if (liveKip <= 0) gaps.push(`no live load reaches ${footingLabel} through the gravity load path, so it carries member self weight at most (check the decks, their occupancy and how the beams bear)`);
  if (loose.size) gaps.push(`${[...loose].sort().join(", ")} ${loose.size === 1 ? "has an end" : "have ends"} next to its columns bearing on nothing`);
  return gaps;
}

const num = (opts: Readonly<Record<string, unknown>> | undefined, key: string): number | undefined => {
  const v = opts?.[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
};

/** Bars from flat options (`bars_x_size: "#6"`, `bars_x_count: 7`): block options hold only strings, numbers and booleans. */
function barsOption(opts: Readonly<Record<string, unknown>> | undefined, dir: "x" | "y"): { size: BarSize; count: number } | undefined {
  const size = barSizeSchema.safeParse(opts?.[`bars_${dir}_size`]);
  const count = opts?.[`bars_${dir}_count`];
  return size.success && typeof count === "number" && Number.isInteger(count) && count >= 2 ? { size: size.data, count } : undefined;
}

/** Footing data the sheet reads from the model, or why it can't. */
function footingFromModel(model: ModelState, footingId: string): { readonly label: string; readonly widthXFt: number; readonly widthYFt: number; readonly thicknessIn: number; readonly thicknessBasis: string; readonly column: { readonly label: string; readonly xIn: number; readonly yIn: number; readonly steel: boolean }; readonly deadKip: number; readonly liveKip: number; readonly columnIds: readonly string[] } | { readonly refused: string } {
  const frame = frameOf(model);
  const footing = frame.footings.find((f) => f.id === footingId);
  if (!footing) return { refused: "Pick a pad footing: this sheet checks one isolated spread footing." };
  const loads = loadPathOf(model).footings.find((f) => f.id === footingId);
  // The load path sums all reactions on a pad. This check assumes a single centred reaction.
  if (loads && loads.columnIds.length > 1) return { refused: `${footing.label} supports more than one column. Use a combined footing analysis.` };
  const columnId = loads?.columnIds[0];
  const column = columnId ? model.elements[columnId] : undefined;
  if (!loads || column?.kind !== "column") return { refused: `No column bears on ${footing.label}, so there is no load to check it for.` };
  if (Math.hypot(column.position.x - footing.position.x, column.position.y - footing.position.y) > 1e-6) {
    return { refused: `The column on ${footing.label} is off centre. Check eccentric bearing before using a uniform soil pressure.` };
  }
  const el = model.elements[footingId];
  if (!el) return { refused: "Pick a pad footing in the model." };
  const thicknessMm = footingThicknessMm(model.elements, el);
  const stored = elementValueSource(model.elements, el, "struct.footing_thickness_mm");
  if (stored.from && stored.value !== thicknessMm) return { refused: `Correct the thickness on ${footing.label} or its type before checking it.` };
  return {
    label: footing.label,
    widthXFt: round(footing.size.x / 304.8, 2),
    widthYFt: round(footing.size.y / 304.8, 2),
    thicknessIn: round(thicknessMm / 25.4, 2),
    thicknessBasis: stored.from ? `${footing.label} ${stored.from} (model)` : "assumed default, verify footing thickness",
    column: { label: (typeof column.values?.["mark"] === "string" ? column.values["mark"] : null) ?? column.id, xIn: round(column.size.x / 25.4, 2), yIn: round(column.size.y / 25.4, 2), steel: column.material === "steel" },
    deadKip: round((to(loads.load.dead, "N") + to(loads.load.equipment, "N")) / N_PER_KIP, 2),
    liveKip: round(to(loads.load.live, "N") / N_PER_KIP, 2),
    columnIds: loads.columnIds,
  };
}

export function spreadFootingSheetSpec(model: ModelState, request: { readonly subjectId?: string; readonly options?: Readonly<Record<string, unknown>> }): CalcSheetSpec | { readonly refused: string } {
  if (!request.subjectId) return { refused: "Pick the pad footing this sheet checks." };
  const found = footingFromModel(model, request.subjectId);
  if ("refused" in found) return found;
  const o = request.options;
  const loadsOpt = pairOption(o, "dead_kip", "live_kip", 0);
  if (loadsOpt && "refused" in loadsOpt) return loadsOpt;
  const columnOpt = pairOption(o, "column_x_in", "column_y_in", Number.MIN_VALUE);
  if (columnOpt && "refused" in columnOpt) return columnOpt;
  const columnXIn = columnOpt ? columnOpt.a : found.column.xIn;
  const columnYIn = columnOpt ? columnOpt.b : found.column.yIn;
  const gaps = loadsOpt ? [] : loadGaps(model, loadPathOf(model), found.label, found.columnIds, found.liveKip);
  const allowable = num(o, "allowable_bearing_psf");
  if (allowable === undefined) return { refused: "Give the allowable soil bearing pressure (option allowable_bearing_psf) from the geotechnical report." };
  const barsX = barsOption(o, "x");
  if (!barsX) return { refused: 'Give the bottom bars (options bars_x_size: "#6", bars_x_count: 7; bars_y_size and bars_y_count when the y bars differ).' };
  const barsY = barsOption(o, "y");
  if (!barsY && (o?.bars_y_size !== undefined || o?.bars_y_count !== undefined)) return { refused: "Give both a valid bars_y_size and bars_y_count or omit both to match the x bars." };
  const assumePlate = o?.base_plate_x_in === undefined && o?.base_plate_y_in === undefined;
  const plateX = assumePlate ? columnXIn + 4 : num(o, "base_plate_x_in");
  const plateY = assumePlate ? columnYIn + 4 : num(o, "base_plate_y_in");
  if (found.column.steel && (plateX === undefined || plateY === undefined)) return { refused: "Give positive base_plate_x_in and base_plate_y_in together." };
  const parsed = spreadFootingInputSchema.safeParse({
    mark: found.label,
    width_x_ft: found.widthXFt,
    width_y_ft: found.widthYFt,
    thickness_in: found.thicknessIn,
    column_x_in: columnXIn,
    column_y_in: columnYIn,
    column_type: found.column.steel ? "steel_base_plate" : "concrete",
    ...(found.column.steel ? { base_plate_x_in: plateX, base_plate_y_in: plateY } : {}),
    dead_kip: loadsOpt ? loadsOpt.a : found.deadKip,
    live_kip: loadsOpt ? loadsOpt.b : found.liveKip,
    allowable_bearing_psf: allowable,
    fc_psi: o?.fc_psi,
    fy_psi: o?.fy_psi,
    soil_depth_ft: o?.soil_depth_ft,
    bars_x: barsX,
    ...(barsY ? { bars_y: barsY } : {}),
  });
  if (!parsed.success) return { refused: `${found.label} can't be checked: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` };
  const i = parsed.data;
  const r = spreadFooting(i);
  const worst = r.checks.reduce((a, b) => (b.utilisation > a.utilisation ? b : a));
  const typed = (key: string, label: string, unit: string, value: number, basis: string): CalcSheetInput => ({ key, label, unit, bind: { from: "typed", value }, basis });
  const inputs: CalcSheetInput[] = [
    typed("width_x", "Footing size, x", "ft", i.width_x_ft, `${found.label} plan size (model)`),
    typed("width_y", "Footing size, y", "ft", i.width_y_ft, `${found.label} plan size (model)`),
    typed("thickness", "Footing thickness", "in", i.thickness_in, found.thicknessBasis),
    ...(["x", "y"] as const).map((d) => {
      const fromModel = d === "x" ? found.column.xIn : found.column.yIn;
      const basis = columnOpt ? `sheet option (${found.column.label} is ${fmt(fromModel, 0)} in. in the model)` : `${found.column.label} (model)`;
      const plate = d === "x" && found.column.steel && plateX !== undefined && plateY !== undefined ? `, steel on a ${fmt(plateX, 0)} x ${fmt(plateY, 0)} in. base plate${assumePlate ? " (assumed: column + 4 in.)" : ""}` : "";
      return typed(`column_${d}`, `Column size, ${d}`, "in", d === "x" ? i.column_x_in : i.column_y_in, basis + plate);
    }),
    typed("dead", "Service dead load", "kip", i.dead_kip, loadsOpt ? `sheet option (the gravity load path gives ${fmt(found.deadKip, 2)} kip)` : `gravity load path: member self weight, deck superimposed dead and fixed equipment${gaps.length ? " (INCOMPLETE, see the result)" : ""}`),
    typed("live", "Service live load", "kip", i.live_kip, loadsOpt ? `sheet option (the gravity load path gives ${fmt(found.liveKip, 2)} kip)` : "gravity load path: live by occupancy, unreduced"),
    typed("pu", "Factored load Pu", "kip", round(r.pu / 1000, 2), `max(1.4D, 1.2D + 1.6L): ${r.puBasis}`),
    typed("allowable", "Allowable soil pressure", "psf", i.allowable_bearing_psf, "sheet option (geotechnical report)"),
    typed("q", "Service soil pressure", "psf", round(r.bearingPressurePsf, 0), "with footing and soil weight"),
    typed("max_utilisation", "Largest demand ÷ capacity", "1", round(worst.utilisation, 3), `governs: ${worst.label}`),
  ];
  const clauseOf = (c: (typeof r.checks)[number]) => c.cite.map((x) => x.clause).join(", ");
  const citations: CalcSheetCitation[] = [
    { section: "ACI 318-19 Chapters 13 and 22", edition: "2019", note: `f'c ${fmt(i.fc_psi, 0)} psi, fy ${fmt(i.fy_psi / 1000, 0)} ksi, ${i.bars_x.count} ${i.bars_x.size} x / ${(i.bars_y ?? i.bars_x).count} ${(i.bars_y ?? i.bars_x).size} y bottom bars, ${fmt(i.cover_in, 1)} in. cover (sheet options)` },
    { section: "Not checked", note: "eccentric load, uplift, top mat, dowels (16.3), hooks, seismic detailing. A licensed engineer must review this check." },
  ];
  return {
    template: SPREAD_FOOTING_SHEET_ID,
    title: `Spread footing ${found.label}`,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations,
    sections: [
      {
        title: "ACI 318-19 checks",
        headers: ["Check", "Demand vs capacity", "D/C", "", "Clause"],
        // Sheet fonts carry no φ: spell it out on paper.
        rows: r.checks.map((c) => [c.label, c.words.replace(/φ/g, "phi "), fmt(c.utilisation, 2), passes(c) ? "OK" : "NG", clauseOf(c)]),
      },
    ],
    // A pass on loads that never arrived is the dangerous answer: say so instead.
    result: {
      key: "max_utilisation",
      label: gaps.length
        ? `Largest D/C on incomplete loads, NOT A PASS: ${gaps.join("; ")}. Give dead_kip and live_kip, or complete the load path`
        : r.passes
          ? "Largest D/C (all checks pass)"
          : "Largest D/C (a check FAILS)",
    },
  };
}

export const SPREAD_FOOTING_SHEET: CalcSheetTemplateRow = {
  id: SPREAD_FOOTING_SHEET_ID,
  label: "Spread footing (ACI 318-19)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => spreadFootingSheetSpec(model, request),
};

const FRAME_KINDS = new Set(["level", "column", "beam", "slab", "component", "part", "part_type", "element_type"]);

/**
 * A block about a footing (a calculation sheet, a field block reading its
 * gravity load) depends on the whole frame the load path walks, not only on
 * the footing: a heavier deck two levels up changes its load.
 */
export const FOOTING_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: "struct.footing_load_path",
  collect(elements, id, out) {
    const el = elements[id];
    if (el?.kind !== "component" || !(el.category === "footing" || el.classId === "struct.footing_pad")) return false;
    out.add(el.id);
    for (const other of recordsOfKinds(elements, [...FRAME_KINDS])) out.add(other.id);
    return true;
  },
};
