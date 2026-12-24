/**
 * @jest-environment node
 *
 * Driving a part while walking: getting on, steering it with collisions,
 * working its joints, getting off beside it, and everything back at the end.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, partDefinition, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type ModelState, type PartDrive, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { WalkPlay } from "../src/walk-play";

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  // Just enough of a page for its keys. The part kernel loads its shapes in Node.
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
});
afterAll(() => {
  setPartMeshProvider(null);
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "Element");
});

const running: (() => void)[] = [];
const stopAll = () => { for (const stop of running.splice(0)) stop(); };
afterEach(stopAll);

const HOW: PartDrive = {
  name: "Truck", seat: { x: 0, y: -200, z: 800 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 4000, turnDegPerSec: 90,
  controls: [{ name: "Forks", param: "lift", perSecond: 1000 }],
};

/** A 1 m by 2 m body with a 1 m plate out in front of it that lifts 1.5 m. Forward is its y. */
function truck(drive: PartDrive = HOW): PartTypeDefinition {
  const box = (id: string, [x0, y0, x1, y1]: readonly [number, number, number, number], start: number, end: number) => ({
    sketch: { id, name: id, plane: "base", points: [{ id: `${id}_a`, u: x0, v: y0 }, { id: `${id}_b`, u: x1, v: y0 }, { id: `${id}_c`, u: x1, v: y1 }, { id: `${id}_d`, u: x0, v: y1 }],
      entities: [{ kind: "rectangle" as const, id: `${id}_e`, corners: [`${id}_a`, `${id}_b`, `${id}_c`, `${id}_d`] as [string, string, string, string] }],
      constraints: [{ kind: "fix" as const, point: `${id}_a`, u: x0, v: y0 }, { kind: "fix" as const, point: `${id}_c`, u: x1, v: y1 }] },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude" as const, id: `${id}_s`, name: id, operation: "join" as const, profile: `${id}_p`, start, end },
  });
  const all = [box("body", [-500, -1000, 500, 1000], 100, 1000), box("plate", [-400, 1000, 400, 2000], 150, 250)];
  return partDefinition("Test", {
    typeName: "Truck", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
    instanceParams: [{ name: "lift", label: "Lift", kind: "length", unit: "mm", min: 0, max: 1500, default: 0 }],
    source: { kind: "builtin", libraryVersion: "test" }, behaviors: [{ kind: "drive", ...drive }],
    model: {
      schema: 3, id: "truck", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: all.map((p) => p.sketch), profiles: all.map((p) => p.profile), features: all.map((p) => p.feature),
      bodies: [{ id: "forks", name: "Forks", features: ["plate_s"] }],
      joints: [{ kind: "prismatic", id: "mast", name: "Mast", parent: "ground", child: "forks", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "lift" } }],
    },
  });
}

function meshOf(solid: Solid): THREE.Mesh {
  if (!solid.mesh) throw new Error("the part should be drawn as a mesh");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

function block(size: readonly [number, number, number], at: readonly [number, number, number]): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...at);
  return mesh;
}

type Key = "W" | "A" | "S" | "D" | "R" | "F" | "Space";

/** The truck at the origin, its front toward -z, and a person at its left side facing it. */
function yard(obstacles: readonly THREE.Mesh[] = [], place: { readonly drive?: PartDrive; readonly mount?: "on_side"; readonly floor?: readonly [number, number]; /** This many more of them, far away. */ readonly parked?: number } = {}) {
  // One walk has the keys at a time.
  stopAll();
  let model: ModelState = { modelId: "walk-drive", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const definition = truck(place.drive);
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const,
    { type: "place_part", partId: "truck", typeId: "truck-type", partType: definition, levelId: "L1", position: { x: 0, y: 0 }, mark: "T-1", ...(place.mount ? { mount: place.mount } : {}) } as const,
    ...Array.from({ length: place.parked ?? 0 }, (_, i) => ({ type: "place_part", partId: `parked-${i}`, typeId: "truck-type", levelId: "L1", position: { x: 100_000 + 4000 * i, y: 0 }, mark: `P-${i}` }) as const),
  ]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const still = new THREE.Group();
  const [far, middle] = place.floor ?? [80, 0];
  const world = [block([80, 0.1, far], [0, -0.05, middle]), ...obstacles];
  const draw = () => { for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  const settled = jest.fn();
  let reads = 0;
  const play = new WalkPlay({
    part: (id) => {
      reads++;
      const part = model.elements[asElementId(id)];
      const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled,
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(-1.8, 1.65, 0.3);
  camera.lookAt(0, 0.7, 0.3);
  const walk = new GameWalkController();
  walk.start(camera, null, () => [still, ...world]);
  running.push(() => { play.stop(); walk.stop(); });
  const press = (type: "keydown" | "keyup", key: Key) => {
    window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: key === "Space" ? key : `Key${key}`, key }));
  };
  const tick = (seconds: number, ...keys: Key[]) => {
    for (const key of keys) press("keydown", key);
    for (let t = 0; t < seconds - 1e-9; t += 0.02) { walk.step(0.02); play.step(0.02, walk, camera); }
    for (const key of keys) press("keyup", key);
  };
  const where = () => {
    const box = new THREE.Box3();
    for (const mesh of play.root.children) box.expandByObject(mesh, true);
    return box;
  };
  tick(0.1);
  return { play, walk, camera, still, settled, reads: () => reads, tick, where, use: () => play.use(walk, camera), model: () => model, redraw: () => { still.clear(); draw(); walk.invalidateColliders(); play.redraw(walk); },
    remove: () => { model = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "truck")) }; } };
}

