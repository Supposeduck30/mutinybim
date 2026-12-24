import * as THREE from "three";
import { isLineSegments, isMesh } from "./scene-objects";
import {
  bounceSpeedMps,
  driveControls,
  driveOf,
  DRIVE_USE_ID,
  interactionAction,
  INTERACTION_REACH_MM,
  mountPoint,
  partBodyPoses,
  PartPlay,
  playInteractions,
  stepDriveControl,
  type ParamValue,
  type PartInstance,
  type PartDrive,
  type PartTypeDefinition,
  type Usable,
  type UseEvent,
  type UseState,
} from "@permitzip/bim-kernel";
import type { GameWalkController } from "./game-walk";
import type { PartBodySolid } from "./native-geometry";
import { findRoom } from "./walk-climb";
import { DrivenPart } from "./walk-drive";
import { WalkNear, type WalkUsable } from "./walk-near";

const MM = 0.001;
const REACH_M = INTERACTION_REACH_MM * MM;
/** What a walker faces is looked up this often. A person can't read a prompt faster, and a ray each frame would buy nothing. */
const AIM_SECONDS = 0.1;
/** A person standing still is on the same thing as before. */
const FOOT_MOVE_M = 0.02;
const DOWN = new THREE.Vector3(0, -1, 0);
/** Parts to drive are looked at from this far away. Longer than any reach, plus the part itself. */
const NEAR_M = 15;
const BOARD_SECONDS = 0.35;
/** Room between a person getting off and what they got off. */
const BESIDE_M = 0.45;

/** What a person walking could do now: "Open" the "Panel door". */
export interface WalkPrompt {
  readonly partId: string;
  readonly interactionId: string;
  readonly name: string;
  readonly action: string;
  /** Where the walker's hand goes, in the scene. */
  readonly at: THREE.Vector3;
  /** The whole prompt, when it isn't an action and a name. */
  readonly text?: string;
  /** An add-on said what this does, and not the part's own type. */
  readonly contributed?: boolean;
}

/** A part someone used, and the state they sent it to. */
export interface WalkPartUse {
  readonly prompt: WalkPrompt;
  readonly state: number;
  /** Getting on or off something they drive: seen in this walk alone. */
  readonly local?: boolean;
}

interface Ride {
  readonly driven: DrivenPart;
  readonly controls: ReturnType<typeof driveControls>;
  /** Keys held for the controls, by place on the keyboard. */
  readonly held: Set<string>;
  readonly from: THREE.Vector3;
  aboard: number;
  yaw: number;
  rolling: boolean;
  readonly stop: () => void;
}

/** What play needs from the scene that draws the model. */
export interface WalkPlayHost {
  part(id: string): { readonly part: PartInstance; readonly definition: PartTypeDefinition } | null;
  partIds(): Iterable<string>;
  /** What people can do with any element. Absent: only what a part's own type says. Keep the same list while it means the same. */
  usesOf?(id: string): readonly Usable[];
  /** Everything with something to use, when that is more than parts. */
  usableIds?(): Iterable<string>;
  /** Draw something that has a mover of its own where play now has it. */
  move?(id: string, values: Readonly<Record<string, ParamValue>>): void;
  /** Whether the walker is this close to something aimed at from a point; undefined for anything else. */
  near?(id: string, mm: number): boolean | undefined;
  /** What was used, moved by a signal or went back, as it happens. */
  used?(event: UseEvent): void;
  /** The box round an element that isn't a part, in the scene. */
  bounds?(id: string): THREE.Box3 | null;
  /** The part a hit belongs to, null for anything else. */
  partIdOf(hit: THREE.Intersection): string | null;
  /** The part body by body, each as it was drawn. Empty when it can't be drawn that way. */
  solids(part: PartInstance): readonly PartBodySolid[];
  mesh(solid: PartBodySolid): THREE.Mesh;
  /** Hide the part's still drawing. Returns what brings it back; empty when nothing of it is showing. */
  hide(id: string): readonly (() => void)[];
  /** A part came to rest somewhere new, or its drawing was swapped. */
  settled(): void;
}

