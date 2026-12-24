import * as THREE from "three";
import { DEFAULT_DRIVE_FORWARD_DEG, DRIVE_START, DRIVER_EYE_MM, stepDrive, type DriveInput, type DrivePose, type DriveState, type PartDrive } from "@permitzip/bim-kernel";

const MM = 0.001;
/** A driven part rolls up or down this much at once: a threshold, a ramp's start. More is a kerb or an edge. */
const STEP_M = 0.2;
/** How close to the floor a body is tested. Lower than this it rolls over things. */
const LOW_M = 0.12;
/** Bodies drawn this close to something may touch it. */
const TOUCH_M = 0.02;
const LEVEL_RATE = 14;
const DOWN = new THREE.Vector3(0, -1, 0);
const RAY = new THREE.Raycaster();
const FROM = new THREE.Vector3();
const TO = new THREE.Vector3();
const ALONG = new THREE.Vector3();
const TO_LOCAL = new THREE.Matrix4();

/** A driven part's bodies as the scene has them where the part was placed. */
export interface DrivenBodies {
  /** The part's own frame, millimetres, to the scene. Null when nothing of it is drawn. */
  readonly partToScene: THREE.Matrix4 | null;
  /** One box for each body as it is posed now, in scene axes turned by `sceneToFrame`. */
  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[];
}

/**
 * One part someone has driven in this walk: where it is, what it would run
 * into, and the move that carries its drawing there. The motion itself is the
 * kernel's `stepDrive`.
 *
 * Its frame has x ahead, y up and z to the right, in metres, from where the
 * part was placed.
 */
export class DrivenPart {
  state: DriveState = DRIVE_START;
  /** Takes the part's drawing from where it was placed to where it is. */
  readonly carry = new THREE.Matrix4();
  private readonly frame = new THREE.Matrix4();
  private readonly unframe = new THREE.Matrix4();
  private readonly here = new THREE.Matrix4();
  private readonly eyeAt = new THREE.Vector3();
  private boxes: THREE.Box3[] = [];
  private readonly outline = new THREE.Box3();
  private back = -0.5;
  private front = 0.5;
  /** Floor heights under it, front and back, in its frame. Drawn easing toward them. */
  private readonly floor = { front: 0, back: 0 };
  private readonly drawn = { front: 0, back: 0 };
  /** It was placed over nothing, so it stays level. */
  private floating = false;
  /** It started inside something: it may move until it is clear. */
  private wedged = false;

  private constructor(readonly id: string, readonly drive: PartDrive) {}

  /** Null for a part that isn't drawn, or doesn't stand upright. */
  static of(id: string, drive: PartDrive, bodies: DrivenBodies): DrivenPart | null {
    const part = new DrivenPart(id, drive);
    return part.fit(bodies) ? part : null;
  }

  /** Read its place and bodies again: the model was redrawn, or a control moved a body. */
  fit(bodies: DrivenBodies): boolean {
    const { partToScene } = bodies;
    if (!partToScene) return false;
    const forward = THREE.MathUtils.degToRad(this.drive.forwardDeg ?? DEFAULT_DRIVE_FORWARD_DEG);
    const origin = new THREE.Vector3().applyMatrix4(partToScene);
    const up = new THREE.Vector3(0, 0, 1000).applyMatrix4(partToScene).sub(origin);
    if (up.y < 0.99) return false;
    const ahead = new THREE.Vector3(Math.cos(forward) * 1000, Math.sin(forward) * 1000, 0).applyMatrix4(partToScene).sub(origin).setY(0).normalize();
    this.frame.makeBasis(ahead, new THREE.Vector3(0, 1, 0), new THREE.Vector3().crossVectors(ahead, THREE.Object3D.DEFAULT_UP)).setPosition(origin);
    this.unframe.copy(this.frame).invert();
    const { x, y, z } = this.drive.seat;
    this.eyeAt.set(x, y, z + DRIVER_EYE_MM).applyMatrix4(partToScene).applyMatrix4(this.unframe);
    this.boxes = bodies.boxes(this.unframe).filter((box) => !box.isEmpty());
    const all = this.outline.makeEmpty();
    for (const box of this.boxes) all.union(box);
    if (all.isEmpty()) return false;
    const length = all.max.x - all.min.x;
    this.back = all.min.x + 0.2 * length;
    this.front = all.min.x + 0.6 * length;
    this.place(this.state);
    return true;
  }

