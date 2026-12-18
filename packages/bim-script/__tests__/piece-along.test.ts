/** @jest-environment node */
import { parts } from "../src/kit-parts";

const origin = { x: 0, y: 0, z: 0 };

describe("parts.pieceAlong section validation", () => {
  for (const end of [{ x: 800, y: 0, z: 600 }, { x: 0, y: 0, z: 1000 }]) {
    const direction = end.x ? "sloped" : "upright";
    it(`refuses crossed ${direction} outlines even when the signed area is nonzero`, () => {
      for (const width of [40, 20]) {
        expect(() => parts.pieceAlong(origin, end, [[0, 0], [40, 40], [0, 40], [width, 0]])).toThrow(/pieceAlong:.*cross/);
      }
    });

    it(`refuses a ${direction} section that collapses on rounding`, () => {
      expect(() => parts.pieceAlong(origin, end, [[0, 0], [40, 0], [20, 0.0004]])).toThrow(/pieceAlong:.*area/);
    });

    it(`keeps a ${direction} L section in either winding`, () => {
      const outline: [number, number][] = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]];
      for (const profile of [outline, [...outline].reverse()]) {
        expect(parts.pieceAlong(origin, end, profile)).toMatchObject({
          kind: end.x ? "oriented_extrusion" : "extrusion", profile, height: 1000,
        });
      }
    });
  }
});
