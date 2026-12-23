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

it.each(["intersection", "separation"] as const)("only a crossed web uses the filled plate in %s mode", (mode) => {
  // The member is 8 mm wide on Y. A 10 mm move along X clears the left edge
  // and puts it exactly in the slot. Filling the plate would give 290 mm.
  const narrow = box(90, 290, -4, 4, -500, 500);
  const through = box(250, 350, -50, 50, -500, 500);
  for (const [member, depthMm] of [[narrow, 10], [{ ...narrow, uncut: narrow }, 10], [through, 350]] as const) {
    const expected = { kind: "overlap", depthMm: expect.closeTo(depthMm, 6) };
    expect(measurePair(plate, [member], Infinity, mode)).toEqual(expected);
    expect(measurePair([member], plate, Infinity, mode)).toEqual(expected);
  }
});

it("a member set in a hole 1 mm tight is 1 mm deep", () => {
  expect(depth(box(99, 299, -50, 50, -500, 500))).toBeCloseTo(1);
});

it("a member inside a hole is clear by its real gap", () => {
  expect(depth(box(110, 290, -50, 50, -500, 500))).toBeCloseTo(-10);
});
