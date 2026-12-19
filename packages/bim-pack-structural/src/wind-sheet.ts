import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ASCE7_WIND_CALC_ID, MIN_CC_PRESSURE_PSF, UNVERIFIED_TABLES_NOTICE, WIND_REVIEW_NOTICE, asce7Wind, asce7WindInputSchema } from "./asce7-wind";
import { frameOf } from "./frame";

/**
 * `struct.asce7_wind` as a live calculation block on a sheet. The block's
 * options carry the calc's own inputs (flat numbers and words, unit in the
 * name). With a beam as its subject, the member span is the beam's plan
 * length and the mark its label; the width and dead load stay options.
 *
 * The sheet works the governing chain in formulas a reviewer can follow:
 * qh, the member zone's net pressure with the 16 psf minimum, the net at
 * 0.9D + 1.0W and 0.6D + 0.6W, and the tie force per support. A table under
 * it lists every roof and wall zone.
 */

export const ASCE7_WIND_SHEET_ID = ASCE7_WIND_CALC_ID;

const MM_PER_FT = 304.8;
/** Sheet text in glyphs the sheet font has. */
const printText = (text: string) => text.replace(/θ/g, "theta ").replace(/±/g, "+/-").replace(/≤/g, "<=").replace(/²/g, "2").replace(/·/g, " x ").replace(/−/g, "-");
const fmt = (v: number, places = 2) => (Math.round(v * 10 ** places) / 10 ** places).toLocaleString("en-US", { maximumFractionDigits: places });