/** A used part drawn as separate bodies, so moving one is a matrix and no new geometry. */
class Rig {
  readonly meshes: THREE.Mesh[] = [];
  private readonly place = new THREE.Matrix4();
  private readonly unplace: THREE.Matrix4;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  /** Where each mesh is before anything carries the whole part. */
  private readonly posed = new Map<THREE.Mesh, THREE.Matrix4>();
  private carried: THREE.Matrix4 | null = null;
  private restore: readonly (() => void)[] | null = null;

  constructor(private readonly host: WalkPlayHost, readonly part: PartInstance, private readonly definition: PartTypeDefinition) {
    for (const solid of host.solids(part)) {
      const mesh = host.mesh(solid);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.userData.placed = mesh.matrix.clone();
      mesh.userData.bodyId = solid.bodyId;
      this.meshes.push(mesh);
      const body = this.bodies.get(solid.bodyId);
      if (body) body.push(mesh);
      else this.bodies.set(solid.bodyId, [mesh]);
    }
    // The part's own frame (millimetres, Z up) to the frame its meshes are in (metres, Y up), mounted.
    const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
      const [ax, ay, az] = mountPoint(part.mount, axis);
      return new THREE.Vector3(ax, az, -ay).multiplyScalar(MM);
    });
    if (x && y && z) this.place.makeBasis(x, y, z);
    this.unplace = this.place.clone().invert();
  }

  /** Put every body where these values place it. False when the part can't stand there. */
  pose(values: PartInstance["values"]): boolean {
    let poses: ReturnType<typeof partBodyPoses>;
    try {
      poses = partBodyPoses(this.definition, values);
    } catch {
      // A joint at its limit: the part jams where it is.
      return false;
    }
    for (const body of poses) {
      const meshes = this.bodies.get(body.id);
      if (!meshes) continue;
      const moved = new THREE.Matrix4().fromArray(body.transform).premultiply(this.place).multiply(this.unplace);
      for (const mesh of meshes) {
        const placed: unknown = mesh.userData.placed;
        if (placed instanceof THREE.Matrix4) mesh.matrix.multiplyMatrices(placed, moved);
        this.posed.set(mesh, mesh.matrix.clone());
        if (this.carried) mesh.matrix.premultiply(this.carried);
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  /** Move the whole part from where it was placed. Its bodies keep their pose. */
  carry(by: THREE.Matrix4): void {
    this.carried = by;
    for (const mesh of this.meshes) {
      const posed = this.posed.get(mesh);
      if (posed) mesh.matrix.multiplyMatrices(by, posed);
      mesh.updateMatrixWorld(true);
    }
  }

  /** The part's own frame, millimetres, to the scene where it was placed. */
  get partToScene(): THREE.Matrix4 | null {
    const placed: unknown = this.meshes[0]?.userData.placed;
    return placed instanceof THREE.Matrix4 ? new THREE.Matrix4().multiplyMatrices(placed, this.place) : null;
  }

  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[] {
    const to = new THREE.Matrix4();
    return [...this.bodies.values()].map((meshes) => meshes.reduce((box, mesh) => {
      const posed = this.posed.get(mesh);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { boundingBox } = mesh.geometry;
      return posed && boundingBox ? box.union(boundingBox.clone().applyMatrix4(to.multiplyMatrices(sceneToFrame, posed))) : box;
    }, new THREE.Box3()));
  }

  /** A shadow is drawn again only when something settles, so what is rolling has none. */
  castShadows(on: boolean): void {
    for (const mesh of this.meshes) mesh.castShadow = on;
  }

  /** Point `ray` at a spot on its surface from just outside, to ask whether the scene draws it there. */
  touch(ray: THREE.Raycaster): boolean {
    const [mesh] = this.meshes;
    const at = mesh?.geometry.getAttribute("position");
    if (!mesh || !at || at.count < 3) return false;
    const [a, b, c] = [0, 1, 2].map((i) => new THREE.Vector3().fromBufferAttribute(at, mesh.geometry.index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld));
    if (!a || !b || !c) return false;
    const face = new THREE.Triangle(a, b, c);
    const out = face.getNormal(new THREE.Vector3());
    ray.set(face.getMidpoint(new THREE.Vector3()).addScaledVector(out, 0.005), out.negate());
    ray.near = 0;
    ray.far = 0.01;
    return true;
  }

  shown(): boolean {
    return this.restore !== null;
  }

  /** Swap the part's still drawing for this one. False when the part isn't showing. */
  show(root: THREE.Object3D): boolean {
    if (this.restore) return true;
    if (this.meshes.length === 0) return false;
    const restore = this.host.hide(this.part.id);
    if (restore.length === 0) return false;
    this.restore = restore;
    root.add(...this.meshes);
    return true;
  }

  /** `restoreStill` is false when the still drawing has itself been replaced. */
  dispose(restoreStill: boolean): void {
    if (restoreStill) for (const back of this.restore ?? []) back();
    this.restore = null;
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.traverse((o) => {
        if (isMesh(o) || isLineSegments(o)) o.geometry.dispose();
      });
    }
  }
}

/**
 * Using parts while walking: what the walker faces, what they stand on, and
 * the parts now moving. The rules live in the kernel's `PartPlay`; this draws
 * them. Nothing here edits the model, and `stop` puts every part back.
 *
 * Each frame costs the parts in motion, plus one short ray against what is
 * within reach every tenth of a second.
 */
export class WalkPlay {
  readonly root = new THREE.Group();
  play: PartPlay;
  private readonly rigs = new Map<string, Rig>();
  private readonly ray = new THREE.Raycaster();
  private readonly direction = new THREE.Vector3();
  private sinceAim = Infinity;
  private prompt: WalkPrompt | null = null;
  private standable: ReadonlySet<string> | null = null;
  private readonly lastFoot = new THREE.Vector3(Infinity, Infinity, Infinity);
  private standingOn: string | null = null;
  private wasAirborne = false;
  /** Parts driven in this walk, where each was left. */
  private readonly driven = new Map<string, DrivenPart>();
  /** Parts nearby that could be driven. */
  private readonly approached = new Map<string, DrivenPart | null>();
  /** Every part to drive, by where the model has it, on one level: what is near is asked in plan. */
  private drivable: WalkNear<WalkUsable> | null = null;
  private ride: Ride | null = null;
  private readonly eye = new THREE.Vector3();
  private readonly middle = new THREE.Vector3();

  constructor(private readonly host: WalkPlayHost) {
    this.root.name = "walk-play";
    this.play = this.newPlay();
  }

  private newPlay(): PartPlay {
    return new PartPlay((id) => {
      const found = this.host.part(id);
      const uses = this.host.usesOf?.(id);
      if (found) return { definition: found.definition, values: found.part.values, ...(uses ? { uses } : {}) };
      return uses && uses.length > 0 ? { uses, values: {} } : null;
    }, () => this.host.usableIds?.() ?? this.host.partIds(), (event) => this.host.used?.(event));
  }

  private usesOf(id: string): readonly Usable[] {
    if (this.host.usesOf) return this.host.usesOf(id);
    const definition = this.host.part(id)?.definition;
    return definition ? playInteractions(definition) : [];
  }

  /** What the walker would do by pressing the use key now. */
  current(): WalkPrompt | null {
    return this.prompt;
  }

  /** Use what the walker faces. Null when they face nothing they can use. */
  use(walker: GameWalkController, camera: THREE.Camera, delta = 0): WalkPartUse | null {
    const { ride } = this;
    if (ride) return delta || !this.getOff(ride, walker) || !this.prompt ? null : { prompt: this.prompt, state: 0, local: true };
    // The walker may have turned since the last look.
    this.aim(walker, camera);
    const prompt = this.prompt;
    if (prompt?.interactionId === DRIVE_USE_ID) return delta || !this.getOn(prompt.partId, walker, camera) ? null : { prompt, state: 1, local: true };
    const use = prompt && this.interaction(prompt.partId, prompt.interactionId);
    if (!prompt || !use || (delta && !use.level)) return null;
    const to = use.level && this.play.valueOf(prompt.partId, use) + (delta || 1) * use.level.step;
    if (!this.play.use(prompt.partId, prompt.interactionId, to)) return null;
    this.sinceAim = Infinity;
    return { prompt, state: Math.max(use.level ? -Infinity : 0, this.play.valueOf(prompt.partId, use)) };
  }

  /** The name of what the walker is driving, null when they are on their feet. */
  driving(): string | null {
    return this.ride?.driven.drive.name ?? null;
  }

  /** Whether they drove this part, so it is not where the model has it. */
  drove(id: string): boolean {
    return this.driven.has(id);
  }

  private getOn(id: string, walker: GameWalkController, camera: THREE.Camera): boolean {
    const drive = this.driveOf(id);
    const rig = this.rig(id);
    if (!drive || !rig) return false;
    const driven = this.driven.get(id) ?? this.approached.get(id) ?? DrivenPart.of(id, drive, rig);
    if (!driven) return false;
    const shown = rig.shown();
    if (!rig.show(this.root)) return false;
    if (!shown) this.host.settled();
    const held = new Set<string>();
    const press = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey) held.add(e.code); };
    const release = (e: KeyboardEvent) => { held.delete(e.code); };
    const drop = () => held.clear();
    const page = typeof window === "undefined" ? null : window;
    page?.addEventListener("keydown", press);
    page?.addEventListener("keyup", release);
    page?.addEventListener("blur", drop);
    this.driven.set(id, driven);
    this.ride = {
      driven, held, controls: driveControls(drive), from: camera.position.clone(), aboard: 0, yaw: driven.yaw(), rolling: false,
      stop: () => {
        page?.removeEventListener("keydown", press);
        page?.removeEventListener("keyup", release);
        page?.removeEventListener("blur", drop);
      },
    };
    // What it runs into doesn't include itself.
    walker.setMovers(this.movers());
    driven.start((radius) => this.around(driven, walker, radius));
    walker.ride(driven.yaw());
    this.sinceAim = Infinity;
    return true;
  }

  /** Step down beside it, wherever there is room to stand. False when there is none. */
  private getOff(ride: Ride, walker: GameWalkController): boolean {
    const { driven } = ride;
    const { eyeHeight: eyeHeightM = 0 } = walker.pose() ?? {};
    const from = driven.middle(this.middle).clone();
    for (const spot of driven.beside(BESIDE_M)) {
      const near = walker.collidersNear(spot.x, spot.z, spot.distanceTo(from) + 0.5);
      const room = findRoom(near, spot, from, { eyeHeightM, radiusM: 0.3 });
      if (!room) continue;
      walker.stepOff(room);
      this.endRide(walker);
      return true;
    }
    return false;
  }

  private endRide(walker: GameWalkController | null): void {
    const { ride } = this;
    if (!ride) return;
    this.ride = null;
    ride.stop();
    ride.driven.state = { ...ride.driven.state, speedMmPerSec: 0 };
    if (ride.rolling) this.rig(ride.driven.id)?.castShadows(true);
    if (!walker) return;
    if (ride.rolling) this.host.settled();
    walker.setMovers(this.movers());
    walker.unsettle();
    this.sinceAim = Infinity;
  }

  private around(driven: DrivenPart, walker: GameWalkController, radius: number): THREE.Object3D[] {
    const { x, z } = driven.middle(this.middle);
    return walker.collidersNear(x, z, radius);
  }

  /** One frame at the wheel. True when anything moved. */
  private drive(ride: Ride, seconds: number, walker: GameWalkController): boolean {
    const { driven, controls, held } = ride;
    const { id } = driven;
    const rig = this.rig(id);
    if (!rig) return false;
    const near = (radius: number) => this.around(driven, walker, radius);
    let worked = false;
    for (const control of controls) {
      const direction = Number(held.has(`Key${control.keys[0]}`)) - Number(held.has(`Key${control.keys[1]}`));
      const param = direction ? this.host.part(id)?.definition.instanceParams.find((p) => p.name === control.param) : undefined;
      if (param?.min === undefined || param.max === undefined) continue;
      const values = this.play.valuesOf(id);
      const now = values[control.param] ?? param.default;
      const value = typeof now === "number" ? now : param.min;
      const next = stepDriveControl(control, value, direction, seconds, { min: param.min, max: param.max });
      // Something is in its way, or its joints won't go there: it stays.
      if (next === value || !rig.pose({ ...values, [control.param]: next })) continue;
      driven.fit(rig);
      if (driven.fitsHere(near)) {
        this.play.put(id, { [control.param]: next });
        worked = true;
      } else {
        rig.pose(values);
        driven.fit(rig);
      }
    }
    const { throttle, steer, brake } = walker.steering();
    const moved = driven.step({ throttle, steer, brake }, seconds, near);
    if (moved) rig.carry(driven.carry);
    const rolling = driven.state.speedMmPerSec !== 0;
    if (rolling !== ride.rolling) {
      ride.rolling = rolling;
      rig.castShadows(!rolling);
      this.host.settled();
    }
    const boarding = ride.aboard < 1;
    if (!moved && !boarding) return worked;
    ride.aboard = Math.min(1, ride.aboard + seconds / BOARD_SECONDS);
    const yaw = driven.yaw();
    walker.carry(driven.eye(this.eye).lerpVectors(ride.from, this.eye, THREE.MathUtils.smoothstep(ride.aboard, 0, 1)), yaw - ride.yaw);
    ride.yaw = yaw;
    return true;
  }

  /** Someone else in the walk used a part: move it here too. Refused unless it is within their reach. */
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3, reached?: readonly UseState[]): boolean {
    if (this.interaction(id, interactionId)?.trigger !== "use" || !this.near(id, eye)) return false;
    return this.play.use(id, interactionId, state, "peer", reached);
  }

  private driveOf(id: string): PartDrive | null {
    const definition = this.host.part(id)?.definition;
    return definition ? driveOf(definition) : null;
  }

  private interaction(id: string, interactionId: string): Usable | undefined {
    return this.usesOf(id).find((i) => i.id === interactionId);
  }

  private near(id: string, eye: THREE.Vector3, reach = REACH_M + 0.5): boolean {
    const box = this.host.bounds?.(id)?.clone() ?? new THREE.Box3();
    for (const mesh of this.rig(id)?.meshes ?? []) {
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    return !box.isEmpty() && box.distanceToPoint(eye) <= reach;
  }

  /** Advance one frame. True when something drawn changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.Camera): boolean {
    // Leaving for somewhere else gets off first.
    if (this.ride && !walker.isRiding()) this.endRide(walker);
    const drove = this.ride ? this.drive(this.ride, seconds, walker) : false;
    this.stand(walker);
    const { moved, settled } = this.play.step(seconds, (id, mm) => this.host.near?.(id, mm) ?? this.near(id, camera.position, mm * MM));
    const drawn = moved.filter((id) => this.draw(id));
    if (drawn.length > 0) {
      walker.setMovers(this.movers());
      // What moved may be what the walker stands on.
      walker.unsettle();
    }
    if (settled && drawn.length > 0) this.host.settled();
    this.sinceAim += seconds;
    if (this.sinceAim >= AIM_SECONDS) this.aim(walker, camera);
    return drove || moved.length > 0;
  }

  /** The model was drawn again: put the parts still in use back where play has them. */
  redraw(walker: GameWalkController): void {
    for (const rig of this.rigs.values()) rig.dispose(false);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.play.modelChanged();
    this.approached.clear();
    this.drivable = null;
    for (const [id, driven] of this.driven) {
      const rig = this.driveOf(id) === driven.drive ? this.rig(id) : null;
      if (rig && driven.fit(rig) && rig.show(this.root)) {
        rig.carry(driven.carry);
        continue;
      }
      this.driven.delete(id);
      if (this.ride?.driven !== driven) continue;
      walker.stepOff(driven.middle(this.middle));
      this.endRide(walker);
    }
    for (const id of this.play.usedIds()) this.draw(id);
    walker.setMovers(this.movers());
    this.sinceAim = Infinity;
  }

  stop(): void {
    this.endRide(null);
    this.driven.clear();
    this.approached.clear();
    this.drivable = null;
    for (const rig of this.rigs.values()) rig.dispose(true);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.wasAirborne = false;
    this.lastFoot.set(Infinity, Infinity, Infinity);
    this.play = this.newPlay();
    this.prompt = null;
  }

  private movers(): THREE.Mesh[] {
    const ridden = this.ride?.driven.id;
    return [...this.rigs.values()].flatMap((rig) => (rig.shown() && rig.part.id !== ridden ? rig.meshes : []));
  }

  private rig(id: string): Rig | null {
    let rig = this.rigs.get(id);
    if (!rig) {
      const found = this.host.part(id);
      if (!found) return null;
      rig = new Rig(this.host, found.part, found.definition);
      rig.pose(this.play.valuesOf(id));
      this.rigs.set(id, rig);
    }
    return rig;
  }

  /** False when its bodies aren't what moves: it has a mover of its own, or isn't a part. */
  private draw(id: string): boolean {
    const uses = this.usesOf(id);
    if (uses.some((i) => i.mover !== undefined)) this.host.move?.(id, this.play.valuesOf(id));
    if (uses.every((i) => i.mover !== undefined)) return false;
    const rig = this.rig(id);
    if (!rig) return false;
    const shown = rig.shown();
    if (rig.show(this.root) && !shown) this.host.settled();
    rig.pose(this.play.valuesOf(id));
    return true;
  }

  /** The interaction a hit on a part sets off, by the body that was hit. */
  private found(id: string, hit: THREE.Intersection, ray: THREE.Raycaster, trigger: string): Usable | null {
    // One with a point to aim at is found by that point (walk-use.ts), and getting on is `toDrive`'s to find.
    const able = this.usesOf(id).filter((i) => i.trigger === trigger && !i.aim && i.id !== DRIVE_USE_ID);
    if (able.length === 0) return null;
    let body: unknown = hit.object.userData.bodyId;
    // The still drawing is one mesh. Its bodies, posed but not shown, say which one this is.
    if (body === undefined && able.some((i) => i.body !== undefined)) {
      body = ray.intersectObjects(this.rig(id)?.meshes ?? [], false)[0]?.object.userData.bodyId;
    }
    return able.find((i) => i.body !== undefined && i.body === body) ?? able.find((i) => i.body === undefined) ?? null;
  }

  private aim(walker: GameWalkController, camera: THREE.Camera): void {
    this.sinceAim = 0;
    const eye = camera.position;
    if (this.ride) {
      const { driven: { id, drive }, controls } = this.ride;
      const keys = controls.map((c) => ` · ${c.keys.join(" / ")} ${c.name}`).join("");
      this.prompt = { partId: id, interactionId: DRIVE_USE_ID, name: `${drive.name}${keys} · Space Brake`, action: "Get off", at: eye.clone() };
      return;
    }
    this.ray.set(eye, camera.getWorldDirection(this.direction));
    this.ray.near = 0;
    this.ray.far = REACH_M;
    const hit = this.ray.intersectObjects(walker.collidersNear(eye.x, eye.z, REACH_M), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null ? this.found(id, hit, this.ray, "use") : null;
    // A body with a use of its own is used. Anywhere else on a part to drive, open sides included, a person gets on.
    const ahead = interaction?.body === undefined ? this.toDrive(walker, this.ray.ray.clone(), hit && id !== null && this.driveOf(id) ? REACH_M : hit?.distance ?? REACH_M) : null;
    if (ahead) {
      this.prompt = { partId: ahead.id, interactionId: DRIVE_USE_ID, name: ahead.drive.name, action: "Drive", at: eye.clone().addScaledVector(this.direction, ahead.away) };
      return;
    }
    if (!hit || id === null || !interaction) {
      this.prompt = null;
      return;
    }
    this.prompt = {
      partId: id,
      interactionId: interaction.id,
      name: interaction.name,
      action: interactionAction(interaction, this.play.stateIndex(id, interaction)) ?? "Press",
      at: hit.point,
      ...(interaction.level ? { text: `${interaction.name}: ${this.play.valueOf(id, interaction)}${interaction.level.unit ?? ""} · − / +` } : {}),
      ...(this.host.part(id)?.definition.interactions || this.host.part(id)?.definition.positions ? {} : { contributed: true }),
    };
  }

  /** The nearest part to drive that `ray` looks at within `reach`. */
  private toDrive(walker: GameWalkController, ray: THREE.Ray, reach: number): { readonly id: string; readonly drive: PartDrive; readonly away: number } | null {
    this.drivable ??= new WalkNear(this.toDriveAt());
    let best: { readonly id: string; readonly drive: PartDrive; readonly away: number } | null = null;
    // What someone drove off is wherever they left it.
    const near = new Set([...this.drivable.within(this.middle.set(ray.origin.x, 0, ray.origin.z), NEAR_M).map(({ id }) => id), ...this.driven.keys()]);
    for (const id of near) {
      const drive = this.driveOf(id);
      if (!drive) continue;
      let at = this.driven.get(id) ?? this.approached.get(id);
      if (at === undefined) {
        const rig = this.rig(id);
        at = rig && DrivenPart.of(id, drive, rig);
        this.approached.set(id, at);
      }
      const away = at?.lookedAt(ray) ?? Infinity;
      if (away <= Math.min(reach, best?.away ?? Infinity) && this.drawn(id, walker)) best = { id, drive, away };
    }
    return best;
  }

  private *toDriveAt(): Generator<WalkUsable> {
    for (const id of this.host.partIds()) {
      const found = this.host.part(id);
      if (!found || !driveOf(found.definition)) continue;
      const { x, y } = found.part.position;
      yield { id, point: new THREE.Vector3(x * MM, 0, -y * MM), standoff: 0, visible: () => true };
    }
  }

  /** Whether the walk shows this part: a view can hide it, and a look through its open sides hits nothing of it. */
  private drawn(id: string, walker: GameWalkController): boolean {
    const rig = this.rig(id);
    if (!rig || rig.shown()) return rig !== null;
    if (!rig.touch(this.ray)) return false;
    const { x, z } = this.ray.ray.origin;
    return this.ray.intersectObjects(walker.collidersNear(x, z, 0.1), false).some((hit) => this.host.partIdOf(hit) === id);
  }

  /** Whether what was hit is made for climbing: a ladder, a net, a climbing wall. */
  climbable(hit: THREE.Intersection, ray: THREE.Raycaster): boolean {
    const id = this.host.partIdOf(hit);
    return id !== null && this.found(id, hit, ray, "climb") !== null;
  }

  /** Feet coming down on something set off its `stand` interactions, once until they leave it. */
  private stand(walker: GameWalkController): void {
    this.standable ??= new Set([...(this.host.usableIds?.() ?? this.host.partIds())].filter((id) => this.usesOf(id).some((i) => i.trigger === "stand")));
    if (this.standable.size === 0) return;
    const foot = walker.standingAt();
    if (!foot) {
      this.wasAirborne = true;
      this.standingOn = null;
      return;
    }
    if (!this.wasAirborne && Math.hypot(foot.x - this.lastFoot.x, foot.z - this.lastFoot.z) < FOOT_MOVE_M) return;
    this.wasAirborne = false;
    this.lastFoot.set(foot.x, foot.y, foot.z);
    this.ray.set(new THREE.Vector3(foot.x, foot.y + 0.1, foot.z), DOWN);
    this.ray.near = 0;
    this.ray.far = 0.3;
    const hit = this.ray.intersectObjects(walker.collidersNear(foot.x, foot.z, 0.35), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null && this.standable.has(id) ? this.found(id, hit, this.ray, "stand") : null;
    const on = id !== null && interaction ? `${id}\n${interaction.id}` : null;
    if (on === this.standingOn) return;
    this.standingOn = on;
    if (id === null || !interaction) return;
    this.play.use(id, interaction.id, 1);
    if (interaction.bounceMm !== undefined && !walker.isCrouched()) walker.launch(bounceSpeedMps(interaction.bounceMm, walker.gravityMmPerSec2()));
  }
}
