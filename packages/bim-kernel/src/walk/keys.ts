/**
 * The letters a walk takes, by the key's place on the keyboard, whoever
 * handles them. Add a new one here first: what drives a part is offered only
 * the letters left over, so one press never does two things.
 */
export const WALK_LETTERS = {
  forward: "W",
  back: "S",
  left: "A",
  right: "D",
  /** Uses what is in reach, and rises in a walk of the 3D camera. */
  up: "E",
  down: "Q",
  crouch: "C",
  /** Hides and shows the list of keys. */
  help: "H",
} as const;

type Taken = (typeof WALK_LETTERS)[keyof typeof WALK_LETTERS];

const PAIRS = [["R", "F"], ["T", "G"], ["Y", "H"], ["U", "J"], ["I", "K"], ["O", "L"], ["Z", "X"], ["V", "B"], ["N", "M"]] as const;
type Free<P> = P extends readonly [infer A, infer B] ? (Extract<A | B, Taken> extends never ? P : never) : never;
export type FreeWalkPair = Free<(typeof PAIRS)[number]>;

const TAKEN: ReadonlySet<string> = new Set(Object.values(WALK_LETTERS));

/** Pairs of letters a walk leaves free, one above the other or side by side, in the order they are given out. */
export const FREE_WALK_PAIRS = PAIRS.filter((pair): pair is FreeWalkPair => !pair.some((letter) => TAKEN.has(letter)));
