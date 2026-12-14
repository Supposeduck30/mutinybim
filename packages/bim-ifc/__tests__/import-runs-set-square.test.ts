/**
 * @jest-environment node
 *
 * A run the file draws a hair off square (Revit's export writes risers 0.03° off plumb and level pipes 0.05° off
 * their heading) is set square: within 0.1° of plumb, plumb; a pipe within 0.1° of a 45° heading in plan, on it. One
 * end moves: one joined to nothing, or one whose join stays within the model's join tolerance. A run further off,
 * or one no end of which can move without opening a join, stays as the file draws it. The report says how many were
 * set square.
 *
 * Fails before the fix: these runs came in as drawn, and the model refused them as at an angle routing doesn't
 * support.
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { join, linkedReasons, material, plan, segment, start, type P3 } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" };
const R = 22.225 / 2;
const r1 = (v: { x: number; y: number; z: number }) => ({ x: Math.round(v.x * 1000) / 1000, y: Math.round(v.y * 1000) / 1000, z: Math.round(v.z * 1000) / 1000 });

function pipes(pieces: readonly (readonly [P3, P3])[], joins: readonly (readonly [number, number])[] = []) {
  const t = start();
  const made = pieces.map(([a, b], i) => segment(t, "IFCPIPESEGMENT", `Pipe ${i}`, a, b, { r: R }));
  t.pset("Mechanical", made.map((m) => m.id), COLD);
  material(t, "Copper", made.map((m) => m.id));
  // Each join: the end of one piece to the start of the next.
  for (const [a, b] of joins) join(t, made[a]!.ports[1]!, made[b]!.ports[0]!);
  const p = plan(t);
  return { p, runs: p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: r1(r.start), end: r1(r.end) })) };
}

describe("runs drawn a hair off square", () => {
  it("sets a riser 0.03° off plumb plumb, and a pipe 0.05° off its heading onto it; the report says so", () => {
    const { p, runs } = pipes([
      [[0, 0, 0], [1.5, 0, 3000]],
      [[0, 5000, 3000], [3000, 5002.6, 3000]],
    ]);
    expect(linkedReasons(p)).toEqual([]);
    expect(runs).toEqual([
      { start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 3000 } },
      { start: { x: 0, y: 5000, z: 3000 }, end: { x: r1({ x: Math.hypot(3000, 2.6), y: 0, z: 0 }).x, y: 5000, z: 3000 } },
    ]);
    expect(p.report.notes.some((n) => n.startsWith("2 runs the file draws within 0.1° of straight up and down, or of a 45° heading in plan, were set square"))).toBe(true);
  });

  it("leaves a run further off than 0.1° as the file draws it", () => {
    const { p, runs } = pipes([[[0, 0, 0], [30, 0, 3000]]]);
    expect(runs).toEqual([{ start: { x: 0, y: 0, z: 0 }, end: { x: 30, y: 0, z: 3000 } }]);
    expect(p.report.notes.some((n) => n.includes("set square"))).toBe(false);
  });

  it("moves the end that keeps its joins, and leaves a run that can't move without opening one", () => {
    const { runs } = pipes(
      [
        [[0, 0, 0], [0, 0, 3000]],
        // Joined below: its top moves.
        [[0, 0, 3000], [1.5, 0, 6000]],
        // Joined at both ends, 1.5 mm off: either end would leave its join 1.5 mm open.
        [[0, 3000, 0], [0, 3000, 3000]],
        [[0, 3000, 3000], [1.5, 3000, 6000]],
        [[1.5, 3000, 6000], [1.5, 3000, 9000]],
      ],
      [[0, 1], [2, 3], [3, 4]],
    );
    expect(runs[1]).toEqual({ start: { x: 0, y: 0, z: 3000 }, end: { x: 0, y: 0, z: 6000 } });
    expect(runs[3]).toEqual({ start: { x: 0, y: 3000, z: 3000 }, end: { x: 1.5, y: 3000, z: 6000 } });
  });
});
