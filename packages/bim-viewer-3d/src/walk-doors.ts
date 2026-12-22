import type { TravelRange } from "./prism-mesh";
import { cleanEdgesGeometry } from "./procedural-textures";
import { isLineSegments } from "./scene-objects";
import * as THREE from "three";
import type { ColliderSpatialIndex } from "./game-walk";
import { kernelToScene } from "./coords";

const REACH_M = 2.5;
const TRAVEL_SECONDS = 0.42;
const UP = new THREE.Vector3(0, 1, 0);

type TravelRanges = readonly TravelRange[];

interface Leaf {
  readonly id: string;
  readonly mesh: THREE.Mesh;
  readonly closed: THREE.BufferGeometry;
  readonly travel: TravelRanges;
  readonly outline?: { lines: THREE.LineSegments; closed: THREE.BufferGeometry };
}

const leaves = new WeakMap<THREE.Object3D, Leaf>();

/** Only authored moving parts opt in. Closed geometry can be shared by many instances. */
export function registerWalkLeaf(mesh: THREE.Mesh, id: string, travel: TravelRanges): void {
  const lines = mesh.children.find(isLineSegments);
  leaves.set(mesh, { id, mesh, travel, closed: mesh.geometry, outline: lines && { lines, closed: lines.geometry } });
}

function pose({ mesh, closed, travel, outline }: Leaf, fraction: number): void {
  if (fraction === 0) {
    if (mesh.geometry !== closed) mesh.geometry.dispose();
    mesh.geometry = closed;
    if (outline && outline.lines.geometry !== outline.closed) {
      outline.lines.geometry.dispose();
      outline.lines.geometry = outline.closed;
    }
    return;
  }
  // Only the door being operated pays for a private buffer. Always transform
  // from the original positions, including when reversing partway through.
  if (mesh.geometry === closed) mesh.geometry = closed.clone();
  const source = closed.getAttribute("position");
  const positions = mesh.geometry.getAttribute("position");
  const point = new THREE.Vector3();
  const pivot = new THREE.Vector3();
  const shift = new THREE.Vector3();
  for (const { from, to, motion } of travel) {
    let angle = 0;
    shift.set(0, 0, 0);
    if ("shiftMm" in motion) {
      const { x, y, z } = motion.shiftMm;
      shift.set(...kernelToScene(x, y, z)).multiplyScalar(fraction);
    } else {
      const { pivotMm, angleDeg, foldTowardMm } = motion;
      // Prism vertices are relative to the mesh centre, with world axes.
      pivot.set(...kernelToScene(pivotMm.x, pivotMm.y, 0)).sub(mesh.position);
      angle = THREE.MathUtils.degToRad(angleDeg) * fraction;
      if (foldTowardMm) {
        shift.set(...kernelToScene(foldTowardMm.x - pivotMm.x, foldTowardMm.y - pivotMm.y, 0)).multiplyScalar(1 - Math.cos(angle));
      }
    }
    const rotation = new THREE.Quaternion().setFromAxisAngle(UP, angle);
    for (let i = from; i < to; i++) {
      point.fromBufferAttribute(source, i);
      if (angle) point.sub(pivot).applyQuaternion(rotation).add(pivot);
      point.add(shift);
      positions.setXYZ(i, point.x, point.y, point.z);
    }
  }
  positions.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingBox();
  mesh.geometry.computeBoundingSphere();
  if (outline) {
    if (outline.lines.geometry !== outline.closed) outline.lines.geometry.dispose();
    outline.lines.geometry = cleanEdgesGeometry(mesh.geometry);
    if (outline.closed.hasAttribute("lineDistance")) outline.lines.computeLineDistances();
  }
}

interface Travel {
  progress: number;
  opening: boolean;
}

/** Use the same meshes for rendering, picking and collision. The index covers
 * their travel once, so only moving leaves need work during a frame. */
