/**
 * @jest-environment node
 *
 * Structural connections as model records: a connection type (UT-1: its
 * pieces, capacity per piece and the detail that draws it) and a connection
 * at each double tee end joining it to the ledge that carries it. The
 * schedule counts them per type and per level; the check flags an end left
 * with none and a demand over the joint's capacity; deleting a tee follows
 * the kernel's delete policy.
 *
 * Hand check: UT-1 is 12 kip tension and 18 kip shear per piece (illustrative,
 * not a rated value). Two pieces at a tee end: 24 kip tension. A 30 kip uplift
 * is over it; 20 kip is not.
 */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { CONNECTION_RULE, connectionIssues, connectionSchedule, readConnection } from "../src";

const FT = 304.8;
const KIP = to(qty("force", 1, "kip"), "N");

function bay() {
  const m = twoLevels();
  const beam = (id: string, mark: string, from: [number, number], to: [number, number]) => m.ok({
    type: "create_element", elementId: id, levelId: "L2", kind: "beam", classId: "struct.beam_precast",
    placement: { kind: "line", start: { x: from[0] * FT, y: from[1] * FT }, end: { x: to[0] * FT, y: to[1] * FT } },
    size: { widthMm: 24 * 25.4, depthMm: 42 * 25.4 }, values: { mark },
  });
  beam("lb1", "LB-1", [0, 0], [36, 0]);
  beam("it1", "IT-1", [0, 62], [36, 62]);
  beam("dt1", "DT-1", [6, 1], [6, 61]);
  beam("dt2", "DT-2", [18, 1], [18, 61]);
  m.ok({ type: "create_view", viewId: "detail-ut1", name: "DT STEM TO LEDGE UPLIFT TIE", viewType: "detail", props: { scale: 8, discipline: "structure" } });
  m.ok({
    type: "struct.create_connection_type", id: "ut1", mark: "UT-1", name: "Uplift tie, stem to ledge",
    components: [
      { role: "embed", description: "PL 3/8 x 4 x 8 with (2) 1/2 in. headed studs, stem and ledge", count: 2 },
      { role: "weld", description: "Fillet, slug plate to both embeds", sizeMm: 6.35, lengthMm: 76.2 },
      { role: "bearing_pad", description: "3-1/2 x 1/2 random-oriented fiber pad" },
    ],
    capacity: { tensionN: 12 * KIP, shearN: 18 * KIP }, basis: "Illustrative capacity for the example, not a rated value", detailViewId: "detail-ut1",
  });
  return m;
}

const joint = (id: string, memberId: string, end: "start" | "end", supportId: string, extra: Record<string, unknown> = {}) =>
  ({ type: "struct.create_connection", id, memberId, end, supportId, typeId: "ut1", count: 2, ...extra });

function lint(model: ModelState): { rule: string; severity: string; subject?: string; elementIds: readonly string[]; message: string }[] {
  const out: { rule: string; severity: string; subject?: string; elementIds: readonly string[]; message: string }[] = [];
  const ctx = {
    model, levelNameOf: () => "Level 2", elevationOfLevel: () => 4000, emit: (f: (typeof out)[number]) => out.push(f),
  } as unknown as RuleContext;
  for (const el of Object.values(model.elements)) if ((el.kind as string) === "struct.connection") CONNECTION_RULE.run(ctx, el as BimElement);
  return out;
}