export function asce7WindSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const options: Record<string, unknown> = { ...(request.options ?? {}) };
  delete options.useBuiltinFallback;
  let spanBasis = "Typed";
  if (request.subjectId) {
    const found = frameOf(model).byId.get(request.subjectId);
    if (!found || !("sectionName" in found) || !("end" in found)) return { refused: `${request.subjectId} isn't a beam the Structural add-on reads; pick a roof member, or give span_ft with no subject` };
    options.span_ft = Math.round((Math.hypot(found.end.x - found.start.x, found.end.y - found.start.y) / MM_PER_FT) * 1000) / 1000;
    if (options.mark === undefined) options.mark = found.label;
    spanBasis = `Plan length of ${found.label}`;
  }
  const parsed = asce7WindInputSchema.safeParse(options);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The wind block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  const r = asce7Wind(i);
  const u = r.uplift;
  if (!u) return { refused: "The wind block checks a roof member: give span_ft (or a beam as the subject), width_ft and dead_load_psf." };
  const zone = r.roof.find((z) => z.zone === u.zone)!;

  const typed = (key: string, label: string, unit: string, value: number, basis: string): CalcSheetInput => ({ key, label: printText(label), unit, bind: { from: "typed", value: Math.round(value * 10000) / 10000 }, basis: printText(basis) });
  const inputs: CalcSheetInput[] = [
    typed("v", "Basic wind speed V (ultimate)", "mph", i.wind_speed_mph, "Typed (Risk Category map / ASCE Hazard Tool)"),
    typed("kz", "Kz at h", "1", r.kz, r.kzBasis === "override" ? "Typed (kz_override)" : `Exposure ${r.exposure}, h = ${fmt(r.hFt, 1)} ft, Table 26.10-1 interpolated (unverified transcription)`),
    typed("kzt", "Kzt", "1", r.kzt, "26.8, typed"),
    typed("ke", "Ke", "1", r.ke, "Table 26.9-1, typed"),
    typed("kd", "Kd", "1", r.kd, "Table 26.6-1, typed"),
    typed("gcp", `Roof zone ${u.zone} GCp (suction)`, "1", zone.gcpNegative, `Fig. 30.3-2A at A = ${fmt(r.roofAreaFt2, 1)} ft2 = ${fmt(u.spanFt, 1)} x max(${fmt(u.widthFt, 1)}, ${fmt(u.spanFt / 3, 1)}) ft (unverified transcription)`),
    typed("gcpi", "GCpi (internal pressure, + adds to suction)", "1", r.gcpi, `${r.enclosure.replace("_", " ")}, Table 26.13-1`),
    typed("dead", "Dead load resisting uplift", "psf", u.deadPsf, "Typed (self weight, topping, superimposed dead)"),
    typed("span", "Member span", "ft", u.spanFt, spanBasis),
    typed("width", "Member width", "ft", u.widthFt, "Typed"),
    typed("supports", "Supports sharing the uplift", "1", u.supports, "Typed"),
  ];
  const steps: CalcSheetSpec["steps"][number][] = [
    { key: "qh", label: "qh = 0.00256 Kz Kzt Ke V^2 (Eq. 26.10-1)", formula: "0.00256 * {kz} * {kzt} * {ke} * {v}^2", unit: "psf" },
    { key: "p_raw", label: "p = qh Kd (GCp - GCpi) (Eq. 30.3-1)", formula: "{qh} * {kd} * ({gcp} - {gcpi})", unit: "psf" },
    { key: "p", label: `p, at least ${MIN_CC_PRESSURE_PSF} psf (30.2.2)`, formula: `min({p_raw}, -${MIN_CC_PRESSURE_PSF})`, unit: "psf" },
    { key: "net_strength", label: "Net at 0.9D + 1.0W, + down (2.3.1)", formula: "0.9 * {dead} + 1.0 * {p}", unit: "psf" },
    { key: "net_asd", label: "Net at 0.6D + 0.6W, + down (2.4.1)", formula: "0.6 * {dead} + 0.6 * {p}", unit: "psf" },
    { key: "tie_strength", label: "Tie force per support, 0.9D + 1.0W", formula: "max(0, -{net_strength}) * {span} * {width} / {supports}", unit: "lbf" },
    { key: "tie_asd", label: "Tie force per support, 0.6D + 0.6W", formula: "max(0, -{net_asd}) * {span} * {width} / {supports}", unit: "lbf" },
  ];
  const rows = [
    ...r.roof.map((z) => [`Roof ${z.zone}`, fmt(z.gcpNegative, 3), fmt(z.pNegativePsf, 1), fmt(z.gcpPositive, 3), fmt(z.pPositivePsf, 1), "Fig. 30.3-2A"]),
    ...r.walls.map((z) => [`Wall ${z.zone}`, fmt(z.gcpNegative, 3), fmt(z.pNegativePsf, 1), fmt(z.gcpPositive, 3), fmt(z.pPositivePsf, 1), "Fig. 30.3-1 (x0.9)"]),
  ];
  return {
    template: ASCE7_WIND_SHEET_ID,
    title: printText(`Wind uplift (ASCE 7-22 C&C) — ${r.mark}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ASCE 7-22 26.10, 26.13, 30.2.2, 30.3.2, Figs. 30.3-1 and 30.3-2A, 2.3.1, 2.4.1", edition: "2022", note: printText(`h = ${fmt(r.hFt, 1)} ft <= 60 ft, roof theta <= 7°; zone 2 = 0.6h = ${fmt(r.zones.roofPerimeterWidthFt, 1)} ft, zone 3 = 0.2h x 0.6h = ${fmt(r.zones.roofCornerWidthFt, 1)} x ${fmt(r.zones.roofCornerLengthFt, 1)} ft${r.zones.a !== null ? `, wall a = ${fmt(r.zones.a, 1)} ft` : ""}`) },
      { section: "Unverified coefficients", note: printText(UNVERIFIED_TABLES_NOTICE) },
      { section: "Licensed review", note: WIND_REVIEW_NOTICE },
    ],
    sections: [
      {
        title: printText(`C&C design pressures by zone (psf, strength level; - away from the surface); roof A = ${fmt(r.roofAreaFt2, 0)} ft2, wall A = ${fmt(r.wallAreaFt2, 0)} ft2`),
        headers: ["Zone", "GCp (-)", "p (-)", "GCp (+)", "p (+)", "ASCE 7-22"],
        rows,
      },
    ],
    result: { key: "tie_strength", label: u.strength.upliftPsf > 0 ? "Tie force per support, factored (NET UPLIFT)" : "Tie force per support, factored (no net uplift)" },
  };
}

export const ASCE7_WIND_SHEET: CalcSheetTemplateRow = {
  id: ASCE7_WIND_SHEET_ID,
  label: "Wind uplift on a roof member (ASCE 7-22)",
  discipline: "structure",
  subjectKinds: ["beam"],
  build: (model, request) => asce7WindSheetSpec(model, request),
};
