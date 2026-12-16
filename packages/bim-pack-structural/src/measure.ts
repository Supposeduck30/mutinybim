import { columnVerticalSpan, elementsOfKind, QTO_MASS_PER_LENGTH_KEY, QTO_UNIT_MASS_KEY, type BimElement, type MeasureDef, type MeasureRuleDef } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";
import { to } from "@permitzip/bim-units";
import { precastSectionOf } from "./bodies";
import { STANDARD_GRAVITY, STRUCT_KEYS } from "./frame";
import { sectionById } from "./sections";

/**
 * The Structural add-on's measure rules (`kernel.measure_rule`): what a
 * member's section and a footing's thickness add to the takeoff. The kernel's
 * own beam rule measures a plain beam as width × depth; these rules, chosen
 * by class before it, measure a sectioned member by its section.
 *
 * - Steel beams and columns: volume = AISC area × length, weight = section
 *   weight × length.
 * - Precast beams and columns: volume = catalogue profile area × length (the
 *   same outline the 3D body extrudes), weight = volume × the row's unit weight.
 * - Pad footings: volume = width × depth × thickness.
 *
 * A type's own `qto.mass_per_length` / `qto.unit_mass` still wins for weight.
 * Values are SI (m, m², m³, ea, kg), as every measure rule's are.
 */

type Elements = Readonly<Record<string, BimElement>>;
type Beam = Extract<BimElement, { kind: "beam" }>;

const MM_PER_M = 1000;
const MM2_PER_M2 = 1e6;
const DEFAULT_FOOTING_THICKNESS_MM = 18 * 25.4;

const COUNT: MeasureDef = { key: "qto.count", kind: "count", unit: "ea", from: "one per element", label: "Count" };
const VOLUME_SECTION: MeasureDef = { key: "qto.volume", kind: "volume", unit: "m3", from: "section area × centreline length", label: "Volume" };
const MASS_SECTION: MeasureDef = { key: "qto.mass", kind: "mass", unit: "kg", from: `section weight × length (or the type's ${QTO_MASS_PER_LENGTH_KEY})`, label: "Weight" };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A beam's centreline length, m: its plan length with the rise between its end offsets. */
function beamLengthM(el: Beam): number {
  const p = el.placement?.kind === "line" ? el.placement : null;
  const rise = (p?.endOffsetMm ?? 0) - (p?.startOffsetMm ?? 0);
  return Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y, rise) / MM_PER_M;
}

function sectionName(elements: Elements, el: BimElement): string | null {
  const v = elementTypeValue(elements, el, STRUCT_KEYS.section);
  if (typeof v === "string" && v.trim()) return v.trim();
  if (el.kind === "beam" && el.sectionName.trim()) return el.sectionName.trim();
  return null;
}

/** Section area (m²) and weight (kg per m) of a member's catalogue section, steel or precast; null when it names none. */
function sectionAreaAndMass(elements: Elements, el: BimElement): { readonly areaM2: number; readonly kgPerM: number } | null {
  const precast = precastSectionOf(elements, el);
  if (precast) return { areaM2: to(precast.area, "m2"), kgPerM: to(precast.area, "m2") * to(precast.density, "kg/m3") };
  const name = sectionName(elements, el);
  const steel = name ? sectionById(name) : null;
  if (steel) return { areaM2: to(steel.area, "m2"), kgPerM: to(steel.weight, "N/m") / STANDARD_GRAVITY };
  return null;
}

function withMass(out: Record<string, number>, elements: Elements, el: BimElement, lengthM: number, kgPerM: number | null): void {
  const perLength = num(elementTypeValue(elements, el, QTO_MASS_PER_LENGTH_KEY));
  if (perLength !== null) out["qto.mass"] = perLength * lengthM;
  else if (kgPerM !== null) out["qto.mass"] = kgPerM * lengthM;
}

