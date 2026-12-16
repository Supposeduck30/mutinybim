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
