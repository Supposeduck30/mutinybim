/**
 * @jest-environment node
 *
 * A part seated on a finish face of a linked wall (`host.kind ===
 * "linked_wall_face"`) meets that wall by design: its recessed box stands in
 * the wall, and a link holds no opening of ours to cut for it. Fails before
 * the fix: every such part was a hard clash with its own host, so each apply
 * answered "verified with new findings".
 *
 * Still tested, and still a clash: any other linked element, the same
 * GlobalId in another linked model, and a part that names the wall as its
 * host but does not sit on its face.
 */
import { builtinPartType, withUpgradePolicy, type PartHost } from "@permitzip/bim-kernel";
import type { Finding, LinkedElement, LinkedModelIndex } from "../src";
import { config, engineFor, Model } from "./fixtures";

const DUPLEX = builtinPartType("builtin:duplex-receptacle@1");

/** A partition along x, 150 mm thick, its south finish face on y = 3000. */
const DIVIDER: LinkedElement = { globalId: "divider", name: "Studio divider", ifcClass: "IFCWALL", kind: "wall", storey: "LEVEL 01", box: [0, 3000, 0, 6000, 3150, 3000] };
/** A return wall meeting the divider's south face at x = 2000. */
const RETURN_WALL: LinkedElement = { globalId: "return", name: "Return wall", ifcClass: "IFCWALL", kind: "wall", storey: "LEVEL 01", box: [1950, 2000, 0, 2050, 3100, 3000] };

function link(over: Partial<LinkedModelIndex> = {}): LinkedModelIndex {
  return { modelId: "arch-v2", linkId: "link-arch", label: "Architecture", discipline: "architecture", storeys: [{ name: "LEVEL 01", elevationMm: 0 }], elements: [DIVIDER, RETURN_WALL], ...over };
}

/** The divider's south face at a station, as `ctx.model.snapToLinkedWall` writes it. */
function southFace(stationMm: number, linkedModelId = "link-arch"): Extract<PartHost, { kind: "linked_wall_face" }> {
  return { kind: "linked_wall_face", linkedModelId, globalId: "divider", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 }, stationMm, side: -1 };
}

function clashes(m: Model, linked: LinkedModelIndex[], include_linked = true): Finding[] {
  return engineFor(m.head, linked).check({ config: config({ ruleset: "issue", include_linked }) }).filter((f) => f.rule.startsWith("clash-"));
}

function ids(findings: readonly Finding[]): string[] {
  return findings.flatMap((f) => (f.linked ?? []).map((l) => `${f.rule}:${l.modelId}:${l.globalId}`)).sort();
}

function mounted(host: PartHost | undefined, position = { x: 4000, y: 3000 }): Model {
  if (!DUPLEX) throw new Error("starter library is missing the duplex receptacle");
  const duplex = DUPLEX;
  const m = new Model();
  // Facing south (local +Y into the room), as the linked face frame turns it. Every peer mounts parts on linked wall faces.
  withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "r-1", typeId: duplex.id, partType: duplex.definition, levelId: "lvl-1", position, rotationDeg: 180, offsetMm: 450, mark: "R-1", ...(host ? { host } : {}) }));
  return m;
}

describe("a part on a linked wall face and its host wall", () => {
  it("without a host, the recessed box is a hard clash with the linked wall", () => {
    expect(ids(clashes(mounted(undefined), [link()]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("seated on the wall's face, it is no clash with that wall", () => {
    const m = mounted(southFace(4000));
    expect(m.head.elements["r-1"]).toMatchObject({ position: { x: 4000, y: 3000 }, rotationDeg: 180 });
    expect(clashes(m, [link()])).toEqual([]);
  });

  it("reads the host by the link's stable id or, without one, by the model id", () => {
    expect(clashes(mounted(southFace(4000, "arch-v2")), [link()])).toEqual([]);
    expect(clashes(mounted(southFace(4000, "arch-v2")), [link({ linkId: undefined })])).toEqual([]);
    // The link was replaced by another: the host names a model that is not this one.
    expect(ids(clashes(mounted(southFace(4000, "link-arch")), [link({ linkId: "link-other" })]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("still clashes with another linked wall it passes through", () => {
    expect(ids(clashes(mounted(southFace(2000)), [link()]))).toEqual(["clash-hard:arch-v2:return"]);
  });

  it("still clashes with the same GlobalId in another linked model", () => {
    const copy = link({ modelId: "struct-v1", linkId: "link-struct", label: "Structure", elements: [DIVIDER] });
    expect(ids(clashes(mounted(southFace(4000)), [link({ elements: [DIVIDER] }), copy]))).toEqual(["clash-hard:struct-v1:divider"]);
  });

  it("still clashes with its host when it does not sit on the face", () => {
    // Named as hosted there, but left 75 mm inside the wall.
    const m = mounted(undefined, { x: 4000, y: 3075 });
    withUpgradePolicy(() => true, () => m.ok({ type: "set_part_host", ids: ["r-1"], host: southFace(4000), seat: false }));
    expect(m.head.elements["r-1"]).toMatchObject({ position: { x: 4000, y: 3075 }, host: { kind: "linked_wall_face" } });
    expect(ids(clashes(m, [link()]))).toEqual(["clash-hard:arch-v2:divider"]);
  });

  it("checks nothing linked when linked models are left out", () => {
    expect(clashes(mounted(undefined), [link()], false)).toEqual([]);
  });
});