export class WalkDoors {
  private readonly groups = new Map<string, Leaf[]>();
  private readonly states = new Map<string, Travel>();
  private readonly moving = new Set<string>();

  beginIndex(): void {
    for (const id of this.states.keys()) {
      for (const leaf of this.groups.get(id) ?? []) pose(leaf, 0);
    }
    this.groups.clear();
  }

  index(mesh: THREE.Mesh, box: THREE.Box3): void {
    const leaf = leaves.get(mesh);
    if (!leaf) return;
    const { id, travel } = leaf;
    const group = this.groups.get(id) ?? [];
    group.push(leaf);
    this.groups.set(id, group);

    // Conservative swept bounds. Collision still raycasts the exact live triangles.
    const closed = box.clone();
    for (const motion of new Set(travel.map(range => range.motion))) {
      if ("shiftMm" in motion) {
        const { x, y, z } = motion.shiftMm;
        box.union(closed.clone().translate(new THREE.Vector3(...kernelToScene(x, y, z))));
        continue;
      }
      const [x, , z] = kernelToScene(motion.pivotMm.x, motion.pivotMm.y, 0);
      const r = Math.hypot(Math.max(x - closed.min.x, closed.max.x - x), Math.max(z - closed.min.z, closed.max.z - z));
      box.expandByPoint(new THREE.Vector3(x - r, closed.min.y, z - r));
      box.expandByPoint(new THREE.Vector3(x + r, closed.max.y, z + r));
    }
    const state = this.states.get(id);
    if (state) pose(leaf, THREE.MathUtils.smoothstep(state.progress, 0, 1));
  }

  toggle(camera: THREE.PerspectiveCamera, index: ColliderSpatialIndex): void {
    const nearby = index.query(camera.position.x, camera.position.z, REACH_M);
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const ray = new THREE.Raycaster(camera.position.clone(), direction, 0, REACH_M);
    // Keep the empty doorway targetable from either side. Closed copies
    // are only raycast here, never rendered or included in collision.
    const targets = nearby.slice();
    for (const object of nearby) {
      const leaf = leaves.get(object);
      if (!leaf || !this.states.has(leaf.id)) continue;
      const proxy = new THREE.Mesh(leaf.closed, leaf.mesh.material);
      proxy.matrixWorld.copy(leaf.mesh.matrixWorld);
      leaves.set(proxy, leaf);
      targets.push(proxy);
    }
    // A sight line exactly down the centre of a pair can pass through its
    // 3 mm meeting gap. Sample either side, respecting nearer obstructions.
    const right = new THREE.Vector3().crossVectors(direction, UP).normalize();
    let closest = Infinity;
    let target: Leaf | undefined;
    for (const offset of [0, -0.005, 0.005]) {
      ray.ray.origin.copy(camera.position).addScaledVector(right, offset);
      const hit = ray.intersectObjects(targets, false)[0];
      if (hit && hit.distance < closest) {
        closest = hit.distance;
        target = leaves.get(hit.object);
      }
    }
    if (!target) return;
    const { id } = target;
    const state = this.states.get(id) ?? { progress: 0, opening: false };
    state.opening = !state.opening;
    this.states.set(id, state);
    this.moving.add(id);
  }

  step(dt: number): boolean {
    const changed = this.moving.size > 0;
    for (const id of this.moving) {
      const state = this.states.get(id);
      if (!state) continue;
      state.progress = THREE.MathUtils.clamp(state.progress + (state.opening ? dt : -dt) / TRAVEL_SECONDS, 0, 1);
      const fraction = THREE.MathUtils.smoothstep(state.progress, 0, 1);
      for (const leaf of this.groups.get(id) ?? []) pose(leaf, fraction);
      if (state.progress === 0 || state.progress === 1) this.moving.delete(id);
      if (state.progress === 0) this.states.delete(id);
    }
    return changed;
  }

  reset(): boolean {
    const changed = this.states.size > 0;
    this.beginIndex();
    this.states.clear();
    this.moving.clear();
    return changed;
  }
}
