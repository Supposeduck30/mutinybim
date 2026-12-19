import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";

/**
 * `struct.asce7_wind`: ASCE 7-22 wind pressures for components and cladding
 * of a building with a mean roof height up to 60 ft and a low-slope roof
 * (θ ≤ 7°), and the net uplift on one roof member:
 *
 * - velocity pressure qh (and qz at another height) from Chapter 26:
 *   qz = 0.00256 Kz Kzt Ke V² (Eq. 26.10-1; the 2022 edition moved Kd out
 *   of qz and into the pressure equations), Kz from Table 26.10-1 with
 *   straight-line interpolation between the tabulated heights;
 * - GCp by zone from Fig. 30.3-2A (roof zones 1', 1, 2, 3) and Fig. 30.3-1
 *   (wall zones 4, 5) as a function of the effective wind area, linear in
 *   log A between the figure's break points; GCpi from Table 26.13-1 by
 *   enclosure; p = qh Kd [(GCp) − (GCpi)] (Eq. 30.3-1), never under the
 *   16 psf minimum of 30.2.2;
 * - zone sizes: the wall corner width a, and the roof perimeter (0.6h) and
 *   corner (0.2h by 0.6h) zones of the low-slope roof figure;
 * - for a roof member with a dead load: the net pressure at 0.9D + 1.0W
 *   (2.3.1, strength) and 0.6D + 0.6W (2.4.1, allowable stress), and the
 *   tie force per support when the wind lifts more than the dead load holds.
 *
 * The coefficient tables were transcribed without the printed standard at
 * hand: every table here is `verified: false` (the convention of the precast
 * catalogue and the live-load rates), and every run says so. Clause numbers
 * name ASCE 7-22 sections in our own words; no code text is reproduced.
 */

export const ASCE7_WIND_CALC_ID = "struct.asce7_wind";
export const ASCE7_WIND_CALC_VERSION = "1.0.0";

type Output = CalcOutput<Asce7WindResult | null>;
type Value = Output["values"][number];
type Step = Output["steps"][number];
type Issue = Output["issues"][number];
type Citation = Value["cite"][number];

/** Where a coefficient table came from and whether anyone has checked it against the printed standard. */
export interface WindTableSource {
  readonly code: "ASCE 7";
  readonly edition: "2022";
  readonly clause: string;
  readonly verified: boolean;
  readonly note: string;
}

const UNVERIFIED_NOTE = "Transcribed by hand without the printed ASCE 7-22 at hand; not yet checked value by value against the published table or figure.";

export const WIND_TABLE_SOURCES = Object.freeze({
  kz: { code: "ASCE 7", edition: "2022", clause: "Table 26.10-1", verified: false, note: `${UNVERIFIED_NOTE} Exposure C at 40 and 50 ft (1.04, 1.09) agrees with an engineer's worked case (Kz 1.08 at 48 ft).` },
  gcpi: { code: "ASCE 7", edition: "2022", clause: "Table 26.13-1", verified: false, note: UNVERIFIED_NOTE },
  roofGcp: { code: "ASCE 7", edition: "2022", clause: "Fig. 30.3-2A", verified: false, note: UNVERIFIED_NOTE },
  wallGcp: { code: "ASCE 7", edition: "2022", clause: "Fig. 30.3-1", verified: false, note: `${UNVERIFIED_NOTE} Includes the figure's note reducing wall GCp by 10% when the roof slope is 10° or less.` },
} satisfies Record<string, WindTableSource>);

/** Unverified tables in words, for the issue every run carries. */
export const UNVERIFIED_TABLES_NOTICE =
  "The ASCE 7-22 coefficients this calc uses (Kz Table 26.10-1, GCpi Table 26.13-1, GCp Figs. 30.3-1 and 30.3-2A) are marked verified: false: they were transcribed without the printed standard at hand. Check each value against the published table before relying on the result; give kz_override to use a Kz read from the table.";

/** Said on every run. */
export const WIND_REVIEW_NOTICE =
  "A licensed engineer has not reviewed this wind load calculation. Do not use it for a permit or for construction until one has.";

// ---- Table 26.10-1: Kz by height (ft) and exposure. Below 15 ft, Kz is the 15 ft value. ----

