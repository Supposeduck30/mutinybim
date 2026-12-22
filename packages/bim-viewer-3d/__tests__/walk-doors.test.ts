/** @jest-environment jsdom */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ColliderSpatialIndex, GameWalkController, resolveHorizontalSlide } from "../src/game-walk";
import { elementSolids } from "../src/native-geometry";
import { registerWalkLeaf } from "../src/walk-doors";

installFirstPartyAddOns();

function fixture(operation: string, curtain = false, pocket = false) {
  const m = twoLevels("walk-doors");
  m.ok({
    type: "create_element", elementId: "wall", kind: "wall", levelId: "L1",
    size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4800, y: 0 } },
    ...(curtain ? { values: { "architecture.wall_function": "CURTAIN" } } : {}),
  });
  m.ok({
    type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall",
    mark: "D", s: 2400, side: -1, size: { widthMm: 1800, heightMm: 2100 },
    values: { "architecture.door_operation": operation, "architecture.door_pocket": pocket,
      "architecture.glazed_leaf": operation === "SINGLE_SWING_RIGHT" },
  });
  const moving: THREE.Mesh[] = [];
  const bodies: THREE.Mesh[] = ["wall", "door"].flatMap(id => elementSolids(m.head.elements[id]!, undefined, m.head).map(s => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(s.mesh!.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(s.mesh!.indices, 1));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.position.set(...s.center);
    if (s.mesh?.travel) {
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry)));
      registerWalkLeaf(mesh, id, s.mesh.travel);
      moving.push(mesh);
    }
    return mesh;
  }));
  const original = moving.map(mesh => mesh.geometry);
  const closed = () => moving.every((mesh, i) => mesh.geometry === original[i]);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(2.4, 1.65, 2);
  const walk = new GameWalkController();
  walk.start(camera, null, () => bodies);
  const advance = (n = 6) => {
    for (let i = 0; i < n; i++) walk.step(0.1);
  };
  const use = (options: KeyboardEventInit = {}, target: EventTarget = window) => {
    target.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE", bubbles: true, ...options }));
    advance();
  };
  const sweep = (origin: THREE.Vector3, delta: THREE.Vector3) => {
    // The live controller indexes meshes, excluding decorative line segments.
    const index = new ColliderSpatialIndex();
    index.rebuild(bodies);
    return resolveHorizontalSlide(origin, delta, bodies, 0.32, index);
  };
  return { camera, walk, advance, use, moving, bodies, closed, sweep };
}

it("opens both leaves across the meeting gap, walks through a storefront, and closes from inside", () => {
  const { camera, walk, advance, use, moving, closed } = fixture("DOUBLE_DOOR_SINGLE_SWING", true);
  try {
    expect(moving).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    advance(10);
    expect(camera.position.z).toBeCloseTo(0.421, 2);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    advance();
    use();
    expect(closed()).toBe(false);
    const bounds = new THREE.Box3().setFromObject(moving[0]!);
    expect(bounds.max.z).toBeCloseTo(0.9485);
    walk.invalidateColliders();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    advance(5);
    expect(camera.position.z).toBeLessThan(-0.5);
    camera.lookAt(2.4, 1.65, 0);
    walk.resetFromCamera();
    use();
    expect(closed()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    advance(9);
    expect(camera.position.z).toBeLessThan(-0.2);
  } finally {
    walk.stop();
  }
});

it("respects range, obstructions, input focus and repeat, then restores rails and glass on exit", () => {
  const { camera, walk, use, moving, bodies, closed, sweep } = fixture("SINGLE_SWING_RIGHT");
  const input = document.body.appendChild(document.createElement("input"));
  try {
    expect(moving).toHaveLength(2);
    camera.position.z = 4;
    use();
    expect(closed()).toBe(true);
    camera.position.z = 2;
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1));
    blocker.position.set(2.4, 1, 1);
    bodies.push(blocker);
    walk.invalidateColliders();
    use();
    expect(closed()).toBe(true);
    blocker.visible = false;
    walk.invalidateColliders();
    use({}, input);
    expect(closed()).toBe(true);
    use({ ctrlKey: true });
    expect(closed()).toBe(true);
    use();
    use({ repeat: true });
    const glass = new THREE.Box3().setFromObject(moving[1]!);
    expect(glass.getCenter(new THREE.Vector3()).x).toBeCloseTo(3.2275);
    // The open leaf is still a physical obstacle perpendicular to the wall.
    expect(sweep(camera.position.clone().setZ(1), new THREE.Vector3(2, 0, 0)).x).toBeCloseTo(0.5035, 2);
  } finally {
    input.remove();
    walk.stop();
  }
  expect(closed()).toBe(true);
});

it("reverses mid-swing without moving the camera or altering shared closed geometry", () => {
  const { walk, camera, moving, advance, closed } = fixture("SINGLE_SWING_LEFT");
  try {
    const mesh = moving[0]!;
    const original = mesh.geometry;
    const vertices = original.getAttribute("position").array.slice();
    const eye = camera.position.clone();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
    advance(2);
    expect(closed()).toBe(false);
    expect(mesh.geometry.boundingBox?.max.z).toBeGreaterThan(0.5);
    expect(original.getAttribute("position").array).toEqual(vertices);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
    advance();
    expect(closed()).toBe(true);
    expect(camera.position).toEqual(eye);
  } finally {
    walk.stop();
  }
});

it.each([
  ["SLIDING_TO_LEFT", true], ["DOUBLE_DOOR_SLIDING", false], ["FOLDING_TO_RIGHT", false],
  ["DOUBLE_DOOR_FOLDING", false], ["ROLLINGUP", false],
] as const)("clears the centre of %s and can target the empty opening", (op, pocket) => {
  const { camera, walk, use, sweep } = fixture(op, false, pocket);
  const through = () => sweep(camera.position, new THREE.Vector3(0, 0, -3)).z;
  try {
    expect(through()).toBeGreaterThan(-2);
    use();
    expect(through()).toBeCloseTo(-3);
    use();
    expect(through()).toBeGreaterThan(-2);
  } finally {
    walk.stop();
  }
});
