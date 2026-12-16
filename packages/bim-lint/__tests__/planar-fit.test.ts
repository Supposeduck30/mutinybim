import { convexBoundary, penetration, planarGap, plateSolid } from "../src";

const plate = (points: readonly number[][]) => ({
  outline: convexBoundary(points.map(([x, y]) => ({ x: x!, y: y! })))!,
  z0: 0, z1: 100,
});

it("retains the separating axis of a long, slightly tapered plate", () => {
  const a = plate([[0, 0], [100000, 0], [100000, 100], [0, 104]]);
  const b = plate([[99900, 101], [99950, 101], [99950, 111], [99900, 111]]);
  // At x = 99900 the tapered edge reaches y = 100.004, short of y = 101.
  expect(penetration(plateSolid(a), plateSolid(b))).toBeLessThan(0);
});

it("does not infer full coverage from a rounded area ratio", () => {
  const a = plate([[0, 0], [600, 0], [600, 2000], [0, 2000]]);
  const b = plate([[0.001, 0], [600, 0], [600, 2000], [0, 2000], [0, 0.001]]);
  expect(planarGap(a, { ...b, z0: -100, z1: 0 }, "underside", a.outline)?.fullCoverage).toBe(false);
});

it("refuses concave and crossed rings instead of filling them in", () => {
  expect(plate([[0, 0], [10, 0], [4, 4], [10, 10], [0, 10]]).outline).toBeNull();
  expect(plate([[0, 0], [10, 10], [10, 0], [0, 10]]).outline).toBeNull();
});

it("keeps the cap axis when the first three corners are almost collinear", () => {
  const a = plate([[0, 0], [100, 0], [200, 1e-12], [1000, 2e-11], [1000, 1000], [0, 1000]]);
  const b = plate([[300, 300], [700, 300], [700, 700], [300, 700]]);
  const tilt = { at: { x: 300, y: 300 }, rise: { x: 0.1, y: 0.1 } };
  const depth = (z0: number) => penetration(plateSolid(a), plateSolid({ ...b, tilt, z0, z1: z0 + 100 }));
  expect(depth(102)).toBeLessThan(0);
  expect(depth(98)).toBeCloseTo(2);
});

it("clips partial coverage against a clockwise source face", () => {
  const a = plate([[0, 0], [100, 0], [100, 100], [0, 100]]);
  const b = plate([[50, 0], [150, 0], [150, 100], [50, 100]]);
  const outline = [...a.outline].reverse();
  expect(planarGap({ ...a, outline }, { ...b, z0: -120, z1: -20 }, "underside", outline))
    .toMatchObject({ coverage: 0.5, coveredAreaM2: 0.005, minGapMm: 20, maxGapMm: 20 });
});

it("never takes a gap extremum beyond a nearly coincident patch edge", () => {
  const a = plate([[0, -100], [1000, -100], [1000, 2000], [0, 2000]]);
  const b = plate([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
  const tilt = { at: { x: 0, y: 0 }, rise: { x: 0.1, y: 0 } };
  for (const d of [0, 2 ** -30]) {
    const patch = plate([[100, -d], [900, -2 * d], [900, 2000], [100, 2000]]);
    // Gap = 200 - 0.1 x, and only x in [100, 900] belongs to the patch.
    expect(planarGap(a, { ...b, z0: -300, z1: -200, tilt }, "underside", patch.outline))
      .toMatchObject({ fullCoverage: false, coveredAreaM2: expect.closeTo(0.8), minGapMm: 110, maxGapMm: 190 });
  }
});