export type WindExposure = "B" | "C" | "D";
export const KZ_HEIGHTS_FT: readonly number[] = Object.freeze([15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 120, 140, 160, 180, 200, 250, 300, 350, 400, 450, 500]);
export const KZ_TABLE: Readonly<Record<WindExposure, readonly number[]>> = Object.freeze({
  B: Object.freeze([0.57, 0.62, 0.66, 0.7, 0.76, 0.81, 0.85, 0.89, 0.93, 0.96, 0.99, 1.04, 1.09, 1.13, 1.17, 1.2, 1.28, 1.35, 1.41, 1.47, 1.52, 1.56]),
  C: Object.freeze([0.85, 0.9, 0.94, 0.98, 1.04, 1.09, 1.13, 1.17, 1.21, 1.24, 1.26, 1.31, 1.36, 1.39, 1.43, 1.46, 1.53, 1.59, 1.64, 1.69, 1.73, 1.77]),
  D: Object.freeze([1.03, 1.08, 1.12, 1.16, 1.22, 1.27, 1.31, 1.34, 1.38, 1.4, 1.43, 1.48, 1.52, 1.55, 1.58, 1.61, 1.68, 1.73, 1.78, 1.82, 1.86, 1.89]),
});

/** Kz at a height by straight-line interpolation between the tabulated heights (Table 26.10-1, note on intermediate heights). */
export function kzAt(exposure: WindExposure, zFt: number): number {
  const ks = KZ_TABLE[exposure];
  const hs = KZ_HEIGHTS_FT;
  if (zFt <= hs[0]!) return ks[0]!;
  if (zFt >= hs[hs.length - 1]!) return ks[ks.length - 1]!;
  const i = hs.findIndex((h) => h >= zFt);
  const h0 = hs[i - 1]!;
  const h1 = hs[i]!;
  const k0 = ks[i - 1]!;
  const k1 = ks[i]!;
  return k0 + ((zFt - h0) / (h1 - h0)) * (k1 - k0);
}

/** Eq. 26.10-1 (2022): qz = 0.00256 Kz Kzt Ke V², psf with V in mph. Kd is not in it. */
export const velocityPressurePsf = (kz: number, kzt: number, ke: number, vMph: number): number => 0.00256 * kz * kzt * ke * vMph * vMph;

// ---- Table 26.13-1: internal pressure coefficient by enclosure (±). ----

export const ENCLOSURES = ["enclosed", "partially_enclosed", "partially_open", "open"] as const;
export type WindEnclosure = (typeof ENCLOSURES)[number];
export const GCPI: Readonly<Record<WindEnclosure, number>> = Object.freeze({ enclosed: 0.18, partially_enclosed: 0.55, partially_open: 0.18, open: 0 });

// ---- GCp curves: [effective wind area ft², GCp] break points, linear in log10(A), flat outside. ----

type Curve = readonly (readonly [number, number])[];
export const ROOF_ZONES = ["1'", "1", "2", "3"] as const;
export type RoofZone = (typeof ROOF_ZONES)[number];
export const WALL_ZONES = ["4", "5"] as const;
export type WallZone = (typeof WALL_ZONES)[number];

/** Fig. 30.3-2A, gable or flat roofs θ ≤ 7°, h ≤ 60 ft. */
export const ROOF_GCP: { readonly positive: Curve; readonly negative: Readonly<Record<RoofZone, Curve>> } = Object.freeze({
  positive: [[10, 0.3], [100, 0.2]],
  negative: { "1'": [[100, -0.9], [1000, -0.4]], "1": [[10, -1.7], [500, -1.0]], "2": [[10, -2.3], [500, -1.4]], "3": [[10, -3.2], [500, -1.4]] },
});

/** Fig. 30.3-1, walls, h ≤ 60 ft (before the 10% reduction for roofs θ ≤ 10°). */
export const WALL_GCP: { readonly positive: Curve; readonly negative: Readonly<Record<WallZone, Curve>> } = Object.freeze({
  positive: [[10, 1.0], [500, 0.7]],
  negative: { "4": [[10, -1.1], [500, -0.8]], "5": [[10, -1.4], [500, -0.8]] },
});

/** GCp at an effective wind area: flat below the first and above the last break point, linear in log10(A) between. */
export function gcpAt(curve: Curve, areaFt2: number): number {
  const first = curve[0]!;
  const last = curve[curve.length - 1]!;
  if (areaFt2 <= first[0]) return first[1];
  if (areaFt2 >= last[0]) return last[1];
  const i = curve.findIndex(([a]) => a >= areaFt2);
  const [a0, g0] = curve[i - 1]!;
  const [a1, g1] = curve[i]!;
  return g0 + ((Math.log10(areaFt2) - Math.log10(a0)) / (Math.log10(a1) - Math.log10(a0))) * (g1 - g0);
}

/** The 2022 edition's minimum net C&C pressure, either direction (30.2.2). */
export const MIN_CC_PRESSURE_PSF = 16;

/** Wall corner zone width a: 10% of the least horizontal dimension or 0.4h, whichever is smaller, but not less than 4% of it or 3 ft. */
export function zoneWidthA(leastHorizontalFt: number, hFt: number): number {
  return Math.max(Math.min(0.1 * leastHorizontalFt, 0.4 * hFt), 0.04 * leastHorizontalFt, 3);
}

