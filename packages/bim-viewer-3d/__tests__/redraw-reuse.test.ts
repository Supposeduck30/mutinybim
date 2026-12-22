/**
 * @jest-environment node
 *
 * Switching branch sends the whole model again, and a redraw used to build the
 * shape and the outline of every solid from nothing, for a branch that differs
 * in a few parts and for one moved duct alike. Counts shapes built, not time,
 * and holds every reused draw to what a viewer that starts from nothing shows.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, shareUnchangedRecords, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import * as textures from "../src/procedural-textures";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

installFirstPartyAddOns();

const FT = 304.8;
const wire = (model: ModelState) => JSON.parse(JSON.stringify(model)) as ModelState;

const sample = copyOfShowcase("sample").elements;

/** Two walls and a row of the same part, all free to move. */
function building(parts: number): Log {
  const pattern = sample["vanity-l1"];
  if (pattern?.kind !== "part") throw new Error("The Showcase no longer has the part this test copies.");
  const log = (elements: ModelState["elements"]) => new Log({ modelId: "redraw", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS });
  const start = log({});
  start.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const row = Array.from({ length: parts }, (_, i) => ({ ...pattern, partition: { ...pattern.partition, level: "Level 1" }, id: `part-${i}`, mark: `P-${i}`, position: { x: 1000 + i * 1500, y: 8000 } }) as BimElement);
  const m = log({ ...start.head.elements, ...Object.fromEntries([sample[pattern.typeId]!, ...row].map(el => [el.id, el])) });
  m.ok({ type: "create_elements", idPrefix: "wall", levelId: "L1", kind: "wall", points: [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 6000 }], size: { thicknessMm: 152, heightMm: 9 * FT } });
  return m;
}

function viewer(): ModelViewer3D {
  const v = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const noop = () => undefined;
  const materials = new Map<string, THREE.Material>();
  Object.assign(v, {
    mode: "3d", cutPlane: null, elevations: DEFAULT_ELEVATIONS, authoredLevels: null, lastAuthored: null,
    nativeRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), travelGhostSelection: null, positionPreview: null,
    nativeEntries: [], nativeEntriesByElement: new Map(), instanceSlotsByElement: new Map(), lastSolids: [],
    selectedRoot: new THREE.Group(), instanceLookup: new Map(), batchedIds: new Set(), solidsById: new Map(),
    hiddenGroups: new Set(), hiddenElements: new Set(), selected: null, selectedOverlayShown: false,
    groupIds: new Set(), groupRoot: new THREE.Group(), displayContext: null, categoryView: null, groundShadowPlane: null,
    markers: new Map(), isolatedLevel: null, palette: new ViewerPalette(),
    material: (...of: unknown[]) => {
      const key = JSON.stringify(of);
      const made = materials.get(key) ?? new THREE.MeshStandardMaterial({ name: key });
      materials.set(key, made);
      return made;
    },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawOverlay: noop, drawPlanSymbols: noop, drawCadUnderlays: noop,
    invalidateShadows: noop, applyClipping: noop, refreshOrbitFallback: async () => undefined,
  });
  return v;
}

const drawnBy = (v: ModelViewer3D) => (v as unknown as { nativeRoot: THREE.Group }).nativeRoot.children as THREE.Mesh[];
const numbers = (geometry: THREE.BufferGeometry) => Object.fromEntries(Object.entries(geometry.attributes)
  .map(([name, attribute]) => [name, Array.from(attribute.array, n => Math.round(n * 1e4) / 1e4)]));
/** Everything a person would see, whatever order it is drawn in: where each body is, its shape, outline and material. */
const picture = (v: ModelViewer3D) => drawnBy(v).map(mesh => ({
  id: mesh.userData.elementId as unknown, group: mesh.userData.group as unknown, at: mesh.position.toArray(), turned: mesh.quaternion.toArray(),
  material: (mesh.material as THREE.Material).name || (mesh.material as THREE.Material).type, shape: numbers(mesh.geometry), index: Array.from(mesh.geometry.index?.array ?? []),
  outlines: mesh.children.map(child => numbers((child as THREE.LineSegments).geometry)),
})).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
function fresh(accepted: ModelState, view = accepted) {
  const v = viewer();
  v.setAuthored(accepted, view);
  return picture(v);
}

/** How many outlines a draw builds; every solid drawn has one. */
function counting() {
  const spy = jest.spyOn(textures, "cleanEdgesGeometry");
  return { built: (draw: () => void) => { spy.mockClear(); draw(); return spy.mock.calls.length; }, stop: () => spy.mockRestore() };
}

/** Main, and a branch from it that both changed: `part-1` once on each side, so both records carry the same version. */
function forked(columns: number) {
  const main = building(columns), branch = building(columns);
  main.ok({ type: "move_elements", ids: ["part-1"], delta: { x: 0, y: 2000 } });
  branch.ok({ type: "move_elements", ids: ["part-1"], delta: { x: 0, y: -900 } });
  branch.ok({ type: "delete_elements", ids: ["part-2"], policy: "refuse" });
  expect(main.head.elements["part-1"]!.version).toBe(branch.head.elements["part-1"]!.version);
  return { main: wire(main.head), branch: wire(branch.head) };
}