describe("structural connections", () => {
  it("records a connection type and joints at tee ends, and schedules them per type and level", () => {
    const m = bay();
    m.ok(joint("c1s", "dt1", "start", "lb1"));
    m.ok(joint("c1e", "dt1", "end", "it1", { demand: { tensionN: 20 * KIP } }));
    m.ok(joint("c2s", "dt2", "start", "lb1"));
    const c = readConnection(m.head.elements.c1e!);
    expect(c).toMatchObject({ hostId: "dt1", memberKind: "beam", end: "end", supportId: "it1", supportKind: "beam", typeId: "ut1", count: 2 });
    const s = connectionSchedule(m.head);
    expect(s.rows.map((r) => [r.mark, r.member, r.end, r.support, r.level, r.count])).toEqual([
      ["UT-1", "DT-1", "end", "IT-1", "Level 2", 2],
      ["UT-1", "DT-1", "start", "LB-1", "Level 2", 2],
      ["UT-1", "DT-2", "start", "LB-1", "Level 2", 2],
    ]);
    expect(s.rows[0]!.tensionCapacityN).toBeCloseTo(24 * KIP, 6);
    expect(s.types).toEqual([expect.objectContaining({ mark: "UT-1", joints: 3, pieces: 6, detailViewId: "detail-ut1", detailView: "DT STEM TO LEDGE UPLIFT TIE" })]);
    expect(s.types[0]!.components.map((x) => x.role)).toEqual(["embed", "weld", "bearing_pad"]);
    expect(s.levels).toEqual([{ levelId: "L2", level: "Level 2", joints: 3, pieces: { "UT-1": 6 } }]);
  });

  it("flags an end with no connection and a demand over the joint's capacity, and nothing once fixed", () => {
    const m = bay();
    m.ok(joint("c1s", "dt1", "start", "lb1"));
    m.ok(joint("c1e", "dt1", "end", "it1", { demand: { tensionN: 30 * KIP, shearN: 10 * KIP } }));
    m.ok(joint("c2s", "dt2", "start", "lb1"));
    const issues = connectionIssues(m.head.elements, "imperial");
    expect(issues.map((i) => [i.code, i.memberId, i.end, i.severity])).toEqual([
      ["tension_over_capacity", "dt1", "end", "error"],
      ["unconnected_end", "dt2", "end", "warning"],
    ]);
    expect(issues[0]!.message).toBe("UT-1 at the end of DT-1: tension 30 kip is over its capacity of 24 kip (2 × 12 kip). Add pieces or choose a stronger type.");
    expect(connectionIssues(m.head.elements, "metric")[0]!.message).toContain("133.45 kN is over its capacity of 106.76 kN");
    // A member named explicitly is checked even with no connection at all.
    expect(connectionIssues(m.head.elements, "imperial", ["lb1"]).filter((i) => i.code === "unconnected_end").map((i) => [i.memberId, i.end]))
      .toEqual([["lb1", "start"], ["lb1", "end"]]);
    // The lint rule reports the same, once per end.
    expect(lint(m.head).map((f) => [f.subject, f.severity])).toEqual([
      ["c1e/tension_over_capacity", "error"],
      ["dt2/end/unconnected", "warning"],
    ]);
    m.ok({ type: "struct.update_connection", id: "c1e", demand: { tensionN: 20 * KIP } });
    m.ok(joint("c2e", "dt2", "end", "it1"));
    expect(connectionIssues(m.head.elements, "imperial")).toEqual([]);
    expect(lint(m.head)).toEqual([]);
  });

  it("refuses a joint it cannot record", () => {
    const m = bay();
    expect(m.refused(joint("x", "nope", "start", "lb1"))).toMatch(/not in the model/);
    expect(m.refused(joint("x", "dt1", "start", "dt1"))).toMatch(/not the member itself/);
    expect(m.refused(joint("x", "dt1", "start", "L2"))).toMatch(/is a level/);
    expect(m.refused({ ...joint("x", "dt1", "start", "lb1"), typeId: "lb1" })).toMatch(/not a connection type/);
    m.ok(joint("c1s", "dt1", "start", "lb1"));
    expect(m.refused(joint("again", "dt1", "start", "lb1"))).toMatch(/already connected/);
    expect(m.refused({ type: "struct.create_connection_type", id: "ut1b", mark: "ut-1" })).toMatch(/UT-1 already exists/);
    expect(m.refused({ type: "struct.create_connection_type", id: "ut2", mark: "UT-2", detailViewId: "lb1" })).toMatch(/drafting or detail view/);
    expect(m.refused({ type: "struct.create_connection_type", id: "ut2", mark: "UT-2", capacity: { tensionN: -1 } })).toMatch(/positive numbers of newtons/);
  });

  it("links a type to its detail and reports a detail or support that is gone", () => {
    const m = bay();
    m.ok({ type: "struct.create_connection_type", id: "ut2", mark: "UT-2" });
    m.ok({ type: "struct.update_connection_type", id: "ut2", detailViewId: "detail-ut1", capacity: { tensionN: 5 * KIP } });
    expect(connectionSchedule(m.head).types.find((t) => t.mark === "UT-2")).toMatchObject({ detailViewId: "detail-ut1", tensionCapacityN: 5 * KIP });
    m.ok(joint("c1s", "dt1", "start", "lb1", { typeId: "ut2", count: 1 }));
    m.ok(joint("c1e", "dt1", "end", "it1", { typeId: "ut2", count: 1 }));
    m.ok({ type: "delete_elements", ids: ["detail-ut1"], policy: "refuse" });
    m.ok({ type: "delete_elements", ids: ["it1"], policy: "refuse" });
    expect(connectionIssues(m.head.elements, "imperial").map((i) => [i.code, i.connectionId])).toEqual([
      ["missing_detail", "c1s"], ["missing_support", "c1e"], ["missing_detail", "c1e"],
    ]);
  });

  it("follows its member through the delete policy", () => {
    const m = bay();
    m.ok(joint("c1s", "dt1", "start", "lb1"));
    m.ok(joint("c1e", "dt1", "end", "it1"));
    expect(m.refused({ type: "delete_elements", ids: ["dt1"], policy: "refuse" })).toMatch(/Nothing deleted: this would leave 2 items that depend on it/);
    expect(m.refused({ type: "delete_elements", ids: ["dt1"], policy: "disconnect" })).toMatch(/Nothing deleted/);
    expect(m.head.elements.dt1).toBeDefined();
    m.ok({ type: "delete_elements", ids: ["dt1"], policy: "cascade" });
    expect(m.head.elements.dt1).toBeUndefined();
    expect(m.head.elements.c1s).toBeUndefined();
    expect(m.head.elements.c1e).toBeUndefined();
    // A connection deleted on its own leaves its member as it was.
    m.ok(joint("c2s", "dt2", "start", "lb1"));
    const before = m.head.elements.dt2;
    m.ok({ type: "delete_elements", ids: ["c2s"], policy: "refuse" });
    expect(m.head.elements.dt2).toEqual(before);
  });
});