/** Section 26.2: span × an effective width that need not be less than a third of the span. */
export const effectiveWindAreaFt2 = (spanFt: number, widthFt: number): number => spanFt * Math.max(widthFt, spanFt / 3);

// ---- Inputs ----

export const asce7WindInputSchema = z
  .object({
    /** A name for the steps ("DT roof"). */
    mark: z.string().trim().min(1).max(80).optional(),
    /** Basic wind speed V (ultimate, from the Risk Category map or the ASCE Hazard Tool), mph. */
    wind_speed_mph: z.number().finite().min(85).max(300),
    exposure: z.enum(["B", "C", "D"]),
    /** Mean roof height h. Chapter 30 Part 1 covers h ≤ 60 ft. */
    mean_roof_height_ft: z.number().finite().positive().max(60, "Chapter 30 Part 1 covers a mean roof height of 60 ft or less; taller buildings use Part 3"),
    /** The roof slope: this calc reads the low-slope roof figure (30.3-2A, θ ≤ 7°). */
    roof_slope_deg: z.number().finite().min(0).max(7, "Fig. 30.3-2A covers roof slopes of 7° or less").default(0),
    /** Topographic factor Kzt (26.8); 1.0 without an escarpment or hill. */
    kzt: z.number().finite().min(1).max(5).default(1),
    /** Ground elevation factor Ke (Table 26.9-1); 1.0 is always allowed. */
    ke: z.number().finite().min(0.5).max(1.05).default(1),
    /** Directionality factor Kd (Table 26.6-1); 0.85 for buildings' C&C. */
    kd: z.number().finite().min(0.5).max(1).default(0.85),
    /** Kz at h read from the published Table 26.10-1, used instead of the transcribed table. */
    kz_override: z.number().finite().min(0.3).max(2.5).optional(),
    /** Another height to report qz at (a wall at a level, a parapet). */
    z_ft: z.number().finite().min(0).max(500).optional(),
    enclosure: z.enum(ENCLOSURES).default("enclosed"),
    /** The building's least horizontal dimension, for the wall corner zone width a. */
    least_horizontal_dimension_ft: z.number().finite().positive().max(5000).optional(),
    /** The roof member: span and width. Its effective wind area is span × max(width, span/3) (26.2). */
    span_ft: z.number().finite().positive().max(500).optional(),
    width_ft: z.number().finite().positive().max(100).optional(),
    /** Roof effective wind area when no member is given; 10 ft² (the largest GCp) when neither is. */
    roof_effective_area_ft2: z.number().finite().positive().max(100_000).optional(),
    /** Wall effective wind area; 10 ft² (the largest GCp) by default. */
    wall_effective_area_ft2: z.number().finite().positive().max(100_000).default(10),
    /** Dead load on the member that resists uplift (self weight, topping, superimposed dead), psf over its width. */
    dead_load_psf: z.number().finite().min(0).max(1000).optional(),
    /** The roof zone the member is in; the worst zone it crosses governs. */
    zone: z.enum(ROOF_ZONES).default("3"),
    /** Supports sharing the member's uplift equally (two for a member bearing at each end). */
    supports: z.number().int().min(1).max(100).default(2),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.span_ft === undefined) !== (v.width_ft === undefined)) ctx.addIssue({ code: "custom", message: "Give the member's span_ft and width_ft together.", path: ["span_ft"] });
    if (v.span_ft !== undefined && v.roof_effective_area_ft2 !== undefined) ctx.addIssue({ code: "custom", message: "Give either the member (span_ft, width_ft) or roof_effective_area_ft2, not both: the member sets its own effective wind area.", path: ["roof_effective_area_ft2"] });
    if (v.dead_load_psf !== undefined && v.span_ft === undefined) ctx.addIssue({ code: "custom", message: "The uplift check needs the member: give span_ft and width_ft with dead_load_psf.", path: ["dead_load_psf"] });
  });
export type Asce7WindInput = z.input<typeof asce7WindInputSchema>;
type Parsed = z.output<typeof asce7WindInputSchema>;

/** The worked case: the top deck of an open precast parking structure, a 12 ft × 64 ft double tee. */
export const ASCE7_WIND_EXAMPLE: Asce7WindInput = {
  mark: "Top deck 12DT",
  wind_speed_mph: 170,
  exposure: "C",
  mean_roof_height_ft: 48,
  kzt: 1,
  ke: 1,
  kd: 0.85,
  enclosure: "open",
  least_horizontal_dimension_ft: 180,
  span_ft: 64,
  width_ft: 12,
  dead_load_psf: 88,
  zone: "3",
  supports: 2,
};

// ---- Result ----

export interface ZonePressure {
  readonly zone: string;
  /** External pressure coefficients at the effective wind area: suction (negative) and pressure (positive). */
  readonly gcpNegative: number;
  readonly gcpPositive: number;
  /** Net design pressure, psf, + toward the surface; the 16 psf minimum applied. */
  readonly pNegativePsf: number;
  readonly pPositivePsf: number;
  /** Whether the 16 psf minimum governed each direction. */
  readonly minimumNegative: boolean;
  readonly minimumPositive: boolean;
}

