/**
 * @jest-environment node
 *
 * `struct.asce7_wind`: ASCE 7-22 C&C wind pressures (h ≤ 60 ft, low-slope
 * roof) and the net uplift on a roof member, through the real calc registry
 * (`runPackCalc`) with the first-party set. Every expected number is worked
 * by hand in the comment above it, independently of the code.
 *
 * The worked case: the top deck of an open precast parking structure, V 170
 * mph, Exposure C, h 48 ft, Kzt = Ke = 1, Kd 0.85, open (GCpi 0), a 12 x 64
 * ft double tee weighing 88 psf, bearing at two ends.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASCE7_WIND_EXAMPLE,
  GCPI,
  ROOF_GCP,
  WALL_GCP,
  WIND_REVIEW_NOTICE,
  WIND_TABLE_SOURCES,
  ASCE7_WIND_SHEET_ID,
  effectiveWindAreaFt2,
  gcpAt,
  kzAt,
  velocityPressurePsf,
  zoneWidthA,
} from "../src";
import { twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create([...installedFirstPartyPacks()]);

function run(inputs: unknown) {
  const r = runPackCalc(SET, { calc: "struct.asce7_wind", inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
const value = (out: { values: readonly { key: string; value: unknown }[] }, key: string) => {
  const v = out.values.find((x) => x.key === key);
  if (!v) throw new Error(`no value ${key}`);
  return v.value;
};

describe("ASCE 7-22 wind pieces", () => {
  it("Kz from Table 26.10-1 with straight-line interpolation, flat below 15 ft", () => {
    // Exposure C, 48 ft: 1.04 + (48 − 40)/(50 − 40) × (1.09 − 1.04) = 1.08
    expect(kzAt("C", 48)).toBeCloseTo(1.08, 10);
    // Exposure B, 35 ft: 0.70 + 0.5 × (0.76 − 0.70) = 0.73
    expect(kzAt("B", 35)).toBeCloseTo(0.73, 10);
    // Below 15 ft the 15 ft value: D 1.03, C 0.85
    expect(kzAt("D", 8)).toBe(1.03);
    expect(kzAt("C", 0)).toBe(0.85);
    // At a tabulated height, the tabulated value.
    expect(kzAt("C", 60)).toBe(1.13);
  });

  it("qz = 0.00256 Kz Kzt Ke V² with no Kd (Eq. 26.10-1, 2022)", () => {
    // 0.00256 × 1.08 × 1 × 1 × 170² = 0.00256 × 1.08 × 28,900 = 79.9027 psf
    expect(velocityPressurePsf(1.08, 1, 1, 170)).toBeCloseTo(79.9027, 4);
    // Kzt and Ke multiply: 0.00256 × 0.85 × 1.2 × 0.95 × 115² = 0.00248064 × 13,225 = 32.8065 psf
    expect(velocityPressurePsf(0.85, 1.2, 0.95, 115)).toBeCloseTo(32.8065, 4);
  });

  it("GCp is linear in log A between the figure's break points and flat outside", () => {
    // Roof zone 2 at 100 ft²: −2.3 + (log 100 − log 10)/(log 500 − log 10) × 0.9 = −2.3 + 0.9/1.69897 = −1.77027
    expect(gcpAt(ROOF_GCP.negative["2"], 100)).toBeCloseTo(-1.77027, 5);
    // Zone 1' is flat to 100 ft², −0.9; midway in log between 100 and 1000 (316.23 ft²) it is −0.65
    expect(gcpAt(ROOF_GCP.negative["1'"], 50)).toBe(-0.9);
    expect(gcpAt(ROOF_GCP.negative["1'"], Math.sqrt(100 * 1000))).toBeCloseTo(-0.65, 10);
    // Past the last break point, flat: zone 3 at 2000 ft² stays −1.4
    expect(gcpAt(ROOF_GCP.negative["3"], 2000)).toBe(-1.4);
    // Wall zone 5 at 10 ft²: −1.4; positive walls at 500 ft²: 0.7
    expect(gcpAt(WALL_GCP.negative["5"], 10)).toBe(-1.4);
    expect(gcpAt(WALL_GCP.positive, 500)).toBe(0.7);
  });

  it("GCpi by enclosure (Table 26.13-1)", () => {
    expect(GCPI).toEqual({ enclosed: 0.18, partially_enclosed: 0.55, partially_open: 0.18, open: 0 });
  });

  it("wall zone width a and the effective wind area", () => {
    // 180 ft wide, h 48: min(18, 19.2) = 18; at least 7.2 and 3 → 18 ft
    expect(zoneWidthA(180, 48)).toBe(18);
    // 20 ft wide, h 5: min(2, 2) = 2; at least 0.8 and 3 → 3 ft
    expect(zoneWidthA(20, 5)).toBe(3);
    // 500 ft wide, h 20: min(50, 8) = 8; at least 4% of 500 = 20 → 20 ft
    expect(zoneWidthA(500, 20)).toBe(20);
    // 64 ft span, 12 ft wide: 64 × max(12, 21.333) = 1365.33 ft²
    expect(effectiveWindAreaFt2(64, 12)).toBeCloseTo(1365.333, 3);
    // 10 ft span, 12 ft wide: the width governs, 120 ft²
    expect(effectiveWindAreaFt2(10, 12)).toBe(120);
  });

  it("every coefficient table says it is unverified", () => {
    for (const t of Object.values(WIND_TABLE_SOURCES)) {
      expect(t.verified).toBe(false);
      expect(t.edition).toBe("2022");
    }
  });
});

describe("struct.asce7_wind, the open parking deck worked case", () => {
  const out = run(ASCE7_WIND_EXAMPLE);

  it("velocity pressure qh ≈ 79.9 psf", () => {
    expect(value(out, "kz")).toBe(1.08);
    expect(value(out, "qh")).toBe(79.9);
    expect(value(out, "gcpi")).toBe(0);
  });

  it("roof pressures by zone at A = 1365.3 ft²", () => {
    expect(value(out, "roof_effective_area")).toBe(1365.3);
    // Past 1000 ft² (zone 1') and 500 ft² (zones 1, 2, 3) every curve is flat.
    expect(value(out, "gcp_roof_1p")).toBe(-0.4);
    expect(value(out, "gcp_roof_1")).toBe(-1);
    expect(value(out, "gcp_roof_2")).toBe(-1.4);
    expect(value(out, "gcp_roof_3")).toBe(-1.4);
    // qh·Kd = 79.9027 × 0.85 = 67.9173 psf; × (GCp − 0)
    expect(value(out, "p_roof_1p")).toBe(-27.17); // × −0.4
    expect(value(out, "p_roof_1")).toBe(-67.92); // × −1.0
    expect(value(out, "p_roof_2")).toBe(-95.08); // × −1.4
    expect(value(out, "p_roof_3")).toBe(-95.08);
    // Toward the roof: 67.9173 × 0.2 = 13.58 psf, under the 16 psf minimum (30.2.2), so 16.
    expect(value(out, "gcp_roof_positive")).toBe(0.2);
    expect(value(out, "p_roof_positive")).toBe(16);
  });

  it("wall pressures at 10 ft², GCp reduced 10% for a flat roof", () => {
    // Zone 4: −1.1 × 0.9 = −0.99 → 67.9173 × −0.99 = −67.24; zone 5: −1.4 × 0.9 = −1.26 → −85.58; positive 1.0 × 0.9 = 0.9 → 61.13
    expect(value(out, "gcp_wall_4")).toBe(-0.99);
    expect(value(out, "p_wall_4")).toBe(-67.24);
    expect(value(out, "gcp_wall_5")).toBe(-1.26);
    expect(value(out, "p_wall_5")).toBe(-85.58);
    expect(value(out, "p_wall_positive")).toBe(61.13);
  });

  it("zone sizes: 0.6h, 0.2h and a", () => {
    // 0.6 × 48 = 28.8 ft; 0.2 × 48 = 9.6 ft; a = 18 ft (180 ft least dimension)
    expect(value(out, "roof_zone_2_width")).toBe(28.8);
    expect(value(out, "roof_zone_3_length")).toBe(28.8);
    expect(value(out, "roof_zone_3_width")).toBe(9.6);
    expect(value(out, "a")).toBe(18);
  });

  it("net uplift and tie force per support in zone 3", () => {
    // Strength: 0.9 × 88 − 95.0842 = 79.2 − 95.0842 = −15.8842 psf (up)
    expect(value(out, "net_strength")).toBe(-15.88);
    expect(value(out, "net_uplift")).toBe(true);
    // Tributary 64 × 12 = 768 ft²: 15.8842 × 768 = 12,199.1 lbf; two supports: 6,099.6 lbf
    expect(value(out, "tributary_area")).toBe(768);
    expect(value(out, "uplift_strength")).toBe(12199);
    expect(value(out, "tie_strength")).toBe(6100);
    // ASD: 0.6 × 88 − 0.6 × 95.0842 = 52.8 − 57.0505 = −4.2505 psf; × 768 = 3,264.4 lbf; per support 1,632.2 lbf
    expect(value(out, "net_asd")).toBe(-4.25);
    expect(value(out, "uplift_asd")).toBe(3264);
    expect(value(out, "tie_asd")).toBe(1632);
  });

  it("issues: licensed review (info), unverified tables and the uplift (warnings)", () => {
    expect(out.issues[0]).toEqual(expect.objectContaining({ severity: "info", message: WIND_REVIEW_NOTICE }));
    expect(out.issues.some((i) => i.severity === "warning" && /verified: false/.test(i.message))).toBe(true);
    expect(out.issues.some((i) => i.severity === "warning" && /Tie each support for 6\.10 kip factored \(1\.63 kip/.test(i.message))).toBe(true);
    expect(out.issues.some((i) => i.severity === "error")).toBe(false);
  });

  it("cites ASCE 7-22 clauses on every pressure", () => {
    const texts = out.citations.map((c) => c.text);
    for (const clause of ["Eq. 26.10-1", "Table 26.10-1", "Table 26.13-1", "Eq. 30.3-1", "Fig. 30.3-2A", "Fig. 30.3-1", "30.2.2", "2.3.1", "2.4.1"]) {
      expect(texts.some((t) => t.includes(clause))).toBe(true);
    }
    expect(out.citations.filter((c) => c.source === "code").every((c) => c.code === "ASCE 7" && c.edition === "2022")).toBe(true);
  });
});

describe("struct.asce7_wind, other cases", () => {
  it("zone 1 holds the tee down: no tie force", () => {
    const out = run({ ...ASCE7_WIND_EXAMPLE, zone: "1" });
    // 79.2 − 67.9173 = +11.28 psf (down); ASD 52.8 − 40.7504 = +12.05 psf
    expect(value(out, "net_strength")).toBe(11.28);
    expect(value(out, "net_asd")).toBe(12.05);
    expect(value(out, "net_uplift")).toBe(false);
    expect(value(out, "tie_strength")).toBe(0);
    expect(out.issues.some((i) => /Tie each support/.test(i.message))).toBe(false);
  });

  it("an enclosed building adds +GCpi to suction and −GCpi to pressure", () => {
    const out = run({ wind_speed_mph: 115, exposure: "B", mean_roof_height_ft: 30, roof_effective_area_ft2: 10 });
    // Kz 0.70: qh = 0.00256 × 0.70 × 115² = 23.6992 psf; qh·Kd = 20.1443
    expect(value(out, "qh")).toBe(23.7);
    // Zone 3 at 10 ft²: 20.1443 × (−3.2 − 0.18) = −68.09 psf
    expect(value(out, "p_roof_3")).toBe(-68.09);
    // Toward the roof: 20.1443 × (0.3 + 0.18) = 9.67 → 16 psf minimum
    expect(value(out, "p_roof_positive")).toBe(16);
    // No member and no dead load: no uplift values.
    expect(out.values.some((v) => v.key === "tie_strength")).toBe(false);
  });

  it("kz_override replaces the table and qz is reported at another height", () => {
    const out = run({ ...ASCE7_WIND_EXAMPLE, kz_override: 1.1, z_ft: 20 });
    expect(value(out, "kz")).toBe(1.1);
    // 0.00256 × 1.1 × 28,900 = 81.3824 psf
    expect(value(out, "qh")).toBe(81.38);
    // At 20 ft, Exposure C: Kz 0.90, qz = 0.00256 × 0.90 × 28,900 = 66.5856 psf
    expect(value(out, "kz_z")).toBe(0.9);
    expect(value(out, "qz")).toBe(66.59);
  });

  it("refuses what Chapter 30 Part 1 doesn't cover, and half a member", () => {
    for (const bad of [
      { ...ASCE7_WIND_EXAMPLE, mean_roof_height_ft: 61 },
      { ...ASCE7_WIND_EXAMPLE, roof_slope_deg: 10 },
      { ...ASCE7_WIND_EXAMPLE, width_ft: undefined },
      { wind_speed_mph: 115, exposure: "C", mean_roof_height_ft: 30, dead_load_psf: 20 },
      { ...ASCE7_WIND_EXAMPLE, roof_effective_area_ft2: 100 },
    ]) {
      expect(runPackCalc(SET, { calc: "struct.asce7_wind", inputs: bad }).ok).toBe(false);
    }
  });
});

describe("struct.asce7_wind as a live calc sheet", () => {
  // The synthetic two-bay roof frame: B3 spans 30 ft on line 3.
  const model = twoBayFrame();
  const place = (request: Parameters<typeof placeCalcSheet>[2]) => withPackSet(SET, () => placeCalcSheet(model, ASCE7_WIND_SHEET_ID, request, { tables: { table: () => null }, limits: {} }));

  it("works the uplift chain in formulas and lists every zone", () => {
    const placed = place({ options: { ...ASCE7_WIND_EXAMPLE } });
    if ("refused" in placed) throw new Error(placed.refused);
    const v = placed.evaluation.values;
    expect(v.qh).toBeCloseTo(79.9027, 3);
    expect(v.p).toBeCloseTo(-95.0842, 3);
    expect(v.net_strength).toBeCloseTo(-15.8842, 3);
    // The same numbers as the calc: 15.8842 × 768 / 2 = 6,099.6 lbf; 4.2505 × 768 / 2 = 1,632.2 lbf
    expect(v.tie_strength).toBeCloseTo(6099.55, 1);
    expect(v.tie_asd).toBeCloseTo(1632.2, 1);
    expect(placed.spec.sections?.[0]?.rows.map((r) => r[0])).toEqual(["Roof 1'", "Roof 1", "Roof 2", "Roof 3", "Wall 4", "Wall 5"]);
    expect(placed.spec.citations.some((c) => c.note === WIND_REVIEW_NOTICE)).toBe(true);
    expect(placed.spec.citations.some((c) => c.section === "Unverified coefficients")).toBe(true);
  });

  it("reads the span from a subject beam", () => {
    const { span_ft: _span, ...options } = ASCE7_WIND_EXAMPLE;
    const placed = place({ subjectId: "B3" as never, options });
    if ("refused" in placed) throw new Error(placed.refused);
    expect(placed.evaluation.values.span).toBe(30);
    expect(placed.spec.inputs.find((i) => i.key === "span")?.basis).toBe("Plan length of B3");
    // 30 ft × max(12, 10) = 360 ft² → zone 3 GCp: −3.2 + (log 360 − 1)/(log 500 − 1) × 1.8 = −1.6061
    expect(placed.evaluation.values.gcp).toBeCloseTo(-3.2 + ((Math.log10(360) - 1) / (Math.log10(500) - 1)) * 1.8, 4);
  });

  it("refuses a block with no member", () => {
    const placed = place({ options: { wind_speed_mph: 115, exposure: "C", mean_roof_height_ft: 30 } });
    expect("refused" in placed).toBe(true);
  });
});
