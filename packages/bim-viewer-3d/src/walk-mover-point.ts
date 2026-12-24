import type * as THREE from "three";
import type { ParamValue } from "@permitzip/bim-kernel";
import { defineExtensionPoint } from "@permitzip/bim-kernel/packs";
import type { Solid } from "./native-geometry";

/**
 * How a thing people use moves on screen (`viewer.walk_mover` v1). What can
 * be used, its states and its timing come from the model and the add-ons
 * (`kernel.usable_source`); a mover only draws where it is now. A part with
 * bodies and joints needs none.
 *
 * An add-on contributes a row as `<pack>.<name>` and names it in its usable's
 * `mover`. A mover that is missing, that can't read its `how`, or that throws
 * leaves the thing standing still, and the walker is told why.
 */
export interface WalkMover {
  readonly id: string;
  readonly label: string;
  /** What is wrong with this usable's `how`, in words; null when the mover can work from it. It comes from outside, so check all of it. */
  problem?(how: unknown): string | null;
  /** The solids a person aims at, out of everything drawn for the element. None: it isn't drawn in a way this can move. Absent: all of them. */
  body?(solids: readonly Solid[], how: unknown): readonly Solid[];
  /** Whether another element is this one's own frame or hardware, so it is never in the way of it. */
  owns?(how: unknown, own: readonly Solid[]): (solids: readonly Solid[]) => boolean;
  /** Take over the element's drawing, which is hidden until `dispose`. Null when it can't. */
  start?(job: WalkMoverJob): WalkMoverMotion | null;
  /** Show a level beside the thing in place of moving anything. */
  readout?(scene: THREE.Scene): WalkReadout;
  /** Which way the walker's hand goes to it. Absent: a press. */
  readonly reach?: "door" | "press";
}

export interface WalkMoverJob {
  readonly elementId: string;
  readonly scene: THREE.Scene;
  /** Meshes a walker meets while this moves go in here, with the element's id as `userData.walkDoorId`. Take them out on `dispose`. */
  readonly colliders: THREE.Group;
  readonly how: unknown;
  /** Everything drawn for the element, in scene metres. Shared with the viewer: never change it. */
  readonly solids: readonly Solid[];
  material(solid: Solid): THREE.Material;
  /** A mesh for each solid, placed where it is drawn. They are the mover's to add, move and dispose of. */
  meshes(): THREE.Mesh[];
  /** What other elements draw that `fits`, near a point, handed over to move with this one. */
  take(near: { readonly x: number; readonly z: number; readonly reach: number }, fits: (solids: readonly Solid[]) => boolean): THREE.Mesh[];
}

/** An element's drawing while people use it. */
export interface WalkMoverMotion {
  /** Stand where the use now is: 0 in its first state and 1 in its last, with the values between for a mover that wants them. */
  step(fraction: number, values: Readonly<Record<string, ParamValue>>): void;
  /** Where a hand goes, nearest this eye. */
  handle?(eye: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}

export interface WalkReadout {
  show(camera: THREE.PerspectiveCamera, at: THREE.Vector3, mark: string, value: number): void;
  /** Which way a person facing it means: -1 down, 1 up. */
  aim(camera: THREE.PerspectiveCamera): number;
  /** Where that key is. */
  button(delta: number): THREE.Vector3;
  hide(): void;
  dispose(): void;
}

export const WALK_MOVER_POINT = defineExtensionPoint<WalkMover>({
  id: "viewer.walk_mover",
  version: 1,
  label: "How things move in a walk",
  idOf: (mover) => mover.id,
});

/**
 * Problems with mover rows, in words. An add-on's own tests pass it to the
 * conformance suite: `runPackConformance(pack, { points: [declaredPoint(WALK_MOVER_POINT, walkMoverRowProblems)] })`.
 */
export function walkMoverRowProblems(movers: readonly WalkMover[]): string[] {
  return movers.flatMap((mover) => [
    ...(mover.label.trim() ? [] : [`walk mover ${mover.id} has no label`]),
    ...(typeof mover.start === "function" || typeof mover.readout === "function" ? [] : [`walk mover ${mover.id} needs start or readout`]),
  ]);
}
