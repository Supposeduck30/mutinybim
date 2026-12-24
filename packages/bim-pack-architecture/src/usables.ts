import type { UsableSourceRow } from "@permitzip/bim-pack/runtime";
import { hostLineOf } from "@permitzip/bim-kernel";
import { doorLeafSweeps, resolveDoorOperation } from "./graphics";

/**
 * Doors people open while walking: the swing the plan draws, or a curtain
 * that rolls up. Fixed leaves, and doors that slide, fold or revolve, aren't
 * drawn as pieces that can move, so nothing is offered on them.
 */

/** How long a hand takes to reach the handle before the leaf moves, and the leaf to swing. */
const REACH_SECONDS = 0.42;
const SWING_SECONDS = 0.52;
/** A leaf doesn't shut on a person this close to it. */
const CLEAR_MM = 720;
/** A door wider than this is used from anywhere along it. */
const WIDE_MM = 1600;

export const ARCHITECTURE_USABLES: UsableSourceRow = {
  id: "architecture.doors",
  label: "Doors",
  kinds: ["opening"],
  classes: ["arch.door"],
  ofElement(door, elements) {
    if (door.kind !== "opening" || door.openingType !== "door") return [];
    const host = elements[door.hostId];
    const wall = host && hostLineOf(host, elements);
    if (!wall) return [];
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy);
    const operation = resolveDoorOperation(door, elements);
    const sweeps = doorLeafSweeps(door, elements) ?? [];
    if (!length || operation.startsWith("SWING_FIXED") || (!sweeps.length && operation !== "ROLLINGUP")) return [];
    const along = { x: dx / length, y: dy / length };
    const foot = { x: door.position.x, y: door.position.y };
    const sectional = door.classId === "arch.sectional_door";
    return [{
      id: "door",
      name: "Door",
      trigger: "use",
      states: [{ name: "Closed", action: "Close door", values: { open: 0 } }, { name: "Open", action: "Open door", values: { open: 1 } }],
      delaySeconds: REACH_SECONDS,
      seconds: SWING_SECONDS,
      clearMm: CLEAR_MM,
      aim: {
        missMm: 800,
        standoffMm: 250,
        // Its tracks run back into the room, so the middle of its drawing is off the wall.
        ...(sectional ? { at: foot } : {}),
        ...(door.width > WIDE_MM ? { span: { along, halfMm: door.width / 2 } } : {}),
      },
      mover: "door",
      how: {
        operation, sectional, along, foot, widthMm: door.width, heightMm: door.height,
        sweeps: sweeps.map(({ hinge, toward, out, r }) => ({ hinge: { x: hinge.x, y: hinge.y }, toward: { x: toward.x, y: toward.y }, out: { x: out.x, y: out.y }, r })),
      },
    }];
  },
};