describe("driving a part while walking", () => {
  it("is a part type the model accepts", () => expect(partTypeIssues(truck())).toEqual([]));

  it("gets on, drives off with the person in the seat, and leaves the model alone", () => {
    const { play, camera, still, tick, where, use, model } = yard();
    const before = JSON.stringify(model());
    expect(play.current()).toMatchObject({ partId: "truck", name: "Truck", action: "Drive" });
    expect(use()).toMatchObject({ local: true });
    expect(play.driving()).toBe("Truck");
    tick(0.6);
    expect(play.current()).toMatchObject({ name: "Truck · R / F Forks · Space Brake", action: "Get off" });
    expect(still.children.some((o) => o.visible)).toBe(false);
    // The seat is 200 mm behind its middle, and eyes are 780 mm above it.
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.y).toBeCloseTo(1.58);
    expect(camera.position.z).toBeCloseTo(0.2);
    expect(camera.getWorldDirection(new THREE.Vector3()).z).toBeCloseTo(-1);
    const start = where();
    tick(2, "W");
    const gone = where().min.z - start.min.z;
    expect(gone).toBeLessThan(-5);
    expect(camera.position.z - 0.2).toBeCloseTo(gone, 3);
    expect(where().min.y).toBeCloseTo(0.1);
    expect(JSON.stringify(model())).toBe(before);
  });

  it("steers left with A, and the view turns with it", () => {
    const { camera, tick, use, where } = yard();
    use();
    tick(1.2, "W", "A");
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    expect(ahead.x).toBeLessThan(-0.5);
    expect(where().getCenter(new THREE.Vector3()).x).toBeLessThan(-0.5);
  });

  it("stops at a wall, a post thinner than one frame's travel, and a wall behind", () => {
    for (const [obstacle, key, end, at] of [
      [block([10, 3, 0.2], [0, 1.5, -8]), "W", "min", -7.9],
      [block([0.05, 3, 0.05], [0.2, 1.5, -8]), "W", "min", -7.975],
      [block([10, 3, 0.2], [0, 1.5, 6]), "S", "max", 5.9],
    ] as const) {
      const { tick, use, where } = yard([obstacle]);
      use();
      tick(6, key);
      const stopped = where()[end].z;
      expect(Math.abs(stopped)).toBeLessThanOrEqual(Math.abs(at) + 0.025);
      expect(Math.abs(stopped)).toBeGreaterThan(Math.abs(at) - 0.25);
    }
  });

  it("climbs a ramp, and won't drive off an edge or up a kerb", () => {
    const ramp = block([6, 0.1, 10], [0, 0, 0]);
    ramp.rotation.x = 0.1;
    ramp.position.set(0, 0.5 - 0.05, -7.5);
    const up = yard([ramp]);
    up.use();
    up.tick(2.6, "W");
    expect(up.camera.position.y).toBeGreaterThan(1.75);
    for (const [obstacles, place] of [[[], { floor: [14, 2] }], [[block([10, 0.4, 5], [0, 0.2, -8])], {}]] as const) {
      const over = yard(obstacles, place);
      over.use();
      over.tick(6, "W");
      expect(over.camera.position.y).toBeCloseTo(1.58, 1);
      expect(over.where().min.z).toBeGreaterThan(-8);
    }
  });

  it("raises the forks while R is held, and stops them under something", () => {
    const { tick, use, where, model } = yard();
    use();
    tick(0.5, "R");
    expect(where().max.y).toBeCloseTo(1);
    tick(0.7, "R");
    expect(where().max.y).toBeGreaterThan(1.35);
    tick(3, "R");
    expect(where().max.y).toBeCloseTo(1.75);
    tick(3, "F");
    expect(where().max.y).toBeCloseTo(1);
    const part = model().elements[asElementId("truck")];
    expect(part?.kind === "part" ? part.values : null).not.toHaveProperty("lift");

    const under = yard([block([4, 0.1, 1.5], [0, 1.3, -2.2])]);
    under.use();
    under.tick(3, "R");
    expect(under.where().max.y).toBeLessThan(1.3);
    expect(under.where().max.y).toBeGreaterThan(1.1);
  });

  it("gets off beside it on the clear side, where a person then walks, and it stays there", () => {
    const { play, walk, camera, tick, use, where } = yard([block([0.2, 3, 60], [-0.9, 1.5, -30])]);
    use();
    tick(2, "W");
    expect(use()).toMatchObject({ state: 0, local: true });
    expect(play.driving()).toBeNull();
    const left = where();
    expect(camera.position.x).toBeGreaterThan(left.max.x + 0.2);
    expect(camera.position.y).toBeCloseTo(1.65);
    tick(0.5);
    expect(camera.position.y).toBeCloseTo(1.65);
    // It is solid where it was left: a ray across its body meets it.
    const { x, z } = left.getCenter(new THREE.Vector3());
    const meets = new THREE.Raycaster(new THREE.Vector3(x + 3, 0.6, z + 0.5), new THREE.Vector3(-1, 0, 0), 0, 3);
    expect(meets.intersectObjects(walk.collidersNear(x, z, 4), false).length).toBeGreaterThan(0);
    play.stop();
  });

  it("won't let a person off with no room anywhere, or turn them out of the seat", () => {
    const { play, walk, tick, use } = yard();
    use();
    tick(0.5);
    jest.spyOn(walk, "collidersNear").mockReturnValue([]);
    expect(use()).toBeNull();
    expect(play.driving()).toBe("Truck");
  });

  it("puts it back when the walk ends", () => {
    const { play, tick, use, still } = yard();
    use();
    tick(2, "W");
    play.stop();
    expect(play.root.children).toHaveLength(0);
    expect(still.children.every((o) => o.visible)).toBe(true);
    expect(play.driving()).toBeNull();
  });

  it("keeps its place when the model is drawn again, and sets the person down if it is deleted", () => {
    const { play, walk, camera, tick, use, where, redraw, remove } = yard();
    use();
    tick(2, "W");
    tick(3, "Space");
    const at = where().min.z;
    redraw();
    expect(where().min.z).toBeCloseTo(at);
    expect(play.driving()).toBe("Truck");
    remove();
    redraw();
    expect(play.driving()).toBeNull();
    tick(1);
    expect(walk.isRiding()).toBe(false);
    expect(camera.position.y).toBeCloseTo(1.65);
  });

  it("is offered through an open side of it, but not through a wall", () => {
    const look = ({ camera, tick, play }: ReturnType<typeof yard>) => {
      // Over the plate, through nothing of the truck, to the floor beyond.
      camera.position.set(-1.8, 1.65, -1.5);
      camera.lookAt(0, 0.7, -1.5);
      tick(0.2);
      return play.current()?.name ?? null;
    };
    expect(look(yard())).toBe("Truck");
    expect(look(yard([block([0.05, 3, 6], [-1, 1.5, 0])]))).toBeNull();
    const hidden = yard();
    hidden.still.clear();
    hidden.walk.invalidateColliders();
    expect(look(hidden)).toBeNull();
  });

  it("offers nothing on a part lying on its side", () => {
    const { use, play } = yard([], { mount: "on_side" });
    expect(use()).toBeNull();
    expect(play.driving()).toBeNull();
  });

  it("casts no stale shadow while it rolls, and settles once it stops", () => {
    const { play, tick, use, settled } = yard();
    use();
    tick(0.1);
    const casting = () => play.root.children.map((mesh) => mesh.castShadow);
    settled.mockClear();
    tick(1, "W");
    expect(settled).toHaveBeenCalledTimes(1);
    expect(casting()).toEqual(casting().map(() => false));
    tick(3, "Space");
    expect(settled).toHaveBeenCalledTimes(2);
    expect(casting()).toEqual(casting().map(() => true));
  });

  it("moves nothing, and asks for no drawing, while it stands still with someone in it", () => {
    const { play, walk, camera, tick, use } = yard();
    use();
    tick(1);
    walk.step(0.02);
    expect(play.step(0.02, walk, camera)).toBe(false);
  });

  it("looks only at the parts to drive that are near, however many the model holds", () => {
    const cost = (parked: number) => {
      const { play, reads, tick } = yard([], { parked });
      expect(play.current()).toMatchObject({ partId: "truck" });
      const before = reads();
      tick(2);
      return reads() - before;
    };
    expect(cost(60)).toBe(cost(0));
  });
});