test("switching branch builds only the shapes that differ, whatever the size of the model, and shows exactly the new branch", () => {
  const count = counting();
  let bodies = 0;
  try {
    const builds = [6, 30].map(columns => {
      const { main, branch } = forked(columns);
      const v = viewer();
      const first = count.built(() => v.setAuthored(main));
      expect(first).toBeGreaterThan(columns);
      const there = shareUnchangedRecords(main, branch);
      const switched = count.built(() => v.setAuthored(there));
      const onBranch = picture(v);
      const back = shareUnchangedRecords(there, wire(main));
      const returned = count.built(() => v.setAuthored(back));
      const onMain = picture(v);
      // Compared last: a second viewer drawing in between is not what is counted here.
      expect(onBranch).toEqual(fresh(wire(branch)));
      expect(onMain).toEqual(fresh(wire(main)));
      bodies = picture(v).filter(part => part.id === "part-0").length;
      return { switched, returned };
    });
    expect(builds[0]).toEqual({ switched: bodies, returned: 2 * bodies });
    expect(builds[1]).toEqual(builds[0]);
  } finally { count.stop(); }
});

test("parts nobody touched follow their level and their type to where the branch has them", () => {
  const m = building(3);
  const main = wire(m.head);
  const typeId = Object.values(main.elements).find(el => el.kind === "part_type")!.id;
  const raised = building(3);
  raised.ok({ type: "update_level", levelId: "L1", elevationMm: 2500 });
  const retyped = wire(main);
  // Another type under the same id, at the same version.
  const box = Object.values(sample).find(el => el.kind === "part_type" && el.id !== typeId)!;
  Object.assign(retyped.elements, { [typeId]: { ...structuredClone(box), id: typeId, version: main.elements[typeId]!.version } });
  const v = viewer();
  v.setAuthored(main);
  const shown = picture(v);
  let held = main;
  for (const branch of [wire(raised.head), retyped, main]) {
    held = shareUnchangedRecords(held, wire(branch));
    v.setAuthored(held);
    expect(picture(v)).toEqual(fresh(wire(branch)));
    if (branch !== main) expect(picture(v)).not.toEqual(shown);
  }
  expect(picture(v)).toEqual(shown);
});

test("an unsaved edit, a hidden part and a changed wall look the same as in a viewer that starts from nothing", () => {
  const m = building(5);
  const v = viewer();
  const before = m.head;
  v.setAuthored(before);
  m.ok({ type: "move_elements", ids: ["part-3"], delta: { x: 500, y: 0 } });
  // Not saved yet, then saved: the shape is the same, the look is not.
  v.setAuthored(before, m.head);
  expect(picture(v)).toEqual(fresh(before, m.head));
  const provisional = picture(v).find(part => part.id === "part-3")!.material;
  v.setAuthored(m.head);
  expect(picture(v)).toEqual(fresh(m.head));
  expect(picture(v).find(part => part.id === "part-3")!.material).not.toBe(provisional);
  const { hiddenGroups, lastSolids } = v as unknown as { hiddenGroups: Set<string>; lastSolids: { elementId: string; group: string }[] };
  hiddenGroups.add(lastSolids.find(solid => solid.elementId === "part-0")!.group);
  v.setAuthored(m.head);
  expect(picture(v).some(part => part.id === "part-0")).toBe(false);
  hiddenGroups.clear();
  v.setAuthored(m.head);
  expect(picture(v)).toEqual(fresh(m.head));
  m.ok({ type: "move_elements", ids: ["wall-1"], delta: { x: 0, y: -300 } });
  v.setAuthored(m.head);
  expect(picture(v)).toEqual(fresh(m.head));
});

test("a shape is freed once, when nothing draws it any more, and never while it is on screen", () => {
  const { main, branch } = forked(6);
  const v = viewer();
  v.setAuthored(main);
  const freed = new Map<string, number>();
  const watch = () => drawnBy(v).flatMap(mesh => [mesh, ...mesh.children as THREE.Mesh[]]).map(({ geometry }) => {
    if (!freed.has(geometry.uuid)) { freed.set(geometry.uuid, 0); geometry.addEventListener("dispose", () => freed.set(geometry.uuid, freed.get(geometry.uuid)! + 1)); }
    return geometry.uuid;
  });
  let shown = new Set(watch());
  let held = main;
  for (const next of [branch, main, branch]) {
    held = shareUnchangedRecords(held, wire(next));
    v.setAuthored(held);
    const now = new Set(watch());
    for (const id of now) expect(freed.get(id)).toBe(0);
    for (const id of shown) if (!now.has(id)) expect(freed.get(id)).toBe(1);
    shown = now;
  }
});

test("in the Top-down plan, a switch lifts the cut over what differs, not over the whole building", () => {
  const { main, branch } = forked(4);
  const v = viewer();
  v.setAuthored(main);
  Object.assign(v, { mode: "plan", cutPlane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 1) });
  const cut = () => (v as unknown as { cutPlane: THREE.Plane }).cutPlane.constant;
  v.setAuthored(shareUnchangedRecords(main, branch));
  // The part that moved is 1.3 m high and shows; the 2.7 m walls are the same on both.
  expect(cut()).toBeLessThan(1.5);
  // Without shared records everything counts as changed, and the walls lift it.
  v.setAuthored(wire(main));
  expect(cut()).toBeGreaterThan(2);
});