export interface UpliftCombination {
  /** Net pressure on the member, psf, + down (dead load wins), − up (net uplift). */
  readonly netPsf: number;
  readonly upliftPsf: number;
  /** Total net uplift on the member, lbf, and per support. */
  readonly upliftLbf: number;
  readonly tiePerSupportLbf: number;
}

export interface Asce7WindResult {
  readonly mark: string;
  readonly exposure: WindExposure;
  readonly enclosure: WindEnclosure;
  readonly hFt: number;
  readonly kz: number;
  readonly kzBasis: "table" | "override";
  readonly kzt: number;
  readonly ke: number;
  readonly kd: number;
  readonly qhPsf: number;
  readonly qz: { readonly zFt: number; readonly kz: number; readonly qzPsf: number } | null;
  readonly gcpi: number;
  readonly roofAreaFt2: number;
  readonly roofAreaBasis: "member" | "given" | "default";
  readonly wallAreaFt2: number;
  readonly wallReduction: number;
  readonly zones: {
    readonly a: number | null;
    readonly roofPerimeterWidthFt: number;
    readonly roofCornerLengthFt: number;
    readonly roofCornerWidthFt: number;
  };
  readonly roof: readonly ZonePressure[];
  readonly walls: readonly ZonePressure[];
  readonly uplift: {
    readonly zone: RoofZone;
    readonly spanFt: number;
    readonly widthFt: number;
    readonly tributaryAreaFt2: number;
    readonly deadPsf: number;
    readonly windPsf: number;
    readonly supports: number;
    readonly strength: UpliftCombination;
    readonly asd: UpliftCombination;
  } | null;
  readonly tables: typeof WIND_TABLE_SOURCES;
}

function zonePressure(zone: string, gNeg: number, gPos: number, qhKd: number, gcpi: number): ZonePressure {
  // Suction pairs with internal pressure (+GCpi), pressure with internal suction (−GCpi): the worse sign each way.
  const rawNeg = qhKd * (gNeg - gcpi);
  const rawPos = qhKd * (gPos + gcpi);
  return {
    zone,
    gcpNegative: gNeg,
    gcpPositive: gPos,
    pNegativePsf: Math.min(rawNeg, -MIN_CC_PRESSURE_PSF),
    pPositivePsf: Math.max(rawPos, MIN_CC_PRESSURE_PSF),
    minimumNegative: rawNeg > -MIN_CC_PRESSURE_PSF,
    minimumPositive: rawPos < MIN_CC_PRESSURE_PSF,
  };
}

function combination(deadFactor: number, windFactor: number, deadPsf: number, windPsf: number, areaFt2: number, supports: number): UpliftCombination {
  const netPsf = deadFactor * deadPsf + windFactor * windPsf;
  const upliftPsf = Math.max(0, -netPsf);
  const upliftLbf = upliftPsf * areaFt2;
  return { netPsf, upliftPsf, upliftLbf, tiePerSupportLbf: upliftLbf / supports };
}