  /** Take stock of what is around it before the first move. */
  start(near: (radius: number) => THREE.Object3D[]): void {
    const around = near(this.reach());
    this.state = { ...this.state, speedMmPerSec: 0 };
    this.floating = !this.floorUnder(this.state, around);
    this.wedged = !this.clearAt(this.state, around);
    this.settleFloor(this.state, around);
  }

  /** How far from its middle anything it could touch in one step can be. */
  reach(): number {
    let far = 0;
    for (const { min, max } of this.boxes) far = Math.max(far, Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z)));
    return far + 0.5 + this.drive.topSpeedMmPerSec * MM * 0.1;
  }

  /** The driver's eyes in the scene. */
  eye(into: THREE.Vector3): THREE.Vector3 {
    return into.copy(this.eyeAt).applyMatrix4(this.here);
  }

  /** The way it faces, as a camera's yaw. */
  yaw(): number {
    const [x = 0, , z = 0] = this.here.elements;
    return Math.atan2(-x, -z);
  }

  /** Its middle at floor level, in the scene. */
  middle(into: THREE.Vector3): THREE.Vector3 {
    return into.set(0, 0, 0).applyMatrix4(this.here);
  }

  /** How far along a look its outline is, windows and open sides included. Null when it is not looked at. */
  lookedAt(ray: THREE.Ray): number | null {
    const local = ray.clone().applyMatrix4(TO_LOCAL.copy(this.here).invert());
    if (this.outline.containsPoint(local.origin)) return 0;
    const at = local.intersectBox(this.outline, FROM);
    return at ? at.distanceTo(local.origin) : null;
  }

  /** Places beside it a person could step down to, nearest the seat first. */
  *beside(clearM: number): Generator<THREE.Vector3> {
    const all = this.outline;
    const left = all.min.z - clearM;
    const right = all.max.z + clearM;
    const spots = [[this.eyeAt.x, left], [this.eyeAt.x, right], [this.back, left], [this.back, right], [this.front, left], [this.front, right], [all.min.x - clearM, 0], [all.max.x + clearM, 0]] as const;
    for (const [x, z] of spots) yield new THREE.Vector3(x, 0, z).applyMatrix4(this.here);
  }

  /** Move for one frame. True when it went anywhere or is still settling on the floor. `near` reads what is around its middle. */
  step(input: DriveInput, seconds: number, near: (radius: number) => THREE.Object3D[]): boolean {
    const before = this.state;
    const idle = before.speedMmPerSec === 0 && input.throttle === 0 && input.steer === 0;
    if (!idle) {
      const around = near(this.reach());
      this.state = stepDrive(this.drive, before, input, seconds, (pose) => this.fits(pose, around));
      if (this.state !== before) this.settleFloor(this.state, around);
    }
    const share = 1 - Math.exp(-seconds * LEVEL_RATE);
    let settling = false;
    for (const end of ["front", "back"] as const) {
      const off = this.floor[end] - this.drawn[end];
      if (off === 0) continue;
      settling = true;
      this.drawn[end] = Math.abs(off) < 1e-4 ? this.floor[end] : this.drawn[end] + off * share;
    }
    if (this.state === before && !settling) return false;
    this.place(this.state);
    return true;
  }

  /** Whether it fits where it is, with its bodies as they are posed now. */
  fitsHere(near: (radius: number) => THREE.Object3D[]): boolean {
    return this.wedged || this.clearAt(this.state, near(this.reach()));
  }

  private fits(pose: DrivePose, near: THREE.Object3D[]): boolean {
    if (!this.floating && !this.floorUnder(pose, near)) return false;
    const clear = this.clearAt(pose, near);
    if (clear) this.wedged = false;
    return clear || this.wedged;
  }

  /** A point in its frame, at `pose` and `up` above the floor there, in the scene. */
  private at(pose: DrivePose, x: number, up: number, z: number, into: THREE.Vector3): THREE.Vector3 {
    const turn = THREE.MathUtils.degToRad(pose.headingDeg);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    return into.set(pose.xMm * MM + x * cos + z * sin, this.level(this.floor, x) + up, -pose.yMm * MM - x * sin + z * cos).applyMatrix4(this.frame);
  }

  private level(ends: { readonly front: number; readonly back: number }, x: number): number {
    return ends.back + ((ends.front - ends.back) * (x - this.back)) / (this.front - this.back);
  }

  private floorAt(pose: DrivePose, x: number, z: number, near: THREE.Object3D[]): number | null {
    RAY.set(this.at(pose, x, STEP_M, z, FROM), DOWN);
    RAY.near = 0;
    RAY.far = 2 * STEP_M;
    const hit = RAY.intersectObjects(near, false)[0];
    return hit ? hit.point.applyMatrix4(this.unframe).y : null;
  }

  private floorUnder(pose: DrivePose, near: THREE.Object3D[]): boolean {
    return this.floorAt(pose, this.front, 0, near) !== null && this.floorAt(pose, this.back, 0, near) !== null;
  }

  private settleFloor(pose: DrivePose, near: THREE.Object3D[]): void {
    if (this.floating) return;
    const front = this.floorAt(pose, this.front, 0, near);
    const back = this.floorAt(pose, this.back, 0, near);
    if (front !== null) this.floor.front = front;
    if (back !== null) this.floor.back = back;
  }

  /** Rays round the edge of each body, and across it, low, middle and high. */
  private clearAt(pose: DrivePose, near: THREE.Object3D[]): boolean {
    if (near.length === 0) return true;
    for (const { min, max } of this.boxes) {
      const low = Math.max(min.y + TOUCH_M, LOW_M);
      const high = max.y - TOUCH_M;
      if (high < low) continue;
      const heights = high - low < 0.3 ? [(low + high) / 2] : [low, (low + high) / 2, high];
      const [x0, x1, z0, z1] = [min.x + TOUCH_M, max.x - TOUCH_M, min.z + TOUCH_M, max.z - TOUCH_M];
      for (const up of heights) {
        if (this.meets(pose, x0, z0, x1, z0, up, near) || this.meets(pose, x1, z0, x1, z1, up, near) || this.meets(pose, x1, z1, x0, z1, up, near)
          || this.meets(pose, x0, z1, x0, z0, up, near) || this.meets(pose, x0, z0, x1, z1, up, near)) return false;
      }
    }
    return true;
  }

  private meets(pose: DrivePose, xa: number, za: number, xb: number, zb: number, up: number, near: THREE.Object3D[]): boolean {
    this.at(pose, xa, up, za, FROM);
    ALONG.subVectors(this.at(pose, xb, up, zb, TO), FROM);
    const far = ALONG.length();
    if (far < 1e-6) return false;
    RAY.set(FROM, ALONG.divideScalar(far));
    RAY.near = 0;
    RAY.far = far;
    return RAY.intersectObjects(near, false).length > 0;
  }

  private place(pose: DrivePose): void {
    const pitch = Math.atan2(this.drawn.front - this.drawn.back, this.front - this.back);
    this.here.makeRotationFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(pose.headingDeg), pitch, "YXZ"))
      .setPosition(pose.xMm * MM, this.level(this.drawn, 0), -pose.yMm * MM).premultiply(this.frame);
    this.carry.multiplyMatrices(this.here, this.unframe);
  }
}
