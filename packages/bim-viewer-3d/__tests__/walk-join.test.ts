/**
 * Someone who joins a walk late is told once where everything stands.
 */
import * as THREE from "three";
import { PartPlay, type Usable } from "@permitzip/bim-kernel";
import { MAX_WALK_STATES, presenceSchema, walkUseMessage, type WalkState } from "@permitzip/bim-sync";
import { GameWalkController } from "../src/game-walk";
import { WalkTogether, type WalkPose } from "../src/walk-together";
import { WalkUse } from "../src/walk-use";

const camera = new THREE.PerspectiveCamera();
camera.position.set(0, 1.65, 0);
const actor = { id: "avery", name: "Avery", kind: "human" as const };

function share(states: () => readonly WalkState[], told = jest.fn()) {
  const controller = new GameWalkController();
  controller.start(camera, null, () => []);
  const sent: (WalkPose | null)[] = [];
  const together = new WalkTogether(new THREE.Scene(), (pose) => sent.push(pose), jest.fn(), undefined, undefined, undefined, undefined, states, told);
  return { together, sent, told, step: (at: number) => together.step(controller, camera, 0.01, at), done: () => { together.dispose(); controller.stop(); } };
}

it("sends them with the next pose when someone appears, once, and never on a heartbeat", () => {
  const open = [{ id: "door-1", use: "door", value: 1 }];
  const here = share(() => open);
  const joiner = share(() => []);
  here.step(0);
  expect(here.sent[0]).not.toHaveProperty("states");
  const pose = here.sent[0];
  if (!pose) throw new Error("no pose");
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 10);
  here.step(100);
  const message = here.sent[1];
  expect(message?.states).toEqual(open);
  // As it arrives over the wire.
  const read = presenceSchema.parse(JSON.parse(JSON.stringify({ actor, activity: { kind: "idle", walk: message } }))).activity;
  if (read.kind !== "idle" || !read.walk) throw new Error("no walk");
  joiner.together.receive("avery", { id: "avery", name: "Avery", pose: read.walk }, 110);
  expect(joiner.told).toHaveBeenCalledWith(open);
  // Having used nothing, the joiner has nothing to say back.
  joiner.step(120);
  expect(joiner.sent.every((p) => p?.states === undefined)).toBe(true);
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 1100);
  here.step(1200);
  expect(here.sent).toHaveLength(3);
  expect(here.sent[2]).not.toHaveProperty("states");
  here.done();
  joiner.done();
});

it("sends no more than one message holds", () => {
  const here = share(() => Array.from({ length: MAX_WALK_STATES + 50 }, (_, i) => ({ id: `door-${i}`, use: "door", value: 1 })));
  here.step(0);
  const pose = here.sent[0];
  if (!pose) throw new Error("no pose");
  here.together.receive("joiner", { id: "jordan", name: "Jordan", pose }, 10);
  here.step(100);
  expect(here.sent[1]?.states).toHaveLength(MAX_WALK_STATES);
  here.done();
});

/** One walker with real play state: a button that springs back, the gate its signal works, and a panel with two switches. */
function walker() {
  const two = (id: string, param: string, more: Partial<Usable> = {}): Usable =>
    ({ id, name: id, trigger: "use", seconds: 0, states: [{ name: "Off", values: { [param]: 0 } }, { name: "On", values: { [param]: 1 } }], ...more });
  const things: Record<string, readonly Usable[]> = {
    button: [two("press", "q", { link: "yard", returnAfterSeconds: 0 })],
    gate: [two("gate", "q", { trigger: "signal", hears: "yard" })],
    panel: [two("left", "l"), two("right", "r")],
  };
  const play = new PartPlay((id) => (things[id] ? { uses: things[id], values: {} } : null), () => Object.keys(things));
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn(), {
    play, facing: () => null, use: () => null,
    receive: (id, interaction, state, _eye, reached) => play.use(id, interaction, state, "peer", reached),
  });
  const controller = new GameWalkController();
  controller.start(camera, null, () => []);
  const sent: WalkPose[] = [];
  const together = new WalkTogether(scene, (pose) => { if (pose) sent.push(pose); }, jest.fn(), () => use.pending,
    (action, pose) => use.receive(action, pose), undefined, undefined, () => use.states(), (states) => use.join(states));
  let seq = 0;
  return {
    play, sent, together,
    /** What the use key does: the use, and the message that tells the others. */
    press: (id: string, interaction: string) => {
      play.use(id, interaction);
      const reached = play.reachedBy(id, interaction).map((s) => ({ id: s.element, use: s.use, value: s.value }));
      use.pending = walkUseMessage({ id, use: interaction, value: 1, seq: ++seq }, true, reached);
    },
    step: (at: number) => together.step(controller, camera, 0.01, at),
    /** The last thing said, as it arrives over the wire. */
    said: (): WalkPose => {
      const read = presenceSchema.parse(JSON.parse(JSON.stringify({ actor, activity: { kind: "idle", walk: sent.at(-1) } }))).activity;
      if (read.kind !== "idle" || !read.walk) throw new Error("no walk");
      return read.walk;
    },
    stands: () => {
      for (let i = 0; i < 3; i++) play.step(0.1);
      return { gate: play.valuesOf("gate").q ?? 0, left: play.valuesOf("panel").l ?? 0, right: play.valuesOf("panel").r ?? 0 };
    },
    done: () => { together.dispose(); use.dispose(); controller.stop(); },
  };
}

it("stands a newcomer where everyone else is when a press and the welcome come in one message", () => {
  const [avery, blake, jordan] = [walker(), walker(), walker()];
  avery.step(0);
  const pose = avery.said();
  blake.together.receive("avery", { id: "avery", name: "Avery", pose }, 1);
  avery.press("panel", "left");
  avery.step(100);
  blake.together.receive("avery", { id: "avery", name: "Avery", pose: avery.said() }, 101);
  avery.press("panel", "right");
  avery.step(200);
  blake.together.receive("avery", { id: "avery", name: "Avery", pose: avery.said() }, 201);
  // Jordan appears in the same moment as the button is pressed.
  avery.together.receive("jordan", { id: "jordan", name: "Jordan", pose }, 210);
  avery.press("button", "press");
  avery.step(300);
  const both = avery.said();
  expect(both).toMatchObject({ action: { use: "press", reached: [{ id: "gate", value: 1 }] } });
  expect(both.states).toEqual(expect.arrayContaining([{ id: "gate", use: "gate", value: 1 }]));
  for (const other of [blake, jordan]) other.together.receive("avery", { id: "avery", name: "Avery", pose: both }, 301);
  const everyone = { gate: 1, left: 1, right: 1 };
  expect([avery.stands(), blake.stands(), jordan.stands()]).toEqual([everyone, everyone, everyone]);
  for (const one of [avery, blake, jordan]) one.done();
});