/** The calculation on parsed inputs. */
export function asce7Wind(i: Parsed): Asce7WindResult {
  const h = i.mean_roof_height_ft;
  const kz = i.kz_override ?? kzAt(i.exposure, h);
  const qh = velocityPressurePsf(kz, i.kzt, i.ke, i.wind_speed_mph);
  const qz = i.z_ft === undefined ? null : (() => {
    const kzz = kzAt(i.exposure, i.z_ft);
    return { zFt: i.z_ft, kz: kzz, qzPsf: velocityPressurePsf(kzz, i.kzt, i.ke, i.wind_speed_mph) };
  })();
  const gcpi = GCPI[i.enclosure];
  const roofAreaBasis = i.span_ft !== undefined ? "member" : i.roof_effective_area_ft2 !== undefined ? "given" : "default";
  const roofArea = i.span_ft !== undefined && i.width_ft !== undefined ? effectiveWindAreaFt2(i.span_ft, i.width_ft) : (i.roof_effective_area_ft2 ?? 10);
  const wallArea = i.wall_effective_area_ft2;
  const qhKd = qh * i.kd;
  const roofPos = gcpAt(ROOF_GCP.positive, roofArea);
  const roof = ROOF_ZONES.map((zone) => zonePressure(zone, gcpAt(ROOF_GCP.negative[zone], roofArea), roofPos, qhKd, gcpi));
  // Fig. 30.3-1 note: wall GCp reduced by 10% when θ ≤ 10° (always so here: this calc covers θ ≤ 7°).
  const wallReduction = i.roof_slope_deg <= 10 ? 0.9 : 1;
  const wallPos = gcpAt(WALL_GCP.positive, wallArea) * wallReduction;
  const walls = WALL_ZONES.map((zone) => zonePressure(zone, gcpAt(WALL_GCP.negative[zone], wallArea) * wallReduction, wallPos, qhKd, gcpi));
  let uplift: Asce7WindResult["uplift"] = null;
  if (i.dead_load_psf !== undefined && i.span_ft !== undefined && i.width_ft !== undefined) {
    const zp = roof.find((r) => r.zone === i.zone)!;
    const area = i.span_ft * i.width_ft;
    uplift = {
      zone: i.zone,
      spanFt: i.span_ft,
      widthFt: i.width_ft,
      tributaryAreaFt2: area,
      deadPsf: i.dead_load_psf,
      windPsf: zp.pNegativePsf,
      supports: i.supports,
      strength: combination(0.9, 1.0, i.dead_load_psf, zp.pNegativePsf, area, i.supports),
      asd: combination(0.6, 0.6, i.dead_load_psf, zp.pNegativePsf, area, i.supports),
    };
  }
  return {
    mark: i.mark ?? "Roof",
    exposure: i.exposure,
    enclosure: i.enclosure,
    hFt: h,
    kz,
    kzBasis: i.kz_override !== undefined ? "override" : "table",
    kzt: i.kzt,
    ke: i.ke,
    kd: i.kd,
    qhPsf: qh,
    qz,
    gcpi,
    roofAreaFt2: roofArea,
    roofAreaBasis,
    wallAreaFt2: wallArea,
    wallReduction,
    zones: {
      a: i.least_horizontal_dimension_ft === undefined ? null : zoneWidthA(i.least_horizontal_dimension_ft, h),
      roofPerimeterWidthFt: 0.6 * h,
      roofCornerLengthFt: 0.6 * h,
      roofCornerWidthFt: 0.2 * h,
    },
    roof,
    walls,
    uplift,
    tables: WIND_TABLE_SOURCES,
  };
}

// ---- Citations ----

function asce(clause: string, detail: string, source?: WindTableSource): Citation {
  const tail = source && !source.verified ? " (transcription unverified)" : "";
  return { source: "code", code: "ASCE 7", edition: "2022", clause, detail: `${detail}${tail}`, text: `ASCE 7-22 ${clause}, ${detail}${tail}` };
}

export const WIND_CITES = {
  qz: asce("26.10.1, Eq. 26.10-1", "velocity pressure qz = 0.00256 Kz Kzt Ke V² (Kd applies in the pressure equation)"),
  kz: asce("Table 26.10-1", "velocity pressure exposure coefficient, interpolated between tabulated heights", WIND_TABLE_SOURCES.kz),
  kzt: asce("26.8", "topographic factor Kzt (an input)"),
  ke: asce("26.9, Table 26.9-1", "ground elevation factor Ke (an input)"),
  kd: asce("26.6, Table 26.6-1", "wind directionality factor Kd (an input)"),
  exposure: asce("26.7", "exposure category (an input)"),
  gcpi: asce("26.13, Table 26.13-1", "internal pressure coefficient by enclosure classification", WIND_TABLE_SOURCES.gcpi),
  area: asce("26.2", "effective wind area: span × effective width of at least one third of the span"),
  pressure: asce("30.3.2, Eq. 30.3-1", "C&C design pressure p = qh Kd [(GCp) − (GCpi)], h ≤ 60 ft"),
  roof: asce("Fig. 30.3-2A", "roof GCp zones 1', 1, 2, 3, θ ≤ 7°, log-linear in effective wind area", WIND_TABLE_SOURCES.roofGcp),
  wall: asce("Fig. 30.3-1", "wall GCp zones 4, 5, log-linear in effective wind area, 10% less when θ ≤ 10°", WIND_TABLE_SOURCES.wallGcp),
  minimum: asce("30.2.2", "minimum C&C design pressure of 16 psf in either direction"),
  zoneA: asce("Fig. 30.3-1 notes", "a = least of 10% of the least horizontal dimension and 0.4h, at least 4% of it and 3 ft"),
  strength: asce("2.3.1", "strength combination 0.9D + 1.0W"),
  asd: asce("2.4.1", "allowable stress combination 0.6D + 0.6W"),
  member: {
    source: "design_criteria",
    code: "Calc inputs",
    edition: null,
    clause: "member span, width and supports",
    detail: "the roof member as given: tributary area = span × width, shared equally by its supports",
    text: "Roof member span, width and supports as given (inputs); tributary area = span × width",
  } satisfies Citation,
  dead: {
    source: "design_criteria",
    code: "Calc inputs",
    edition: null,
    clause: "dead load resisting uplift",
    detail: "the member's dead load as given: self weight, topping and superimposed dead that are always present",
    text: "Dead load resisting uplift as given (an input)",
  } satisfies Citation,
} as const;