export const SECTIONED_BEAM_MEASURE_RULE: MeasureRuleDef = {
  id: "struct.beam_section",
  label: "Steel and precast beams",
  classes: ["struct.beam_steel", "struct.beam_precast"],
  measures: [{ key: "qto.length", kind: "length", unit: "m", from: "centreline length", label: "Length", primary: true }, COUNT, VOLUME_SECTION, MASS_SECTION],
  measure(el, elements) {
    if (el.kind !== "beam") return {};
    const length = beamLengthM(el);
    const out: Record<string, number> = { "qto.length": length, "qto.count": 1 };
    const sec = sectionAreaAndMass(elements, el);
    if (sec) out["qto.volume"] = sec.areaM2 * length;
    withMass(out, elements, el, length, sec?.kgPerM ?? null);
    return out;
  },
};

export const SECTIONED_COLUMN_MEASURE_RULE: MeasureRuleDef = {
  id: "struct.column_section",
  label: "Steel and precast columns",
  classes: ["struct.column_steel", "struct.column_precast"],
  measures: [{ ...COUNT, primary: true }, { key: "qto.length", kind: "length", unit: "m", from: "column height (base offset to top constraint or height)", label: "Length" }, { ...VOLUME_SECTION, from: "section area × height (width × depth when it names no section)" }, MASS_SECTION],
  reads(_el, elements) {
    return elementsOfKind(elements, "level").map((l) => l.id);
  },
  measure(el, elements) {
    if (el.kind !== "column") return {};
    const lvl = el.placement?.levelId ? elements[el.placement.levelId] : undefined;
    const span = columnVerticalSpan(elements, el, lvl?.kind === "level" ? lvl.elevationMm : 0);
    const length = span.heightMm / MM_PER_M;
    const out: Record<string, number> = { "qto.count": 1, "qto.length": length };
    const sec = sectionAreaAndMass(elements, el);
    const areaM2 = sec?.areaM2 ?? (el.size.x > 0 && el.size.y > 0 ? (el.size.x * el.size.y) / MM2_PER_M2 : null);
    if (areaM2 !== null && length > 0) out["qto.volume"] = areaM2 * length;
    const unit = num(elementTypeValue(elements, el, QTO_UNIT_MASS_KEY));
    if (unit !== null) out["qto.mass"] = unit;
    else withMass(out, elements, el, length, sec?.kgPerM ?? null);
    return out;
  },
};

export const PAD_FOOTING_MEASURE_RULE: MeasureRuleDef = {
  id: "struct.pad_footing",
  label: "Pad footings",
  classes: ["struct.footing_pad"],
  measures: [
    { ...COUNT, primary: true },
    { key: "qto.area", kind: "area", unit: "m2", from: "plan footprint", label: "Footprint" },
    { key: "qto.volume", kind: "volume", unit: "m3", from: `width × depth × thickness (struct.footing_thickness_mm, else 18 in.)`, label: "Volume" },
    { key: "qto.mass", kind: "mass", unit: "kg", from: `count × the type's unit weight (${QTO_UNIT_MASS_KEY})`, label: "Weight" },
  ],
  measure(el, elements) {
    if (el.kind !== "component") return {};
    const areaM2 = (Math.abs(el.size.x) * Math.abs(el.size.y)) / MM2_PER_M2;
    const raw = num(elementTypeValue(elements, el, "struct.footing_thickness_mm"));
    const thicknessMm = raw !== null && raw > 0 ? raw : DEFAULT_FOOTING_THICKNESS_MM;
    const out: Record<string, number> = { "qto.count": 1, "qto.area": areaM2, "qto.volume": (areaM2 * thicknessMm) / MM_PER_M };
    const unit = num(elementTypeValue(elements, el, QTO_UNIT_MASS_KEY));
    if (unit !== null) out["qto.mass"] = unit;
    return out;
  },
};

export const STRUCTURAL_MEASURE_RULES: readonly MeasureRuleDef[] = [SECTIONED_BEAM_MEASURE_RULE, SECTIONED_COLUMN_MEASURE_RULE, PAD_FOOTING_MEASURE_RULE];
