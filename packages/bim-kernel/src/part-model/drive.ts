import { z } from "zod";
import { PARAM_NAME } from "../part-dim";
import type { PartIssue } from "../parts";
import { FREE_WALK_PAIRS, type FreeWalkPair } from "../walk/keys";
import { behaviorReader, type PartBehaviorRow, type PartBehaviorSubject } from "./behaviors";

/**
 * How a person drives a part while walking through the model: where they sit,
 * how it moves, and which of its joints extra keys work. Anything with bodies
 * can be driven, whatever it is for.
 *
 * Driving is play, like an interaction (interactions.ts). It never edits the
 * model, and leaving the walk puts the part back where it is placed.
 */

export const DEFAULT_DRIVE_FORWARD_DEG = 90;
/** Eyes of a seated person above the seat, millimetres. */
export const DRIVER_EYE_MM = 780;
export const MAX_DRIVE_CONTROLS = 8;

/** The letters a control can have: those a walk leaves free, by the key's place on the keyboard. */
export type DriveKey = FreeWalkPair[number];
export const DRIVE_KEYS: readonly string[] = FREE_WALK_PAIRS.flat();
const letter = z.string().regex(/^[A-Z]$/, "a letter from A to Z");

const name = z.string().trim().min(1).max(80);
const mm = z.number().finite().min(-100_000).max(100_000);

export const driveControlSchema = z.looseObject({
  /** What moves, as the prompt names it. */
  name,
  /** The instance parameter it moves, between that parameter's own limits. */
  param: z.string().regex(PARAM_NAME),
  /** How fast it moves while a key is held, in the parameter's unit each second. */
  perSecond: z.number().positive().max(100_000),
  /** The key that raises the value and the key that lowers it. Absent: the next free pair, starting R and F. */
  keys: z.tuple([letter, letter]).optional(),
});
export type DriveControl = z.infer<typeof driveControlSchema>;

export const partDriveSchema = z.looseObject({
  /** What a person gets on, as the prompt names it. */
  name,
  /** The top of the seat in the part's own frame, millimetres. */
  seat: z.object({ x: mm, y: mm, z: mm }),
  /** Which way is forward, degrees counterclockwise from the part's x axis. Absent: 90, along its y axis. */
  forwardDeg: z.number().min(-360).max(360).optional(),
  topSpeedMmPerSec: z.number().min(100).max(60_000),
  accelerationMmPerSec2: z.number().min(100).max(30_000),
  /** How fast it turns at full lock. */
  turnDegPerSec: z.number().min(5).max(360),
  /** It turns where it stands, as tracks do. Absent: it steers only while it rolls. */
  turnsInPlace: z.boolean().optional(),
  /** False: it only goes forward. Absent: it reverses, at half its top speed. */
  reverses: z.boolean().optional(),
  controls: z.array(driveControlSchema).max(MAX_DRIVE_CONTROLS).optional(),
});
export type PartDrive = z.infer<typeof partDriveSchema>;

/** The keys a control names, unless a walk has taken one since it was saved. */
const ownKeys = ({ keys }: DriveControl) => (keys?.every((key) => DRIVE_KEYS.includes(key)) ? keys : undefined);

/** Each control with the keys that work it. A pair a control names is never given to another. */
export function driveControls(drive: PartDrive): (DriveControl & { readonly keys: readonly [string, string] })[] {
  const controls = drive.controls ?? [];
  const taken = new Set(controls.flatMap((c) => ownKeys(c) ?? []));
  const free = FREE_WALK_PAIRS.filter((pair) => !pair.some((key) => taken.has(key)));
  return controls.flatMap((control) => {
    const keys = ownKeys(control) ?? free.shift();
    return keys ? [{ ...control, keys: [keys[0], keys[1]] }] : [];
  });
}

/** What a drive says that the part can't do. As with interactions, a control only moves joints. */
function driveIssues(drive: PartDrive, { definition, moves, redraws, standsAt }: PartBehaviorSubject): PartIssue[] {
  const issues: PartIssue[] = [];
  if (!moves) issues.push({ field: "", message: `${drive.name} is driven as a part with bodies; give it bodies and joints` });
  for (const { id, trigger, body } of definition.interactions ?? []) {
    if (id === DRIVE_USE_ID) issues.push({ field: "", message: `Getting on ${drive.name} is the use "${DRIVE_USE_ID}", so give the interaction with that id another one` });
    else if (trigger === "use" && body === undefined) issues.push({ field: "", message: `${drive.name} can't be got on, because an interaction is used wherever a person faces the part; name that interaction's body` });
  }
  const keys = new Set<string>();
  for (const { name: control, param, keys: own } of drive.controls ?? []) {
    const field = `controls.${param}`;
    for (const key of own ?? []) {
      if (!DRIVE_KEYS.includes(key)) issues.push({ field, message: `${control} can't have the key ${key}; a walk leaves ${DRIVE_KEYS.join(", ")} free` });
      if (keys.has(key)) issues.push({ field, message: `${control} uses the key ${key}, which already does something else` });
      keys.add(key);
    }
    const p = definition.instanceParams.find((q) => q.name === param);
    if (!p || (p.kind !== "number" && p.kind !== "length" && p.kind !== "angle") || p.formula) {
      issues.push({ field, message: `${control} moves ${param}, which isn't a number, length or angle that a placed part can set` });
    } else if (p.min === undefined || p.max === undefined || p.max <= p.min) {
      issues.push({ field, message: `${control} moves ${p.label}, which needs a smallest and a largest value to stop at` });
    } else if (redraws(param)) {
      issues.push({ field, message: `${control} moves ${p.label}, which changes a body's drawn shape; a control sets a joint parameter` });
    } else if (moves) {
      for (const value of [p.min, p.max]) issues.push(...standsAt({ [param]: value }, field, `${control} with ${p.label} at ${value}`));
    }
  }
  if (driveControls(drive).length < (drive.controls?.length ?? 0)) issues.push({ field: "controls", message: `${drive.name} has more controls than there are pairs of keys; take one off, or name the keys of each` });
  return issues;
}

