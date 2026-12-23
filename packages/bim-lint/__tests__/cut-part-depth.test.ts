/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** How deep something goes into a part whose holes split it into narrow pieces. */
import { boxConvex, measurePair, p3, type Convex } from "../src/geometry/convex";

const box = (x0: number, x1: number, y0 = -500, y1 = 500, z0 = 0, z1 = 50): Convex => boxConvex({ min: p3(x0, y0, z0), max: p3(x1, y1, z1) });
/** A 1000 mm plate with a slot from x 100 to 300 and another from 304: 4 mm of web between them. */
const whole = box(0, 1000);
const plate = [box(0, 100), box(300, 304), box(504, 1000)].map((piece) => ({ ...piece, uncut: whole }));
const depth = (other: Convex) => {
  const got = measurePair(plate, [other], Infinity);
  return got.kind === "overlap" ? got.depthMm : -got.gapMm;
};

it("a member through the narrow web between two holes goes through the plate, not 4 mm into it", () => {
  // The web alone is thinner than the usual 12.7 mm tolerance: measured by itself this clash was lost.
  expect(depth(box(250, 350, -50, 50, -500, 500))).toBeGreaterThan(300);
});

it("a member set in a hole 1 mm tight is 1 mm deep", () => {
  expect(depth(box(99, 299, -50, 50, -500, 500))).toBeCloseTo(1);
});

it("a member inside a hole is clear by its real gap", () => {
  expect(depth(box(110, 290, -50, 50, -500, 500))).toBeCloseTo(-10);
});