// ---- The calc point form ----

const round = (v: number, places: number): number => Math.round(v * 10 ** places) / 10 ** places;
const fmt = (v: number, places = 2): string => v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
const zoneKey = (zone: string) => zone.replace("'", "p");
const minimum = (governs: boolean) => (governs ? " (16 psf minimum governs)" : "");

export function runAsce7Wind(i: Parsed): Output {
  const r = asce7Wind(i);
  const v = (key: string, label: string, value: Value["value"], unit: Value["unit"], cite: Value["cite"]): Value => ({ key, label, value, unit, cite });
  const qCite = [WIND_CITES.qz, WIND_CITES.kz, WIND_CITES.kzt, WIND_CITES.ke, WIND_CITES.exposure];
  const roofCite = [WIND_CITES.pressure, WIND_CITES.roof, WIND_CITES.gcpi, WIND_CITES.kd, WIND_CITES.area, WIND_CITES.minimum];
  const wallCite = [WIND_CITES.pressure, WIND_CITES.wall, WIND_CITES.gcpi, WIND_CITES.kd, WIND_CITES.minimum];
  const kzCite = r.kzBasis === "override" ? [asce("Table 26.10-1", "Kz at h as given (kz_override)")] : [WIND_CITES.kz];
  const values: Value[] = [
    v("kz", "Kz at h", round(r.kz, 3), "1", kzCite),
    v("kzt", "Kzt", r.kzt, "1", [WIND_CITES.kzt]),
    v("ke", "Ke", r.ke, "1", [WIND_CITES.ke]),
    v("kd", "Kd", r.kd, "1", [WIND_CITES.kd]),
    v("qh", "Velocity pressure qh at h", round(r.qhPsf, 2), "psf", qCite),
  ];
  if (r.qz) values.push(v("kz_z", `Kz at ${fmt(r.qz.zFt, 1)} ft`, round(r.qz.kz, 3), "1", [WIND_CITES.kz]), v("qz", `Velocity pressure qz at ${fmt(r.qz.zFt, 1)} ft`, round(r.qz.qzPsf, 2), "psf", qCite));
  values.push(
    v("gcpi", "Internal pressure coefficient ±GCpi", r.gcpi, "1", [WIND_CITES.gcpi]),
    v("roof_effective_area", "Roof effective wind area", round(r.roofAreaFt2, 1), "ft2", [WIND_CITES.area]),
    v("wall_effective_area", "Wall effective wind area", round(r.wallAreaFt2, 1), "ft2", [WIND_CITES.area]),
    v("roof_zone_2_width", "Roof perimeter zone 2 width (0.6h)", round(r.zones.roofPerimeterWidthFt, 2), "ft", [WIND_CITES.roof]),
    v("roof_zone_3_length", "Roof corner zone 3 length along each edge (0.6h)", round(r.zones.roofCornerLengthFt, 2), "ft", [WIND_CITES.roof]),
    v("roof_zone_3_width", "Roof corner zone 3 width (0.2h)", round(r.zones.roofCornerWidthFt, 2), "ft", [WIND_CITES.roof]),
  );
  if (r.zones.a !== null) values.push(v("a", "Wall corner zone 5 width a", round(r.zones.a, 2), "ft", [WIND_CITES.zoneA]));
  for (const z of r.roof) {
    const k = zoneKey(z.zone);
    values.push(
      v(`gcp_roof_${k}`, `Roof zone ${z.zone} GCp (suction)`, round(z.gcpNegative, 3), "1", [WIND_CITES.roof]),
      v(`p_roof_${k}`, `Roof zone ${z.zone} design pressure (− away from the roof)`, round(z.pNegativePsf, 2), "psf", roofCite),
    );
  }
  values.push(
    v("gcp_roof_positive", "Roof GCp (pressure, all zones)", round(r.roof[0]!.gcpPositive, 3), "1", [WIND_CITES.roof]),
    v("p_roof_positive", "Roof design pressure toward the roof", round(r.roof[0]!.pPositivePsf, 2), "psf", roofCite),
  );
  for (const z of r.walls) {
    values.push(
      v(`gcp_wall_${z.zone}`, `Wall zone ${z.zone} GCp (suction)`, round(z.gcpNegative, 3), "1", [WIND_CITES.wall]),
      v(`p_wall_${z.zone}`, `Wall zone ${z.zone} design pressure (− away from the wall)`, round(z.pNegativePsf, 2), "psf", wallCite),
    );
  }
  values.push(
    v("gcp_wall_positive", "Wall GCp (pressure, zones 4 and 5)", round(r.walls[0]!.gcpPositive, 3), "1", [WIND_CITES.wall]),
    v("p_wall_positive", "Wall design pressure toward the wall", round(r.walls[0]!.pPositivePsf, 2), "psf", wallCite),
  );
  const u = r.uplift;
  if (u) {
    values.push(
      v("uplift_zone", "Member roof zone", u.zone, null, [WIND_CITES.roof]),
      v("tributary_area", "Member tributary area (span × width)", round(u.tributaryAreaFt2, 1), "ft2", [WIND_CITES.member]),
      v("dead_load", "Dead load resisting uplift", u.deadPsf, "psf", [WIND_CITES.dead]),
      v("wind_uplift", "Wind design pressure on the member (strength level)", round(u.windPsf, 2), "psf", roofCite),
      v("net_strength", "Net at 0.9D + 1.0W (+ down, − up)", round(u.strength.netPsf, 2), "psf", [WIND_CITES.strength]),
      v("net_asd", "Net at 0.6D + 0.6W (+ down, − up)", round(u.asd.netPsf, 2), "psf", [WIND_CITES.asd]),
      v("net_uplift", "Wind lifts the member at 0.9D + 1.0W", u.strength.upliftPsf > 0, null, [WIND_CITES.strength]),
      v("uplift_strength", "Net uplift on the member, 0.9D + 1.0W", round(u.strength.upliftLbf, 0), "lbf", [WIND_CITES.strength, WIND_CITES.member]),
      v("tie_strength", "Tie force per support, 0.9D + 1.0W (factored)", round(u.strength.tiePerSupportLbf, 0), "lbf", [WIND_CITES.strength, WIND_CITES.member]),
      v("uplift_asd", "Net uplift on the member, 0.6D + 0.6W", round(u.asd.upliftLbf, 0), "lbf", [WIND_CITES.asd, WIND_CITES.member]),
      v("tie_asd", "Tie force per support, 0.6D + 0.6W (allowable stress)", round(u.asd.tiePerSupportLbf, 0), "lbf", [WIND_CITES.asd, WIND_CITES.member]),
    );
  }

  const enclosureWords = r.enclosure.replace("_", " ");
  const steps: Step[] = [
    {
      label: "Velocity pressure",
      detail: `Exposure ${r.exposure}, h = ${fmt(r.hFt, 1)} ft: Kz = ${fmt(r.kz, 3)} (${r.kzBasis === "override" ? "as given" : "Table 26.10-1, interpolated"}); qh = 0.00256 × ${fmt(r.kz, 3)} × Kzt ${fmt(r.kzt, 2)} × Ke ${fmt(r.ke, 2)} × ${fmt(i.wind_speed_mph, 0)}² = ${fmt(r.qhPsf, 2)} psf${r.qz ? `; at z = ${fmt(r.qz.zFt, 1)} ft, Kz = ${fmt(r.qz.kz, 3)}, qz = ${fmt(r.qz.qzPsf, 2)} psf` : ""}`,
      cite: qCite,
    },
    { label: "Internal pressure", detail: `${enclosureWords} building: GCpi = ±${fmt(r.gcpi, 2)}`, cite: [WIND_CITES.gcpi] },
    {
      label: "Effective wind areas",
      detail: `${r.roofAreaBasis === "member" && u ? `Roof member ${fmt(u.spanFt, 1)} ft span × max(${fmt(u.widthFt, 1)} ft, span/3 = ${fmt(u.spanFt / 3, 1)} ft) = ${fmt(r.roofAreaFt2, 1)} ft²` : r.roofAreaBasis === "member" ? `Roof member: ${fmt(r.roofAreaFt2, 1)} ft² (span × max(width, span/3))` : r.roofAreaBasis === "given" ? `Roof ${fmt(r.roofAreaFt2, 1)} ft² as given` : "Roof 10 ft² (no member given: the largest GCp)"}; walls ${fmt(r.wallAreaFt2, 1)} ft²`,
      cite: [WIND_CITES.area],
    },
    {
      label: "Zones",
      detail: `Low-slope roof: perimeter zone 2 is 0.6h = ${fmt(r.zones.roofPerimeterWidthFt, 1)} ft wide; corner zone 3 runs 0.6h = ${fmt(r.zones.roofCornerLengthFt, 1)} ft along each edge, 0.2h = ${fmt(r.zones.roofCornerWidthFt, 1)} ft wide; read the interior zone 1' boundary from the figure.${r.zones.a !== null ? ` Walls: a = ${fmt(r.zones.a, 1)} ft (zone 5 at each corner).` : " Walls: give least_horizontal_dimension_ft for a."}`,
      cite: [WIND_CITES.roof, WIND_CITES.zoneA],
    },
    {
      label: "Roof pressures",
      detail: `p = qh·Kd·[(GCp) − (GCpi)] with qh·Kd = ${fmt(r.qhPsf * r.kd, 2)} psf and GCpi = ±${fmt(r.gcpi, 2)}: ${r.roof.map((z) => `zone ${z.zone} GCp ${fmt(z.gcpNegative, 3)} → ${fmt(z.pNegativePsf, 1)} psf${minimum(z.minimumNegative)}`).join("; ")}; toward the roof GCp ${fmt(r.roof[0]!.gcpPositive, 3)} → ${fmt(r.roof[0]!.pPositivePsf, 1)} psf${minimum(r.roof[0]!.minimumPositive)}`,
      cite: roofCite,
    },
    {
      label: "Wall pressures",
      detail: `GCp × ${fmt(r.wallReduction, 1)} (roof θ ≤ 10°): ${r.walls.map((z) => `zone ${z.zone} GCp ${fmt(z.gcpNegative, 3)} → ${fmt(z.pNegativePsf, 1)} psf${minimum(z.minimumNegative)}`).join("; ")}; toward the wall GCp ${fmt(r.walls[0]!.gcpPositive, 3)} → ${fmt(r.walls[0]!.pPositivePsf, 1)} psf${minimum(r.walls[0]!.minimumPositive)}`,
      cite: wallCite,
    },
  ];
  if (u) {
    steps.push(
      {
        label: "Uplift, strength level",
        detail: `Zone ${u.zone}: 0.9 × ${fmt(u.deadPsf, 1)} + 1.0 × (${fmt(u.windPsf, 2)}) = ${fmt(u.strength.netPsf, 2)} psf${u.strength.upliftPsf > 0 ? `: net uplift ${fmt(u.strength.upliftPsf, 2)} psf × ${fmt(u.tributaryAreaFt2, 1)} ft² = ${fmt(u.strength.upliftLbf, 0)} lbf, ${fmt(u.strength.tiePerSupportLbf, 0)} lbf at each of ${u.supports} supports` : ": dead load holds the member down"}`,
        cite: [WIND_CITES.strength],
      },
      {
        label: "Uplift, allowable stress",
        detail: `0.6 × ${fmt(u.deadPsf, 1)} + 0.6 × (${fmt(u.windPsf, 2)}) = ${fmt(u.asd.netPsf, 2)} psf${u.asd.upliftPsf > 0 ? `: net uplift ${fmt(u.asd.upliftLbf, 0)} lbf, ${fmt(u.asd.tiePerSupportLbf, 0)} lbf per support` : ": dead load holds the member down"}`,
        cite: [WIND_CITES.asd],
      },
    );
  }

  const issues: Issue[] = [
    { severity: "info", message: WIND_REVIEW_NOTICE, cite: [] },
    { severity: "warning", message: UNVERIFIED_TABLES_NOTICE, cite: [WIND_CITES.kz, WIND_CITES.gcpi, WIND_CITES.roof, WIND_CITES.wall] },
  ];
  if (u && u.strength.upliftPsf > 0) {
    issues.push({
      severity: "warning",
      message: `${r.mark}: wind lifts the member in zone ${u.zone}: ${fmt(u.strength.upliftPsf, 1)} psf net at 0.9D + 1.0W. Tie each support for ${fmt(u.strength.tiePerSupportLbf / 1000, 2)} kip factored (${fmt(u.asd.tiePerSupportLbf / 1000, 2)} kip at 0.6D + 0.6W).`,
      cite: [WIND_CITES.strength, WIND_CITES.asd],
    });
  }
  issues.push({
    severity: "info",
    message: "Not covered: roofs steeper than 7°, h over 60 ft, parapets, overhangs and canopies, open-building free roofs (Ch. 30 net-pressure figures), the partially enclosed reduction factor Ri, rooftop equipment and solar panels, and the main wind force resisting system. Kzt, Ke, Kd, V and the exposure are inputs the engineer of record sets.",
    cite: [],
  });
  return { values, steps, issues, detail: r };
}

export const ASCE7_WIND_CALC = defineCalc({
  id: ASCE7_WIND_CALC_ID,
  version: ASCE7_WIND_CALC_VERSION,
  domain: "struct",
  title: "Wind pressures and roof uplift (ASCE 7-22)",
  summary:
    "ASCE 7-22 components and cladding wind for a building with h ≤ 60 ft and a low-slope roof: velocity pressure qh (Kz from Table 26.10-1, interpolated), GCp by roof zone (1', 1, 2, 3) and wall zone (4, 5) at the effective wind area, GCpi by enclosure, p = qh·Kd·[(GCp) − (GCpi)] with the 16 psf minimum, zone sizes, and for a roof member with a dead load the net uplift at 0.9D + 1.0W and 0.6D + 0.6W with the tie force per support. Coefficient tables are unverified transcriptions; needs licensed review.",
  codeFamily: null,
  needsModel: false,
  input: asce7WindInputSchema,
  example: ASCE7_WIND_EXAMPLE,
  run: (input) => runAsce7Wind(input),
});