export const DRIVE_BEHAVIOR: PartBehaviorRow<PartDrive> = { kind: "drive", label: "How it is driven", schema: partDriveSchema, issues: driveIssues };
/** How a person drives this type, null when nobody can. */
export const driveOf = behaviorReader(DRIVE_BEHAVIOR);

/** Getting on and off is a use too, by this id, so no interaction of a part to drive can have it. */
export const DRIVE_USE_ID = "drive";

/** Where a driven part is, measured from where it was placed: `xMm` ahead, `yMm` to its left, turned counterclockwise. */
export interface DrivePose {
  readonly xMm: number;
  readonly yMm: number;
  readonly headingDeg: number;
}
export interface DriveState extends DrivePose {
  /** Along its heading. Negative is backward. */
  readonly speedMmPerSec: number;
}
export const DRIVE_START: DriveState = Object.freeze({ xMm: 0, yMm: 0, headingDeg: 0, speedMmPerSec: 0 });

export interface DriveInput {
  /** 1 forward, -1 back. */
  readonly throttle: number;
  /** 1 left, -1 right. */
  readonly steer: number;
  readonly brake?: boolean;
}

/** Rolling to a stop, and braking, as shares of the acceleration. */
const COAST = 0.7;
const BRAKE = 2.5;
const REVERSE_SPEED = 0.5;
/** It steers fully from this share of its top speed. */
const FULL_LOCK_SPEED = 0.3;
/** The longest move tested in one go, so nothing is jumped over. */
const TEST_MM = 100;
const TEST_DEG = 4;
const MAX_TESTS = 24;
const MAX_STEP_SECONDS = 0.1;

const toward = (from: number, to: number, by: number) => (from < to ? Math.min(to, from + by) : Math.max(to, from - by));
const one = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0);

/**
 * Advance a driven part. `fits` answers whether it can stand somewhere. What
 * is in the way stops it, though it can still turn, or slide on unturned.
 * Pure, so a viewer, a test and a game script drive alike.
 */
export function stepDrive(drive: PartDrive, state: DriveState, input: DriveInput, seconds: number, fits: (pose: DrivePose) => boolean): DriveState {
  if (!(seconds > 0)) return state;
  const elapsed = Math.min(seconds, MAX_STEP_SECONDS);
  const throttle = one(input.throttle);
  const top = drive.topSpeedMmPerSec;
  const wanted = input.brake ? 0 : throttle > 0 ? throttle * top : drive.reverses === false ? 0 : throttle * top * REVERSE_SPEED;
  const { speedMmPerSec: was } = state;
  const braking = input.brake || throttle * was < 0;
  // Brake to a stop before going the other way.
  const goal = braking ? 0 : wanted;
  const rate = drive.accelerationMmPerSec2 * (braking ? BRAKE : throttle === 0 ? COAST : 1);
  // On a slow frame, shorten the step instead of spreading the collision
  // samples farther apart. Acceleration cannot overshoot either endpoint.
  const endSpeed = toward(was, goal, rate * elapsed);
  const fastest = Math.max(Math.abs(was), Math.abs(endSpeed));
  const dt = fastest * elapsed > MAX_TESTS * TEST_MM ? (MAX_TESTS * TEST_MM) / fastest : elapsed;
  let speed = dt === elapsed ? endSpeed : toward(was, goal, rate * dt);
  const grip = drive.turnsInPlace ? (speed < 0 ? -1 : 1) : one(speed / (top * FULL_LOCK_SPEED));
  const turn = one(input.steer) * drive.turnDegPerSec * grip * dt;
  const tests = Math.min(MAX_TESTS, Math.max(1, Math.ceil(Math.max((Math.abs(speed) * dt) / TEST_MM, Math.abs(turn) / TEST_DEG))));
  let { xMm, yMm, headingDeg } = state;
  if (speed === 0 && turn === 0) return was === 0 ? state : { xMm, yMm, headingDeg, speedMmPerSec: 0 };
  for (let i = 0; i < tests; i++) {
    const heading = headingDeg + turn / tests;
    const along = ((headingDeg + heading) / 2) * (Math.PI / 180);
    const ahead = (speed * dt) / tests;
    const there = { xMm: xMm + ahead * Math.cos(along), yMm: yMm + ahead * Math.sin(along) };
    if (fits({ ...there, headingDeg: heading })) {
      ({ xMm, yMm } = there);
      headingDeg = heading;
    } else if (turn !== 0 && ahead !== 0 && fits({ ...there, headingDeg })) {
      ({ xMm, yMm } = there);
    } else {
      speed = 0;
      if (turn === 0 || !fits({ xMm, yMm, headingDeg: heading })) break;
      headingDeg = heading;
    }
  }
  return { xMm, yMm, headingDeg, speedMmPerSec: speed };
}

/** Move a control's value while its key is held: `direction` 1 raises, -1 lowers, between the parameter's limits. */
export function stepDriveControl(control: DriveControl, value: number, direction: number, seconds: number, limits: { readonly min: number; readonly max: number }): number {
  const next = value + one(direction) * control.perSecond * Math.min(Math.max(0, seconds), MAX_STEP_SECONDS);
  return Math.min(limits.max, Math.max(limits.min, next));
}
