import { withUpgradePolicy, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { executeCommand, type Command } from "@permitzip/bim-kernel/commands";
import type { ModelState } from "@permitzip/bim-kernel/types";
import { to } from "@permitzip/bim-units";
import { precastSectionById } from "../src";

/**
 * A synthetic two-storey precast parking bay (no client data), drawn with the
 * commands `building.level` / `building.footing` / `building.column` /
 * `building.beam` / `building.floor` send. Plan, feet:
 *
 *        x = 0                 x = 36
 *  y = 62  C3 ════ IT42/24 ════ C4      interior inverted tee
 *           ║  DT1    DT2    DT3 ║      12DT34 at x = 6, 18, 30, from y = 1 to 61
 *  y = 0   C1 ════ L42/24 ═════ C2      exterior L-beam, its ledge on its left (north)
 *
 * Levels 1, 2, 3 at 0, 11 and 22 ft. On each of Levels 2 and 3 the girders
 * and tees have their tops at the level; the deck (a parking use, 5 psf
 * superimposed dead) spans east-west across the tees between the girders'
 * webs. PC24X24 columns stack: each stops 42 in. under the level above (under
 * the girder) and the next starts on that level (on the girder). Pad
 * footings, 8 ft square, under the Level 1 columns.
 */

export const FT = 304.8;
export const IN = 25.4;
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });

export interface GarageOptions {
  /** Leave the decks out. */
  readonly noDecks?: boolean;
  /** Put the parking use and 5 psf on the tees themselves (each its own deck over its flange). */
  readonly teeDecks?: boolean;
  /** How far under the level above each column stops, in. Default 42 (the girder's depth). */
  readonly columnStopIn?: number;
}

function size(section: string) {
  const s = precastSectionById(section);
  if (!s) throw new Error(`no precast section ${section}`);
  return { widthMm: to(s.width, "mm"), depthMm: to(s.depth, "mm") };
}

export function beam(id: string, levelId: string, section: string, from: { x: number; y: number }, to2: { x: number; y: number }, extra: Record<string, unknown> = {}): Command {
  return {
    type: "create_element",
    elementId: id,
    levelId,
    kind: "beam",
    classId: "struct.beam_precast",
    placement: { kind: "line", start: from, end: to2 },
    size: size(section),
    values: { "struct.section": section, "material.id": "struct.precast_concrete", mark: id.toUpperCase() },
    ...extra,
  } as Command;
}

export function garageCommands(opts: GarageOptions = {}): Command[] {
  const stop = (opts.columnStopIn ?? 42) * IN;
  const out: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 11 * FT },
    { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 22 * FT },
  ];
  for (const [x, y, n] of [[0, 0, 1], [36, 0, 2], [0, 62, 3], [36, 62, 4]] as const) {
    out.push({ type: "create_element", elementId: `f${n}`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: at(x, y) }, size: { widthMm: 8 * FT, depthMm: 8 * FT }, values: { "struct.footing_thickness_mm": 30 * IN, mark: `F${n}` } } as Command);
    for (const [lvl, top, k] of [["L1", "L2", 1], ["L2", "L3", 2]] as const) {
      out.push({ type: "create_element", elementId: `c${n}-${k}`, levelId: lvl, kind: "column", classId: "struct.column_precast", material: "concrete", placement: { kind: "point", position: at(x, y) }, size: size("PC24X24"), topLevelId: top, topOffsetMm: -stop, values: { "struct.section": "PC24X24", mark: `C${n}-${k}` } } as Command);
    }
  }
  for (const [lvl, k] of [["L2", 2], ["L3", 3]] as const) {
    out.push(beam(`lb${k}`, lvl, "L42/24", at(0, 0), at(36, 0)), beam(`it${k}`, lvl, "IT42/24", at(0, 62), at(36, 62)));
    const deck = opts.teeDecks ? { "struct.occupancy": "struct.parking_garage", "struct.superimposed_dead": 5 } : {};
    [6, 18, 30].forEach((x, i) => {
      const id = `dt${k}${i + 1}`;
      out.push(beam(id, lvl, "12DT34", at(x, 1), at(x, 61), { values: { "struct.section": "12DT34", "material.id": "struct.precast_concrete", mark: id.toUpperCase(), ...deck } }));
    });
    if (!opts.noDecks) {
      const outline = [at(0, 1), at(36, 1), at(36, 61), at(0, 61)];
      out.push({ type: "create_element", elementId: `deck${k}`, levelId: lvl, kind: "slab", placement: { kind: "area", outline, spanDirectionDeg: 0 }, size: { thicknessMm: 2 * IN }, values: { "struct.occupancy": "struct.parking_garage", "struct.superimposed_dead": 5, mark: `DECK-${k}` } } as Command);
    }
  }
  return out;
}

export function run(commands: readonly Command[], from?: ModelState): ModelState {
  let m: ModelState = from ?? { modelId: "synthetic-precast-garage", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of commands) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

export const precastGarage = (opts: GarageOptions = {}): ModelState => run(garageCommands(opts));
