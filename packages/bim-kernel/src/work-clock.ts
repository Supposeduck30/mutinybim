import type { Steps } from "./steps";

/** Work that ran without letting anything else in, once it ended. */
export interface WorkPiece {
  /** What it was, in words fixed in the code. Never a model, person or record. */
  readonly what: string;
  /** Its own time: the pieces timed inside it are left out. */
  readonly ms: number;
  /** Records it read, when that says how big it was. */
  readonly records?: number;
}

let listener: ((piece: WorkPiece) => void) | null = null;
/** Time the pieces inside the one now running took. */
let inside = 0;

/** A server hears of every timed piece. Everywhere else timing is off and costs a null check. */
export function onTimedWork(next: ((piece: WorkPiece) => void) | null): void {
  listener = next;
}

/** Runs `work`, telling a listening server what it was and how long it took. */
export function timedWork<T>(what: string, records: number | undefined, work: () => T): T {
  if (!listener) return work();
  const outer = inside;
  inside = 0;
  const since = performance.now();
  try {
    return work();
  } finally {
    const took = performance.now() - since;
    listener?.({ what, ms: took - inside, ...(records === undefined ? {} : { records }) });
    inside = outer + took;
  }
}

/** The steps, each timed as a piece of `what`. */
export function* timedSteps<T>(what: string, records: number | undefined, steps: Steps<T>): Steps<T> {
  try {
    for (;;) {
      const step = timedWork(what, records, () => steps.next());
      if (step.done) return step.value;
      yield;
    }
  } finally {
    steps.return(undefined as T);
  }
}
