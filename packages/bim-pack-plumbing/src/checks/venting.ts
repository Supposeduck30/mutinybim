import {
  elementsOfKind,
  isVerticalLeg,
  levelElevationOf,
  loadPointTotals,
  nominalInOf,
  paramValue,
  primaryQuantity,
  resolveConnectors,
  runLabel,
  runNeighbours as systemRunNeighbours,
  serviceOf,
  sub3,
  type BimElement,
  type ElementId,
  type MepSystem,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { ventPipeIndex } from "./vent-pipe-index";
import { isCleanoutFitting, isCleanoutPart } from "../drainage/cleanouts";
import { projectPlumbingSettings } from "../routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry, type ResolvedPlumbingCodeRules } from "../routing/pipe/plumbing-settings";

/** Vents are read with the drains they relieve: a vent takeoff on a drain is followed onto that drain. */
const runNeighbours = (elements: Parameters<typeof systemRunNeighbours>[0], node: string): string[] => systemRunNeighbours(elements, node, { acrossSystems: true });

/**
 * Full IPC / configurable venting checks alongside wet venting (`wet-vent.ts`, IPC 912):
 *
 *  - **Circuit venting (IPC 914)**: battery of fixtures on a uniformly sized horizontal
 *    branch vented by a single circuit vent between the two most upstream fixtures;
 *    checks fixture count limit (default 8), minimum circuit vent size (default 2" and
 *    >= half the branch drain), and relief vent requirement when discharging to a stack
 *    receiving drainage from an upper story.
 *  - **Island fixture venting (IPC 916)**: under-counter loop / foot vent for island
 *    sinks & lavatories; prohibits water closets/urinals, requires return/foot vent
 *    rising above flood-level rim (or connected to a vent stack), and requires cleanout
 *    access on the island loop.
 *  - **Waste stack vent (IPC 913)**: unvented fixtures discharging into a waste stack whose
 *    stack vent carries it on up; checks the stack vent is not smaller than the stack (IPC 913.3)
 *    and the DFU cap (IPC Table 913.4 or project override). A story limit is a project rule
 *    (`venting.stackVentMaxStories`), off by default: the IPC sets none.
 *
 * Every threshold is read from `resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(elements))`
 * so UPC, state-amended, and firm-specific rules work without hardcoding IPC-only numbers.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type VentingCheckKind = "circuit_vent" | "island_vent" | "stack_vent" | "trap_vent" | "vent_connection";

export type VentingFindingCode =
  | "circuit_vent_too_many_fixtures"
  | "circuit_vent_undersized"
  | "circuit_vent_relief_missing"
  | "island_vent_prohibited_fixture"
  | "island_vent_return_missing"
  | "island_vent_cleanout_missing"
  | "stack_vent_too_many_stories"
  | "stack_vent_undersized"
  | "stack_vent_over_dfu"
  | "unvented_fixture_trap"
  | "vent_takeoff_below_centerline"
  | "aav_installation_not_verified";

export interface VentingFinding {
  readonly kind: VentingCheckKind;
  readonly code: VentingFindingCode;
  readonly severity: "error" | "warning" | "info";
  readonly elementIds: readonly ElementId[];
  readonly anchorId: ElementId;
  readonly message: string;
  readonly cite: string;
  readonly fixHint: string;
}

/**
 * IPC Table 913.4: total DFU a waste stack vent may carry, by stack diameter (in.). Built-in values
 * to check against the code adopted for the permit work. The per-branch-interval column is not checked.
 */
const IPC_913_4_MAX_DFU: ReadonlyArray<{ readonly sizeIn: number; readonly maxDfu: number }> = [
  { sizeIn: 1.5, maxDfu: 2 },
  { sizeIn: 2, maxDfu: 4 },
  { sizeIn: 2.5, maxDfu: 8 },
  { sizeIn: 3, maxDfu: 24 },
  { sizeIn: 4, maxDfu: 50 },
  { sizeIn: 5, maxDfu: 75 },
  { sizeIn: 6, maxDfu: 100 },
];

export const WATER_CLOSET_OR_URINAL_RE = /\b(water[- ]?closet|toilet|urinal|wc[- ]?f[tv]|wc)\b/i;

export function partDefOf(els: Elements, part: PartInstance): PartTypeDefinition | null {
  const t = els[part.typeId];
  return t?.kind === "part_type" ? t.definition : null;
}

export function readPartParam(def: PartTypeDefinition, part: PartInstance, name: string): unknown {
  const v = paramValue(def, part.values, name);
  if (v !== undefined) return v;
  if (name in part.values) return part.values[name];
  if (name in def.typeValues) return def.typeValues[name];
  return undefined;
}

export function readPartText(def: PartTypeDefinition, part: PartInstance): string {
  return [
    def.familyName,
    def.typeName,
    part.mark,
    String(readPartParam(def, part, "description") ?? ""),
    String(readPartParam(def, part, "note") ?? ""),
    String(readPartParam(def, part, "vent_method") ?? ""),
    part.planned?.note ?? "",
  ].join(" ");
}

function isVertical(seg: RunSegment): boolean {
  return isVerticalLeg(sub3(seg.end, seg.start));
}

function worldZ(els: Elements, levelId: string, localZ: number): number {
  return levelElevationOf(els, levelId) + localZ;
}

function isDrainSegment(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && (sys.systemKind === "sanitary" || sys.systemKind === "grease_waste");
}

function isVentSegment(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && serviceOf(sys.systemKind) === "vent";
}

/**
 * Where the vent pipes' ends are, read once per model: the checks below ask "which vent pipes end
 * near this point" for every branch and stack, and a scan of every pipe for each made them cost
 * (branches x pipes). The pipes keep the order `elementsOfKind` gives them, so findings come out
 * in the order they always did.
 */
interface VentEnds {
  /** Every vent pipe, in model order. */
  readonly segs: readonly RunSegment[];
  readonly byId: ReadonlyMap<string, number>;
  /** Pipe ends by plan cell: the pipe's place in `segs`, and the end's world position. */
  readonly cells: ReadonlyMap<string, readonly { readonly at: number; readonly x: number; readonly y: number; readonly z: number }[]>;
  /** Vent pipes linked to a part at either end, by the part's id. */
  readonly byPart: ReadonlyMap<string, readonly number[]>;
  /** The first load point attached to each part, as a scan in model order finds it. */
  readonly loadOfPart: ReadonlyMap<string, Extract<BimElement, { kind: "load_point" }>>;
}

const VENT_END_CELL_MM = 1000;
const ventEndsCache = new WeakMap<object, VentEnds>();

function ventEndsOf(els: Elements): VentEnds {
  const hit = ventEndsCache.get(els);
  if (hit) return hit;
  const segs = ventPipeIndex(els).vents;
  const byId = new Map<string, number>();
  const cells = new Map<string, { at: number; x: number; y: number; z: number }[]>();
  const byPart = new Map<string, number[]>();
  for (const [at, seg] of segs.entries()) {
    byId.set(seg.id, at);
    for (const end of ["start", "end"] as const) {
      const p = seg[end];
      const key = `${Math.floor(p.x / VENT_END_CELL_MM)}:${Math.floor(p.y / VENT_END_CELL_MM)}`;
      const entry = { at, x: p.x, y: p.y, z: worldZ(els, seg.levelId, p.z) };
      const list = cells.get(key);
      if (list) list.push(entry);
      else cells.set(key, [entry]);
      const linked = seg.links[end]?.elementId;
      if (linked && els[linked]?.kind === "part") {
        const mine = byPart.get(linked);
        if (!mine) byPart.set(linked, [at]);
        else if (mine[mine.length - 1] !== at) mine.push(at);
      }
    }
  }
  const loadOfPart = new Map<string, Extract<BimElement, { kind: "load_point" }>>();
  for (const lp of elementsOfKind(els, "load_point")) {
    if (lp.attachedPartId && !loadOfPart.has(lp.attachedPartId)) loadOfPart.set(lp.attachedPartId, lp);
  }
  const index: VentEnds = { segs, byId, cells, byPart, loadOfPart };
  ventEndsCache.set(els, index);
  return index;
}

/** The vent pipe ends in the plan cells a box (grown by `reach`) touches. */
function ventEndsNear(index: VentEnds, minX: number, minY: number, maxX: number, maxY: number, reach: number): { readonly at: number; readonly x: number; readonly y: number; readonly z: number }[] {
  const out: { at: number; x: number; y: number; z: number }[] = [];
  const x0 = Math.floor((minX - reach) / VENT_END_CELL_MM);
  const x1 = Math.floor((maxX + reach) / VENT_END_CELL_MM);
  const y0 = Math.floor((minY - reach) / VENT_END_CELL_MM);
  const y1 = Math.floor((maxY + reach) / VENT_END_CELL_MM);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cy = y0; cy <= y1; cy++) {
      const list = index.cells.get(`${cx}:${cy}`);
      if (list) out.push(...list);
    }
  }
  return out;
}

export function isPlumbingFixturePart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def || def.category !== "plumbing_fixture") return false;
  if (isCleanoutPart(els, part)) return false;
  return resolveConnectors(def, part.values).some(
    (c) => c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste" || c.systemKind === "indirect_waste"),
  );
}

/** A roof outlet must be declared by the placed part. A vent connector or a mark alone is insufficient. */
export function isDeclaredVentThroughRoof(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  const role = def && readPartParam(def, part, "default_connection_type");
  return part.planned === undefined && typeof role === "string" && role.trim().toUpperCase() === "VTR";
}

/** A placed air admittance valve, told by its starter type or its family and type names. A mark such as "AAV-1" alone is insufficient. */
export function isAirAdmittanceValvePart(els: Elements, valve: BimElement | undefined): valve is PartInstance {
  if (valve?.kind !== "part" || valve.planned !== undefined) return false;
  const def = partDefOf(els, valve);
  if (!def) return false;
  const role = readPartParam(def, valve, "default_connection_type");
  return (typeof role === "string" && /^AAV$/i.test(role.trim())) ||
    /\bair[\s-]+admittance[\s-]+valve\b/i.test(`${def.familyName} ${def.typeName}`) ||
    [def.familyName, def.typeName].some((name) => /^AAV$/i.test(name.trim()));
}

/** A valve on the fixture's own vent path. */
export function isAirAdmittanceVent(els: Elements, node: string, levelId: string): boolean {
  const hash = node.indexOf("#");
  if (hash < 0) return false;
  const valve = els[node.slice(0, hash)];
  if (!isAirAdmittanceValvePart(els, valve) || valve.levelId !== levelId) return false;
  const def = partDefOf(els, valve);
  if (!def) return false;
  const port = node.slice(hash + 1);
  return resolveConnectors(def, valve.values).some((c) => c.id === port && c.domain === "pipe" && serviceOf(c.systemKind) === "vent");
}

/**
 * A vent pipe, or for the individual trap check a modeled valve, is reached
 * through fittings alone. A fitting joined to nothing further is not a vent.
 */
function reachesVentThroughFittings(els: Elements, start: string, aavLevelId?: string): boolean {
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const el = els[id];
    if (isVentSegment(els, el)) return true;
    if (aavLevelId !== undefined && isAirAdmittanceVent(els, id, aavLevelId)) return true;
    if (el?.kind !== "run_fitting") continue;
    for (const nb of runNeighbours(els, id)) {
      if (seen.has(nb) || (aavLevelId === undefined && nb.includes("#"))) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return false;
}

export function fixtureHasOwnVent(els: Elements, part: PartInstance, acceptAav = false): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain !== "pipe" || serviceOf(c.systemKind) !== "vent") continue;
    if (runNeighbours(els, `${part.id}#${c.id}`).some((nb) => reachesVentThroughFittings(els, nb, acceptAav ? part.levelId : undefined))) return true;
  }
  return false;
}

export function fixtureDfu(els: Elements, part: PartInstance): number {
  const def = partDefOf(els, part);
  if (!def) return 0;
  for (const key of ["dfu", "fixture_units"]) {
    const v = readPartParam(def, part, key);
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste") && typeof c.flow === "number" && c.flow > 0) {
      return c.flow;
    }
  }
  // Fallback from attached load_point if any
  const lp = ventEndsOf(els).loadOfPart.get(part.id);
  if (lp) return loadPointTotals(els, lp).dfu;
  const text = `${def.familyName} ${def.typeName}`;
  if (WATER_CLOSET_OR_URINAL_RE.test(text)) return 3;
  if (/\b(lavator\w*|hand[- ]?sink)\b/i.test(text)) return 1;
  return 2;
}

export function partVentMethod(els: Elements, part: PartInstance): string {
  const def = partDefOf(els, part);
  if (!def) return "";
  const m = readPartParam(def, part, "vent_method");
  if (typeof m === "string" && m.trim()) return m.trim().toLowerCase();
  if (readPartParam(def, part, "circuit_vent") === true) return "circuit";
  if (readPartParam(def, part, "island_vent") === true) return "island";
  if (readPartParam(def, part, "stack_vent") === true || readPartParam(def, part, "waste_stack_vent") === true) return "stack";
  return "";
}

function segmentLabelOf(seg: RunSegment): string {
  return typeof (seg as { label?: unknown }).label === "string" ? String((seg as { label?: unknown }).label) : "";
}

function systemOf(els: Elements, id: string): MepSystem | null {
  const el = els[id];
  return el?.kind === "mep_system" ? el : null;
}

function codeRulesFor(els: Elements, override?: ResolvedPlumbingCodeRules): ResolvedPlumbingCodeRules {
  return override ?? resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(els));
}

// ------------------------------------------------------------------ 1. Circuit Venting (IPC 914)

const CIRCUIT_VENT_NAME_RE = /\bcircuit[- ]?vent/i;

function isServiceFitting(els: Elements, el: BimElement | undefined, service: "drain" | "vent"): el is Extract<BimElement, { kind: "run_fitting" }> {
  if (el?.kind !== "run_fitting") return false;
  const sys = els[el.systemId];
  if (sys?.kind !== "mep_system") return false;
  return service === "vent" ? serviceOf(sys.systemKind) === "vent" : sys.systemKind === "sanitary" || sys.systemKind === "grease_waste";
}

/** Boolean forms of the pipe tests, for walks that branch on several kinds of element in turn. */
const isVentPipe = (els: Elements, el: BimElement | undefined): boolean => isVentSegment(els, el);
const isDrainPipe = (els: Elements, el: BimElement | undefined): boolean => isDrainSegment(els, el);

/** A vent pipe marked as a circuit vent: by its system's name or its own label. */
function isMarkedCircuitVent(els: Elements, vent: RunSegment): boolean {
  return CIRCUIT_VENT_NAME_RE.test(systemOf(els, vent.systemId)?.name ?? "") || CIRCUIT_VENT_NAME_RE.test(segmentLabelOf(vent));
}

/**
 * The vent pipes, and any air admittance valve, a takeoff leads to through vent fittings alone,
 * never back onto the drain it leaves (`from`). Vent pipes found are added to `out`.
 */
function ventsOffTakeoff(els: Elements, takeoff: string, from: string, levelId: string, out: Set<string>): boolean {
  const seen = new Set<string>([from, takeoff]);
  const queue: string[] = [takeoff];
  let vented = false;
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const el = els[id];
    if (isVentSegment(els, el)) {
      out.add(el.id);
      vented = true;
      continue;
    }
    if (isAirAdmittanceVent(els, id, levelId)) {
      vented = true;
      continue;
    }
    if (!isServiceFitting(els, el, "vent")) continue;
    for (const nb of runNeighbours(els, id)) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return vented;
}

/** What one fixture's own trap arm carries before it first meets another drain. */
interface TrapArmVents {
  /** A vent pipe or air admittance valve is teed on the arm upstream of its first junction (IPC 909 / 918). */
  readonly vented: boolean;
  /** The vent pipes leaving the arm there: that fixture's own vents, not a vent shared by a battery. */
  readonly ventSegIds: ReadonlySet<string>;
}

const trapArmCache = new WeakMap<object, Map<string, TrapArmVents>>();

/**
 * Walks a fixture's trap arm from its drain outlet, pipe by pipe and through in-line fittings, up to the
 * arm's first junction with another drain: a tee or wye on the arm, the tee the arm ends on, another
 * fixture or a story-high stack. A vent takeoff, an air admittance valve or an unlinked vent end on the
 * arm before that point vents this fixture alone (IPC 909, 918); a vent at or past it is shared.
 */
function trapArmVents(els: Elements, part: PartInstance): TrapArmVents {
  let byPart = trapArmCache.get(els);
  if (!byPart) {
    byPart = new Map();
    trapArmCache.set(els, byPart);
  }
  const hit = byPart.get(part.id);
  if (hit) return hit;
  const ventSegIds = new Set<string>();
  let vented = false;
  const def = partDefOf(els, part);
  const index = ventPipeIndex(els);
  const isVentNode = (id: string): boolean => isVentSegment(els, els[id]) || isServiceFitting(els, els[id], "vent") || isAirAdmittanceVent(els, id, part.levelId);
  for (const c of def ? resolveConnectors(def, part.values) : []) {
    if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
    let prev = `${part.id}#${c.id}`;
    const first = runNeighbours(els, prev);
    if (first.length !== 1) continue;
    let cur: string | undefined = first[0];
    const visited = new Set<string>([prev]);
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      let next: string | undefined;
      const hash = cur.indexOf("#");
      const el = hash >= 0 ? undefined : els[cur];
      if (hash >= 0) {
        // Another fixture is a junction; an in-line part (a trap, a coupling) passes the arm on.
        const other = els[cur.slice(0, hash)];
        if (other?.kind !== "part" || isPlumbingFixturePart(els, other)) break;
        const onward = runNeighbours(els, cur).filter((nb) => nb !== prev && !visited.has(nb));
        if (onward.length !== 1) break;
        next = onward[0];
      } else if (el?.kind === "run_segment" && isVentPipe(els, el)) {
        // A vent pipe joined end to end to the arm: the arm stops there, vented.
        ventSegIds.add(el.id);
        vented = true;
        break;
      } else if (el?.kind === "run_fitting") {
        // Arriving at a tee or wye through its branch: the arm ends on another pipe, its first junction.
        if (el.host && el.host.segmentId !== prev) break;
        const onward = runNeighbours(els, cur).filter((nb) => nb !== prev && !visited.has(nb));
        const drains = onward.filter((nb) => !isVentNode(nb));
        if (drains.length !== 1) break;
        for (const nb of onward) if (nb !== drains[0] && ventsOffTakeoff(els, nb, cur, part.levelId, ventSegIds)) vented = true;
        next = drains[0];
      } else if (el?.kind === "run_segment" && isDrainPipe(els, el)) {
        if (isVertical(el) && Math.abs(worldZ(els, el.levelId, el.end.z) - worldZ(els, el.levelId, el.start.z)) >= STACK_MIN_RISE_MM) break;
        const prevId = prev.includes("#") ? prev.slice(0, prev.indexOf("#")) : prev;
        const fromEnd = el.links.end?.elementId === prevId && el.links.start?.elementId !== prevId;
        const len = index.segs.get(el.id)?.len ?? 0;
        const along = (s: number): number => (fromEnd ? len - s : s);
        const items: { readonly d: number; readonly ventSegId?: string; readonly fittingId?: string }[] = [];
        for (const tap of index.tapsOnDrain.get(el.id) ?? []) items.push({ d: along(tap.s), ventSegId: tap.ventSegId });
        for (const id of el.branches) {
          const f = els[id];
          if (f?.kind === "run_fitting" && f.host) items.push({ d: along(f.host.s), fittingId: id });
        }
        items.sort((a, b) => a.d - b.d);
        let junction = false;
        for (const item of items) {
          if (item.ventSegId !== undefined) {
            ventSegIds.add(item.ventSegId);
            vented = true;
          } else if (isServiceFitting(els, els[item.fittingId as string], "vent")) {
            if (ventsOffTakeoff(els, item.fittingId as string, el.id, part.levelId, ventSegIds)) vented = true;
          } else if (isServiceFitting(els, els[item.fittingId as string], "drain")) {
            junction = true;
            break;
          }
        }
        if (junction) break;
        const exit = fromEnd ? el.links.start : el.links.end;
        if (!exit) break;
        next = els[exit.elementId]?.kind === "part" ? `${exit.elementId}#${exit.port}` : exit.elementId;
      } else {
        break;
      }
      prev = cur;
      cur = next;
    }
  }
  const result: TrapArmVents = { vented, ventSegIds };
  byPart.set(part.id, result);
  return result;
}

/** A fixture vented on its own: a vent or air admittance valve on its vent connector or on its own trap arm. */
function fixtureVentedOnOwnArm(els: Elements, part: PartInstance): boolean {
  return fixtureHasOwnVent(els, part, true) || trapArmVents(els, part).vented;
}

/** The fixtures and vents one horizontal branch serves, and the stacks it reaches. */
interface CircuitBattery {
  readonly branchSegs: readonly RunSegment[];
  readonly fixtures: readonly PartInstance[];
  readonly ventSegs: ReadonlyMap<string, RunSegment>;
  readonly connectedStacks: ReadonlyMap<ElementId, RunSegment>;
}

/** A story-high vertical drain that is not a fixture's own drop: a stack the branch discharges into. */
function isStackDrop(seg: RunSegment): boolean {
  return isVertical(seg) && Math.abs(seg.end.z - seg.start.z) >= STACK_MIN_RISE_MM;
}

/**
 * The fixtures a fixture drain teed into a branch serves: its pipes and in-line fittings from the tee,
 * short of any further tee on it (a branch of its own) and of a stack.
 */
function fixturesOnFixtureDrain(els: Elements, tee: string, hostId: string, out: Map<string, PartInstance>): void {
  const seen = new Set<string>([tee, hostId]);
  const queue = runNeighbours(els, tee).filter((nb) => !seen.has(nb));
  for (const nb of queue) seen.add(nb);
  while (queue.length > 0) {
    const node = queue.shift() as string;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const part = els[node.slice(0, hash)];
      if (part?.kind === "part" && isPlumbingFixturePart(els, part)) out.set(part.id, part);
      continue;
    }
    const el = els[node];
    if (el?.kind === "run_segment") {
      if (!isDrainPipe(els, el) || isStackDrop(el)) continue;
    } else if (el?.kind !== "run_fitting" || el.host) {
      // A tee met at its branch: this drain joins another pipe there.
      continue;
    }
    for (const nb of runNeighbours(els, node)) {
      if (seen.has(nb)) continue;
      // A tee hosted on this drain starts a branch of its own.
      if (el.kind === "run_segment" && (el.branches as readonly string[]).includes(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
}

/**
 * One horizontal branch (IPC 202): the horizontal drains joined end to end through in-line fittings, with
 * the fixture drains teed into them. It stops where it is teed into another drain (the building drain or a
 * larger branch) and at a stack, so a network of branches is never read as one battery.
 */
function horizontalBranchOf(els: Elements, seed: RunSegment): CircuitBattery {
  const branchSegs: RunSegment[] = [];
  const fixtures = new Map<string, PartInstance>();
  const ventIds = new Set<string>();
  const ventSegs = new Map<string, RunSegment>();
  const connectedStacks = new Map<ElementId, RunSegment>();
  const seen = new Set<string>([seed.id]);
  const queue: string[] = [seed.id];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const part = els[node.slice(0, hash)];
      if (part?.kind === "part" && isPlumbingFixturePart(els, part)) fixtures.set(part.id, part);
      continue;
    }
    const el = els[node];
    if (el?.kind === "run_segment" && isVentPipe(els, el)) {
      ventSegs.set(el.id, el);
      continue;
    }
    if (el?.kind === "run_segment") {
      if (!isDrainPipe(els, el)) continue;
      if (isStackDrop(el)) {
        connectedStacks.set(el.id, el);
        continue;
      }
      if (!isVertical(el)) branchSegs.push(el);
      // Tees on this branch: a vent takeoff is a branch vent; a drain is a fixture drain joining the branch.
      for (const id of el.branches) {
        if (seen.has(id)) continue;
        seen.add(id);
        const f = els[id];
        if (isServiceFitting(els, f, "vent")) ventsOffTakeoff(els, id, el.id, el.levelId, ventIds);
        else if (isServiceFitting(els, f, "drain")) fixturesOnFixtureDrain(els, id, el.id, fixtures);
      }
    } else if (el?.kind !== "run_fitting" || el.host) {
      // A tee reached through its branch port: this branch is teed into another drain there.
      continue;
    }
    for (const nb of runNeighbours(els, node)) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  const { segs } = ventEndsOf(els);
  for (const at of ventEndsAtBranch(els, branchSegs)) ventIds.add((segs[at] as RunSegment).id);
  for (const seg of segs) if (ventIds.has(seg.id) && !ventSegs.has(seg.id)) ventSegs.set(seg.id, seg);
  return { branchSegs, fixtures: [...fixtures.values()], ventSegs, connectedStacks };
}

/**
 * Checks circuit-vented horizontal branches (IPC 914):
 *  - Detects branches tagged with `vent_method: "circuit"` / `circuit_vent: true` / system name
 *    matching `circuit vent`, OR one horizontal branch (up to the drain or stack it joins) serving a
 *    battery of >= 3 fixtures that share a vent on the branch instead of a vent of their own.
 *  - A fixture with a vent or air admittance valve on its own trap arm, upstream of the arm's first
 *    junction with another drain, is vented on its own (IPC 909 / 918): it is not in the battery, and
 *    that vent is not a circuit vent.
 *  - Verifies fixture count <= `venting.circuitVentMaxFixtures` (default 8),
 *    circuit vent pipe size >= `venting.circuitVentMinSizeIn` (default 2") and >= half the branch drain,
 *    and relief vent presence when discharging into a multi-story stack (`venting.circuitVentRequireReliefVent`).
 */
export function checkCircuitVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];

  // Group horizontal sanitary segments into connected drainage networks (stop at vertical stacks).
  const horizDrains = elementsOfKind(els, "run_segment").filter((s) => isDrainSegment(els, s) && !isVertical(s));
  const seen = new Set<string>();

  for (const seed of horizDrains) {
    if (seen.has(seed.id)) continue;
    const branchSegs: RunSegment[] = [];
    const fixtureParts = new Map<string, PartInstance>();
    const ventSegs = new Map<string, RunSegment>();
    const connectedStacks = new Map<ElementId, RunSegment>();
    const queue: string[] = [seed.id];
    const localSeen = new Set<string>([seed.id]);

    while (queue.length > 0) {
      const node = queue.shift() as string;
      const hash = node.indexOf("#");
      if (hash >= 0) {
        const part = els[node.slice(0, hash)];
        if (part?.kind === "part" && isPlumbingFixturePart(els, part)) {
          fixtureParts.set(part.id, part);
        }
        continue;
      }
      const el = els[node];
      if (!el) continue;
      if (el.kind === "run_segment") {
        const seg: RunSegment = el;
        if (Boolean(isDrainSegment(els, seg))) {
          if (isVertical(seg)) {
            // A short vertical fixture drop (< 6 ft) is part of this branch; a taller one is a soil/waste stack.
            if (isStackDrop(seg)) {
              connectedStacks.set(seg.id, seg);
              continue;
            }
          } else {
            seen.add(seg.id);
            branchSegs.push(seg);
          }
        } else if (Boolean(isVentSegment(els, seg))) {
          ventSegs.set(seg.id, seg);
          continue;
        } else {
          continue;
        }
      } else if (el.kind !== "run_fitting") {
        continue;
      }
      for (const nb of runNeighbours(els, node)) {
        if (localSeen.has(nb)) continue;
        localSeen.add(nb);
        queue.push(nb);
      }
    }

    if (branchSegs.length === 0) continue;
    const fixtures = [...fixtureParts.values()];
    // Also discover any vent segments tapping a fixture's vent connector or starting directly on this horizontal branch.
    const ventEnds = ventEndsOf(els);
    const found = new Set<number>();
    for (const f of fixtures) for (const at of ventEnds.byPart.get(f.id) ?? []) found.add(at);
    for (const at of ventEndsAtBranch(els, branchSegs)) found.add(at);
    // In model order, as a scan of every pipe would add them.
    for (const at of [...found].sort((a, b) => a - b)) {
      const seg = ventEnds.segs[at] as RunSegment;
      if (!ventSegs.has(seg.id)) ventSegs.set(seg.id, seg);
    }
    const sys = systemOf(els, branchSegs[0]!.systemId);
    const taggedCircuit =
      (sys ? CIRCUIT_VENT_NAME_RE.test(sys.name) : false) ||
      fixtures.some((p) => partVentMethod(els, p) === "circuit") ||
      [...ventSegs.values()].some((v) => isMarkedCircuitVent(els, v));

    if (taggedCircuit) {
      // A run marked as circuit vented is read as drawn: the whole connected network is the battery.
      checkCircuitBattery(els, { branchSegs, fixtures, ventSegs, connectedStacks }, true, vr, code, findings);
      continue;
    }
    // Otherwise each horizontal branch is its own battery, up to the building drain or stack it joins (IPC 914.1).
    const inBranch = new Set<string>();
    for (const seg of branchSegs) {
      if (inBranch.has(seg.id)) continue;
      const battery = horizontalBranchOf(els, seg);
      for (const s of battery.branchSegs) inBranch.add(s.id);
      if (battery.branchSegs.length === 0) continue;
      checkCircuitBattery(els, battery, false, vr, code, findings);
    }
  }

  return findings;
}

function checkCircuitBattery(
  els: Elements,
  battery: CircuitBattery,
  taggedCircuit: boolean,
  vr: ResolvedPlumbingCodeRules["venting"],
  code: string,
  findings: VentingFinding[],
): void {
  const { branchSegs, fixtures, connectedStacks } = battery;
  // A vent on one fixture's own trap arm vents that fixture alone: it is no circuit vent (IPC 914.2), unless marked as one.
  const armVents = new Set<string>();
  for (const f of fixtures) for (const id of trapArmVents(els, f).ventSegIds) armVents.add(id);
  const ventSegs = [...battery.ventSegs.values()].filter((v) => !armVents.has(v.id) || isMarkedCircuitVent(els, v));

  // Topological battery detection: >= 3 fixtures with no vent of their own and at least 1 vent tapping the branch.
  const unventedFixtures = fixtures.filter((p) => !fixtureVentedOnOwnArm(els, p));
  const isCircuitBranch = taggedCircuit || (unventedFixtures.length >= 3 && ventSegs.length >= 1);
  if (!isCircuitBranch) return;

  const anchor = branchSegs[0]!;
  const branchMaxIn = Math.max(...branchSegs.map((s) => nominalInOf(s.size)));
  const fixtureCount = taggedCircuit ? Math.max(fixtures.length, unventedFixtures.length) : unventedFixtures.length;

  // 1. Max fixtures on a circuit-vented branch (IPC 914.1: default 8)
  if (fixtureCount > vr.circuitVentMaxFixtures) {
    findings.push({
      kind: "circuit_vent",
      code: "circuit_vent_too_many_fixtures",
      severity: "error",
      elementIds: [anchor.id, ...fixtures.map((f) => f.id)],
      anchorId: anchor.id,
      message: `Circuit-vented branch ${runLabel(els, anchor)} serves ${fixtureCount} fixtures, exceeding the ${vr.circuitVentMaxFixtures}-fixture limit (${code} / IPC 914.1)`,
      cite: `${code} / IPC 914.1`,
      fixHint: `split the battery into separate circuit-vented branches of at most ${vr.circuitVentMaxFixtures} fixtures each, or add individual/branch vents`,
    });
  }

  // 2. Minimum circuit vent diameter (IPC 914.3: >= 2" and >= half the horizontal branch drain)
  const minVentIn = Math.max(vr.circuitVentMinSizeIn, branchMaxIn / 2);
  for (const vs of ventSegs) {
    const ventIn = nominalInOf(vs.size);
    if (ventIn + 1e-6 < minVentIn) {
      findings.push({
        kind: "circuit_vent",
        code: "circuit_vent_undersized",
        severity: "error",
        elementIds: [vs.id, anchor.id],
        anchorId: vs.id,
        message: `Circuit vent ${runLabel(els, vs)} is ${Math.round(ventIn * 100) / 100}", smaller than the ${Math.round(minVentIn * 100) / 100}" minimum (>= ${vr.circuitVentMinSizeIn}" and half the ${Math.round(branchMaxIn * 100) / 100}" branch; ${code} / IPC 914.3)`,
        cite: `${code} / IPC 914.3`,
        fixHint: `resize the circuit vent to at least ${Math.round(minVentIn * 100) / 100}"`,
      });
    }
  }

  // 3. Relief vent required when a circuit-vented branch connects to a stack receiving drainage from an upper story (IPC 914.4)
  if (vr.circuitVentRequireReliefVent && connectedStacks.size > 0) {
    const branchElev = levelElevationOf(els, anchor.levelId) + (anchor.start.z + anchor.end.z) / 2;
    const hasUpperDrainage = [...connectedStacks.values()].some((st) => {
      const topZ = Math.max(levelElevationOf(els, st.levelId) + st.start.z, levelElevationOf(els, st.levelId) + st.end.z);
      return topZ > branchElev + 1800; // stack extends >= 6 ft above this branch (upper floor drainage)
    });
    // A circuit-vented branch on a multi-story stack needs at least 2 vent connections (circuit vent + relief vent)
    if (hasUpperDrainage && ventSegs.length < 2) {
      findings.push({
        kind: "circuit_vent",
        code: "circuit_vent_relief_missing",
        severity: "warning",
        elementIds: [anchor.id, ...connectedStacks.keys()],
        anchorId: anchor.id,
        message: `Circuit-vented branch ${runLabel(els, anchor)} joins a stack receiving upper-story drainage with no relief vent (${ventSegs.length} vent connection found; ${code} / IPC 914.4)`,
        cite: `${code} / IPC 914.4`,
        fixHint: "add a relief vent between the most downstream fixture on the circuit-vented branch and the soil/waste stack",
      });
    }
  }
}

// ------------------------------------------------------------------ 2. Island Fixture Venting (IPC 916)

/**
 * Checks island fixture vents (IPC 916):
 *  - Identifies fixtures/runs marked `vent_method: "island"` / `island_vent: true` or
 *    named/described as an island sink/vent, or vent runs looping down below a fixture's
 *    drain elevation (foot vent).
 *  - Prohibits water closets and urinals (`venting.islandVentProhibitWaterCloset`),
 *    requires return/foot vent rising above the fixture's flood-level rim (`venting.islandVentRequireReturnVent`),
 *    and requires cleanout access on the island drain/vent loop (`venting.islandVentRequireCleanout`).
 */
export function checkIslandVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];

  for (const part of elementsOfKind(els, "part")) {
    const def = partDefOf(els, part);
    if (!def || !isPlumbingFixturePart(els, part)) continue;
    const method = partVentMethod(els, part);
    const words = readPartText(def, part);
    const taggedIsland = method === "island" || /\bisland[- ]?(sink|fixture|vent|lav)/i.test(words);

    // Also detect an island loop topologically: fixture vent rises then drops back down below fixture offset (U-loop foot vent)
    let hasLoopVent = false;
    let maxVentZ = Number.NEGATIVE_INFINITY;
    let hasCleanoutNearby = false;
    const fixtureBaseZ = levelElevationOf(els, part.levelId) + part.offsetMm;
    const fixtureRimZ = fixtureBaseZ + (typeof def.typeValues.height === "number" ? def.typeValues.height : 850);

    const ventSeedNodes: string[] = [];
    const drainSeedNodes: string[] = [];
    for (const c of resolveConnectors(def, part.values)) {
      if (c.domain !== "pipe") continue;
      for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) {
        const nbId = nb.includes("#") ? nb.slice(0, nb.indexOf("#")) : nb;
        if (serviceOf(c.systemKind) === "vent") ventSeedNodes.push(nbId);
        if (c.systemKind === "sanitary" || c.systemKind === "grease_waste") drainSeedNodes.push(nbId);
      }
    }

    /** `onNode` returns false to stop the walk going on past that element. */
    const walkLocal = (seeds: readonly string[], maxHops: number, onNode: (el: BimElement) => boolean | void) => {
      const seen = new Set<string>([part.id, ...seeds]);
      const queue: Array<{ id: string; depth: number }> = seeds.map((id) => ({ id, depth: 0 }));
      while (queue.length > 0) {
        const { id, depth } = queue.shift() as { id: string; depth: number };
        const cleanId = id.includes("#") ? id.slice(0, id.indexOf("#")) : id;
        const el = els[cleanId];
        if (!el) continue;
        if (onNode(el) === false) continue;
        if (depth >= maxHops) continue;
        for (const nb of runNeighbours(els, id)) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          queue.push({ id: nb, depth: depth + 1 });
        }
      }
    };

    let ventDropsBelowBase = false;
    let ventRisesAboveRim = false;
    let ventTaggedIsland = false;
    walkLocal(ventSeedNodes, 12, (el) => {
      if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
      if (isVentSegment(els, el)) {
        const vs = systemOf(els, el.systemId);
        if (/\bisland/i.test(segmentLabelOf(el)) || (vs && /\bisland/i.test(vs.name))) ventTaggedIsland = true;
        const z1 = levelElevationOf(els, el.levelId) + el.start.z;
        const z2 = levelElevationOf(els, el.levelId) + el.end.z;
        maxVentZ = Math.max(maxVentZ, z1, z2);
        if (Math.min(z1, z2) < fixtureBaseZ - 150) ventDropsBelowBase = true;
        if (Math.max(z1, z2) >= fixtureRimZ + 150) {
          // Once the fixture's vent has risen 6 in. above its rim it is an ordinary dry vent: where the
          // vent system goes past that (a vent stack down to the floor below) is not this fixture's loop.
          ventRisesAboveRim = true;
          return false;
        }
      }
      return true;
    });
    if (ventDropsBelowBase && ventSeedNodes.length > 0) hasLoopVent = true;
    const isIslandFixture = taggedIsland || hasLoopVent || ventTaggedIsland;
    if (!isIslandFixture) continue;

    // For confirmed island fixtures, continue cleanout discovery past the 6 in. above-rim cutoff along the return/foot vent.
    if (!hasCleanoutNearby) {
      walkLocal(ventSeedNodes, 12, (el) => {
        if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
      });
    }

    // Also inspect local drain segments and nearby cleanout parts (within 6 ft horizontally) for cleanouts (IPC 916.2 / 916.3)
    walkLocal(drainSeedNodes, 6, (el) => {
      if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
    });
    if (!hasCleanoutNearby) {
      for (const co of elementsOfKind(els, "part")) {
        if (!isCleanoutPart(els, co)) continue;
        if (Math.hypot(co.position.x - part.position.x, co.position.y - part.position.y) <= 6 * 304.8) {
          hasCleanoutNearby = true;
          break;
        }
      }
    }

    const partName = part.mark.trim() || part.id;

    // 1. Prohibited fixtures (WC / urinal) on island fixture vent (IPC 916.1)
    if (vr.islandVentProhibitWaterCloset && WATER_CLOSET_OR_URINAL_RE.test(words)) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_prohibited_fixture",
        severity: "error",
        elementIds: [part.id],
        anchorId: part.id,
        message: `${partName} is a water closet/urinal and cannot use an island fixture vent; island venting is restricted to sinks and lavatories (${code} / IPC 916.1)`,
        cite: `${code} / IPC 916.1`,
        fixHint: "provide a conventional individual, wet, or circuit vent instead of an island fixture vent",
      });
    }

    // 2. Return / foot vent must rise above flood-level rim (IPC 916.2)
    if (vr.islandVentRequireReturnVent && (ventSeedNodes.length === 0 || !ventRisesAboveRim)) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_return_missing",
        severity: "error",
        elementIds: [part.id],
        anchorId: part.id,
        message: `Island fixture ${partName} has no return/foot vent rising at least 6" above the fixture flood-level rim (${code} / IPC 916.2)`,
        cite: `${code} / IPC 916.2`,
        fixHint: "route the island loop vent down to a foot vent and extend a vertical vent at least 6 in. above the flood-level rim before connecting to a vent stack",
      });
    }

    // 3. Cleanouts required on island fixture vent / drain loop (IPC 916.2 / 916.3)
    if (vr.islandVentRequireCleanout && !hasCleanoutNearby) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_cleanout_missing",
        severity: "warning",
        elementIds: [part.id],
        anchorId: part.id,
        message: `Island fixture ${partName} has no cleanout on its fixture drain or foot vent loop (${code} / IPC 916.2)`,
        cite: `${code} / IPC 916.2`,
        fixHint: "install cleanouts on the island fixture drain and foot vent for rodding access",
      });
    }
  }

  return findings;
}

// ------------------------------------------------------------------ 3. Waste Stack Vent (IPC 913)

/** A vertical drain shorter than this is not a story-high stack (the same height the trap check takes for a stack). */
export const STACK_MIN_RISE_MM = 1800;

/** The contiguous vertical drain segments (and the fittings joining them) that `seedId` belongs to. */
function verticalDrainStack(els: Elements, seedId: string): { readonly ids: Set<string>; readonly segs: RunSegment[] } {
  const segs: RunSegment[] = [];
  const queue: string[] = [seedId];
  const ids = new Set<string>([seedId]);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const el = els[id];
    if (isDrainSegment(els, el) && isVertical(el)) {
      segs.push(el);
    } else if (el?.kind !== "run_fitting") {
      continue;
    }
    for (const nb of runNeighbours(els, id)) {
      if (ids.has(nb) || nb.includes("#")) continue;
      const nbEl = els[nb];
      if ((isDrainSegment(els, nbEl) && isVertical(nbEl)) || nbEl?.kind === "run_fitting") {
        ids.add(nb);
        queue.push(nb);
      }
    }
  }
  return { ids, segs };
}

/** The highest point of a stack, in world coordinates. */
function stackTop(els: Elements, stackSegs: readonly RunSegment[]): { readonly x: number; readonly y: number; readonly z: number } {
  let top = { x: 0, y: 0, z: -Infinity };
  for (const s of stackSegs) {
    for (const p of [s.start, s.end]) {
      const z = worldZ(els, s.levelId, p.z);
      if (z > top.z) top = { x: p.x, y: p.y, z };
    }
  }
  return top;
}

/** The lowest point of a stack, in world coordinates. */
function stackBottomZ(els: Elements, stackSegs: readonly RunSegment[]): number {
  return Math.min(...stackSegs.flatMap((s) => [worldZ(els, s.levelId, s.start.z), worldZ(els, s.levelId, s.end.z)]));
}

/** How far off the stack's axis a vent pipe may start and still read as the stack going on up (drawing tolerance). */
export const STACK_VENT_AXIS_TOL_MM = 50;

/**
 * The stack goes on up as a vent: a vertical vent pipe rises from its top on the same axis, starting
 * within STACK_VENT_AXIS_TOL_MM of the stack top (a stack-to-vent change of system the kernel draws
 * as two runs meeting at the same point). A fixture's own vent rising beside its trap-arm drop is
 * not this: it stands off the drop's axis.
 */
function stackVentsOnAxis(els: Elements, top: ReturnType<typeof stackTop>): RunSegment[] {
  const ventEnds = ventEndsOf(els);
  const near = new Set(ventEndsNear(ventEnds, top.x, top.y, top.x, top.y, STACK_VENT_AXIS_TOL_MM).map((p) => p.at));
  const out: RunSegment[] = [];
  for (const at of [...near].sort((a, b) => a - b)) {
    const vs = ventEnds.segs[at] as RunSegment;
    if (!isVertical(vs)) continue;
    const zStart = worldZ(els, vs.levelId, vs.start.z);
    const zEnd = worldZ(els, vs.levelId, vs.end.z);
    const foot = zStart <= zEnd ? { x: vs.start.x, y: vs.start.y, z: zStart } : { x: vs.end.x, y: vs.end.y, z: zEnd };
    if (Math.max(zStart, zEnd) <= top.z) continue;
    if (Math.hypot(foot.x - top.x, foot.y - top.y) <= STACK_VENT_AXIS_TOL_MM && Math.abs(foot.z - top.z) <= STACK_VENT_AXIS_TOL_MM) out.push(vs);
  }
  return out;
}

function stackContinuesAsFullSizeVent(els: Elements, stackSegs: readonly RunSegment[]): boolean {
  const stackSizeIn = Math.max(...stackSegs.map((s) => nominalInOf(s.size)));
  return stackVentsOnAxis(els, stackTop(els, stackSegs)).some((vs) => nominalInOf(vs.size) + 1e-6 >= stackSizeIn);
}

/**
 * The fixtures whose branches drain into a stack above its foot, and their levels. The walk leaves out
 * what sits at the foot (the drain the stack empties into, and any branch joining there), so a
 * one-storey stack on a building drain shared with taller stacks still reads as one storey.
 */
function fixturesDrainingIntoStack(els: Elements, ids: ReadonlySet<string>, stackSegs: readonly RunSegment[]): Map<string, string> {
  const footZ = stackBottomZ(els, stackSegs) + 50;
  const fixtures = new Map<string, string>();
  const seen = new Set<string>(ids);
  const queue: string[] = [];
  const atFoot = (el: BimElement): boolean => {
    if (el.kind === "run_segment") return Math.max(worldZ(els, el.levelId, el.start.z), worldZ(els, el.levelId, el.end.z)) <= footZ;
    if (el.kind === "run_fitting") return worldZ(els, el.levelId, el.position.z) <= footZ;
    return false;
  };
  const visit = (nb: string): void => {
    if (seen.has(nb)) return;
    seen.add(nb);
    queue.push(nb);
  };
  for (const id of ids) {
    // A bottom tap belongs to the vertical group. Its pitched host can rise above
    // the foot far upstream, but no flow from that host enters this stack.
    const junction = els[id];
    if (junction?.kind === "run_fitting" && atFoot(junction)) continue;
    for (const nb of runNeighbours(els, id)) {
      const nbEl = els[nb];
      if (nbEl && atFoot(nbEl)) continue;
      visit(nb);
    }
  }
  while (queue.length > 0) {
    const node = queue.shift() as string;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const part = els[node.slice(0, hash)];
      if (part?.kind === "part" && isPlumbingFixturePart(els, part)) fixtures.set(part.id, part.levelId);
      continue;
    }
    const el = els[node];
    if (!el || (el.kind !== "run_fitting" && !isDrainSegment(els, el)) || atFoot(el)) continue;
    for (const nb of runNeighbours(els, node)) visit(nb);
  }
  return fixtures;
}

/**
 * A short vertical drain that starts at a fixture's own drain connector is that fixture's tail
 * (the drop from its trap down to the branch), not a soil or waste stack: a fixture discharges
 * into a stack through its branch. Without this, a lavatory's 1-1/4" tail was taken as a stack
 * and given the DFU of every fixture on its branch.
 */
function isFixtureTail(els: Elements, group: ReadonlySet<string>, stackSegs: readonly RunSegment[]): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  const segIds = new Set<string>();
  for (const s of stackSegs) {
    segIds.add(s.id);
    for (const z of [worldZ(els, s.levelId, s.start.z), worldZ(els, s.levelId, s.end.z)]) {
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  }
  if (hi - lo >= STACK_MIN_RISE_MM) return false;
  // A fixture tail serves only its single originating fixture and receives no other drainage branches.
  const fixtures = new Set<string>();
  const externalDrainSegs = new Set<string>();
  for (const id of group) {
    const el = els[id];
    if (el?.kind === "run_fitting" && el.host && segIds.has(el.host.segmentId) && (el.fittingType === "wye" || el.fittingType === "tee" || el.fittingType === "tap")) {
      return false;
    }
    for (const nb of runNeighbours(els, id)) {
      if (group.has(nb)) continue;
      const hash = nb.indexOf("#");
      if (hash >= 0) {
        const partId = nb.slice(0, hash);
        const part = els[partId];
        if (part?.kind === "part" && isPlumbingFixturePart(els, part)) fixtures.add(partId);
        continue;
      }
      const nbEl = els[nb];
      if (isDrainSegment(els, nbEl)) externalDrainSegs.add(nbEl.id);
    }
  }
  return fixtures.size === 1 && externalDrainSegs.size <= 1;
}

const STACK_VENT_NAME_RE = /\bstack[- ]?vent/i;

/**
 * The vent pipes that carry a stack on up as its stack vent, whatever their size: a vertical vent rising
 * on the stack's axis from its top (two runs meeting at a change of system), or a vent joined to the stack
 * at its top. A vent joined lower down (a relief or yoke vent) or standing beside the top (a fixture's own
 * vent next to its drop) is not the stack vent, so it is not sized against the stack.
 */
function stackVentsOf(els: Elements, ids: ReadonlySet<string>, stackSegs: readonly RunSegment[]): Map<string, RunSegment> {
  const top = stackTop(els, stackSegs);
  const lowZ = (vs: RunSegment): number => Math.min(worldZ(els, vs.levelId, vs.start.z), worldZ(els, vs.levelId, vs.end.z));
  const out = new Map<string, RunSegment>();
  for (const id of ids) {
    for (const nb of runNeighbours(els, id)) {
      const vs = els[nb];
      if (isVentSegment(els, vs) && lowZ(vs) >= top.z - STACK_VENT_AXIS_TOL_MM) out.set(vs.id, vs);
    }
  }
  for (const vs of stackVentsOnAxis(els, top)) out.set(vs.id, vs);
  return out;
}

/** Joined vents are found by walking the links. For unlinked ends, use the same unique
 * 3D drain tap as the layout check, never the vent of a nearby fixture or parallel branch. */
function ventEndsAtBranch(els: Elements, branchSegs: readonly RunSegment[]): Set<number> {
  const { tapsOnDrain } = ventPipeIndex(els);
  const { byId } = ventEndsOf(els);
  const found = new Set<number>();
  for (const seg of branchSegs) {
    for (const tap of tapsOnDrain.get(seg.id) ?? []) {
      const at = byId.get(tap.ventSegId);
      if (at !== undefined) found.add(at);
    }
  }
  return found;
}

/**
 * A fixture draining into a stack is vented apart from the stack's own vent: by its own vent or air
 * admittance valve (IPC 918), by a vent on its branch before the branch reaches the stack (branch
 * or circuit vent, IPC 914), by a horizontal wet vent from a dry-vented lavatory on the same branch and
 * level (IPC 912). A declared circuit or island method counts only with a vent on its branch: a vent
 * pipe joined to it, or one whose end stands on it as the circuit check reads a circuit vent (IPC 914.2 / 916).
 */
function ventedApartFromStack(els: Elements, part: PartInstance, stackIds: ReadonlySet<string>): boolean {
  if (fixtureHasOwnVent(els, part, true)) return true;
  // A declared method is no vent by itself (#1166 review): a circuit or island fixture needs a vent on its
  // branch. Where a circuit vent sits along the battery (IPC 914.2) is the circuit check's to judge.
  const method = partVentMethod(els, part);
  const def = partDefOf(els, part);
  if (!def) return false;
  const seeds: string[] = [];
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
    seeds.push(...runNeighbours(els, `${part.id}#${c.id}`));
  }
  // The branch between the fixture and the stack: drains and fittings, short of the stack and of any other story-high stack.
  const seen = new Set<string>([part.id, ...stackIds, ...seeds]);
  const queue = seeds.filter((id) => !stackIds.has(id));
  const branchFixtures: PartInstance[] = [];
  const horizontalBranch: RunSegment[] = [];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const other = els[node.slice(0, hash)];
      if (other?.kind === "part" && other.id !== part.id && isPlumbingFixturePart(els, other)) branchFixtures.push(other);
      continue;
    }
    const el = els[node];
    if (el?.kind === "run_segment") {
      const vent: boolean = isVentSegment(els, el);
      if (vent) return true;
      const drain: boolean = isDrainSegment(els, el);
      if (!drain) continue;
      if (isVertical(el) && Math.abs(worldZ(els, el.levelId, el.end.z) - worldZ(els, el.levelId, el.start.z)) >= STACK_MIN_RISE_MM) continue;
      if (!isVertical(el)) horizontalBranch.push(el);
    } else if (el?.kind !== "run_fitting") {
      continue;
    }
    for (const nb of runNeighbours(els, node)) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  if ((method === "circuit" || method === "island") && ventEndsAtBranch(els, horizontalBranch).size > 0) return true;
  if (!BATHROOM_GROUP_WET_VENT_RE.test(readPartText(def, part))) return false;
  return branchFixtures.some((other) => {
    if (other.levelId !== part.levelId || !fixtureHasOwnVent(els, other)) return false;
    const oDef = partDefOf(els, other);
    return oDef !== null && WET_VENT_SOURCE_RE.test(readPartText(oDef, other));
  });
}

/**
 * Checks stack-vented waste stacks (Waste Stack Vent, IPC 913):
 *  - Detects stacks explicitly marked `vent_method: "stack"` / `stack_vent: true` / `waste_stack_vent: true`,
 *    OR vertical sanitary stacks that >= 2 fixtures drain through with no other vent (individual, AAV, branch,
 *    circuit or horizontal wet vent), OR one such fixture on a stack that goes on up as a vent.
 *    A vertical drain that only one fixture drains through is that fixture's drain, not a stack.
 *  - Checks the stack vent is not smaller than the stack (IPC 913.3) and the total DFU within
 *    `venting.stackVentMaxDfu` or IPC Table 913.4, and, only when a project sets
 *    `venting.stackVentMaxStories` (a firm or jurisdiction rule, not IPC), the stories it serves.
 */
export function checkStackVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];

  const verticalDrains = elementsOfKind(els, "run_segment").filter((s) => isDrainSegment(els, s) && isVertical(s));
  const visitedStack = new Set<string>();

  for (const seed of verticalDrains) {
    if (visitedStack.has(seed.id)) continue;

    // Collect contiguous vertical stack segments
    const { ids: localStack, segs: stackSegs } = verticalDrainStack(els, seed.id);
    for (const s of stackSegs) visitedStack.add(s.id);
    if (stackSegs.length === 0) continue;
    if (isFixtureTail(els, localStack, stackSegs)) continue;

    // Only fixtures whose flow passes through the stack (their branches join it above its foot) count toward its
    // fixture units and levels.
    const upstream = fixturesDrainingIntoStack(els, localStack, stackSegs);
    const stackVentSegs = stackVentsOf(els, localStack, stackSegs);
    const sys = systemOf(els, stackSegs[0]!.systemId);
    let explicitStackVent = Boolean(sys && STACK_VENT_NAME_RE.test(sys.name)) ||
      [...stackVentSegs.values()].some((vs) => STACK_VENT_NAME_RE.test(systemOf(els, vs.systemId)?.name ?? "") || STACK_VENT_NAME_RE.test(segmentLabelOf(vs)));
    // One such fixture makes the vertical drain that fixture's own drain, however many segments lie between them
    // (#1147), unless the stack is marked stack-vented: its system, its vent continuation, or the fixture says so.
    if (upstream.size === 1 && !explicitStackVent) {
      const only = els[[...upstream.keys()][0]!];
      if (only?.kind !== "part" || partVentMethod(els, only) !== "stack") continue;
    }

    // A fixture vented some other way (its own vent or AAV, a branch or circuit vent, a horizontal wet vent) does not rely on the stack vent.
    const unventedFixtures = new Map<string, PartInstance>();
    for (const partId of upstream.keys()) {
      const part = els[partId];
      if (part?.kind !== "part") continue;
      if (partVentMethod(els, part) === "stack") {
        explicitStackVent = true;
        unventedFixtures.set(part.id, part);
      } else if (!ventedApartFromStack(els, part, localStack)) {
        unventedFixtures.set(part.id, part);
      }
    }
    const fixtures = [...unventedFixtures.values()];
    // Evidence of stack venting: an explicit mark, two or more fixtures with no other vent, or one such fixture on a stack that goes on up as a vent.
    if (!explicitStackVent && fixtures.length < 2 && !(fixtures.length === 1 && stackVentSegs.size > 0)) continue;

    const anchor = stackSegs[0]!;
    const stackMaxIn = Math.max(...stackSegs.map((s) => nominalInOf(s.size)));
    const distinctLevels = new Set<string>(fixtures.map((f) => f.levelId));

    // 1. Stories served: a project rule only (the IPC sets no story limit on a waste stack vent).
    if (vr.stackVentMaxStories !== null && distinctLevels.size > vr.stackVentMaxStories) {
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_too_many_stories",
        severity: "error",
        elementIds: [anchor.id, ...fixtures.map((f) => f.id)],
        anchorId: anchor.id,
        message: `Stack-vented stack ${runLabel(els, anchor)} serves unvented fixtures across ${distinctLevels.size} levels (max ${vr.stackVentMaxStories} set by this project's plumbing settings for stack venting without individual, branch or relief vents)`,
        cite: "Project plumbing settings (venting.stackVentMaxStories)",
        fixHint: "add individual, wet, or branch vents for lower-story fixtures discharging into a multi-story soil/waste stack",
      });
    }

    // 2. The stack vent is not smaller than the waste stack (IPC 913.3)
    for (const sv of stackVentSegs.values()) {
      const svIn = nominalInOf(sv.size);
      if (svIn + 1e-6 < stackMaxIn) {
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_undersized",
          severity: "error",
          elementIds: [sv.id, anchor.id],
          anchorId: sv.id,
          message: `Stack vent ${runLabel(els, sv)} (${Math.round(svIn * 100) / 100}") is smaller than the ${Math.round(stackMaxIn * 100) / 100}" stack it continues (${code} / IPC 913.3)`,
          cite: `${code} / IPC 913.3`,
          fixHint: `extend the stack vent full-size (${Math.round(stackMaxIn * 100) / 100}") to the vent terminal`,
        });
      }
    }

    // 3. Stack vent DFU capacity (project override or IPC Table 913.4)
    const totalDfu = fixtures.reduce((sum, f) => sum + fixtureDfu(els, f), 0);
    const table = IPC_913_4_MAX_DFU.find((row) => stackMaxIn <= row.sizeIn + 1e-6);
    const maxDfu = vr.stackVentMaxDfu ?? table?.maxDfu ?? 100;
    if (totalDfu > maxDfu + 1e-6) {
      const cite = vr.stackVentMaxDfu !== null
        ? "Project plumbing settings (venting.stackVentMaxDfu)"
        : table ? `${code} / IPC Table 913.4` : "Fallback limit outside the stack vent table";
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_over_dfu",
        severity: "error",
        elementIds: [anchor.id, ...fixtures.map((f) => f.id)],
        anchorId: anchor.id,
        message: `Stack-vented stack ${runLabel(els, anchor)} (${Math.round(stackMaxIn * 100) / 100}") carries ${Math.round(totalDfu * 10) / 10} DFU, exceeding the ${maxDfu} DFU limit (${cite})`,
        cite,
        fixHint: "upsize the waste stack or add individual/branch vents to the fixtures",
      });
    }
  }

  return findings;
}

// ------------------------------------------------------------------ 4. IPC Trap Venting Compliance (IPC 901.2 / 909.1 / 912)

const BATHROOM_GROUP_WET_VENT_RE = /\b(water[- ]?closet|toilet|wc|urinal|shower|tub|bathtub|floor[- ]?drain)\b/i;
const WET_VENT_SOURCE_RE = /\b(lavator\w*|lav|hand[- ]?sink)\b/i;

/**
 * Verifies that every connected sanitary/grease plumbing fixture trap is properly vented
 * per IPC Chapter 9:
 *  - Individual / common dry vent attached to the fixture's vent connector (IPC 910 / 911), OR
 *  - Horizontal bathroom-group wet vent from a dry-vented lavatory on the SAME horizontal
 *    branch / story (IPC 912), OR
 *  - Branch / circuit vent tapping the fixture's horizontal drainage branch (IPC 914 / 915), OR
 *  - Compliant single-story waste stack vent extending full-size upward to a vent (IPC 913).
 *
 * Unvented fixtures (especially upper-level fixtures draining into a soil stack with no
 * vent branch tying into the vent stack) are flagged with `unvented_fixture_trap`.
 */
export function checkTrapVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];
  // Per vertical drain segment: the above-foot fixtures when the stack continues full-size as a vent.
  const stackVentFixtures = new Map<string, ReadonlyMap<string, string> | null>();

  for (const part of elementsOfKind(els, "part")) {
    if (part.planned !== undefined) continue;
    if (!isPlumbingFixturePart(els, part)) continue;
    const def = partDefOf(els, part);
    if (!def) continue;

    // Must actually be connected to a sanitary or grease_waste drain (unrouted placeholders are checked separately)
    const drainSeeds: string[] = [];
    for (const c of resolveConnectors(def, part.values)) {
      if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
      for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) drainSeeds.push(nb);
    }
    if (drainSeeds.length === 0) continue;

    // 1. A direct individual/common vent, including a modeled AAV on this fixture.
    // AAV presence is topology only. It doesn't establish installation compliance
    // or satisfy the building's outdoor vent or another fixture's wet vent (IPC 918).
    if (fixtureHasOwnVent(els, part, true)) continue;

    // 2. Walk this fixture's SAME-STORY horizontal drainage branch (stop at multi-story vertical soil stacks >= 1800 mm!)
    const seen = new Set<string>([part.id, ...drainSeeds]);
    const queue: string[] = [...drainSeeds];
    const sameBranchFixtures: PartInstance[] = [];
    let hasBranchVent = false;
    let joinedMultiStoryStack = false;
    let hasSingleStoryStackVent = false;

    while (queue.length > 0) {
      const node = queue.shift() as string;
      const hash = node.indexOf("#");
      if (hash >= 0) {
        const pid = node.slice(0, hash);
        if (pid === part.id) continue;
        const other = els[pid];
        if (other?.kind === "part" && isPlumbingFixturePart(els, other)) {
          sameBranchFixtures.push(other);
        }
        continue;
      }
      const el = els[node];
      if (!el) continue;
      if (el.kind === "run_segment") {
        const ventFlag: boolean = isVentSegment(els, el);
        if (ventFlag) {
          hasBranchVent = true;
          continue;
        }
        const drainFlag: boolean = isDrainSegment(els, el);
        if (!drainFlag) continue;
        if (isVertical(el)) {
          // A stack (not this or another fixture's own tail) that goes on up as a vent: a stack vent.
          // Reaching the stack from its outlet doesn't mean this fixture drains into its vented portion.
          let fixtures = stackVentFixtures.get(el.id);
          if (fixtures === undefined) {
            const stack = verticalDrainStack(els, el.id);
            fixtures = !isFixtureTail(els, stack.ids, stack.segs) && stackContinuesAsFullSizeVent(els, stack.segs)
              ? fixturesDrainingIntoStack(els, stack.ids, stack.segs)
              : null;
            for (const s of stack.segs) stackVentFixtures.set(s.id, fixtures);
          }
          if (fixtures) {
            if (fixtures.has(part.id)) {
              if ([...fixtures.values()].every((l) => l === part.levelId)) hasSingleStoryStackVent = true;
              else joinedMultiStoryStack = true;
            }
            continue; // What lies beyond the stack is not this fixture's branch.
          }
          const riseMm = Math.abs(el.end.z - el.start.z);
          if (riseMm >= STACK_MIN_RISE_MM) {
            joinedMultiStoryStack = true;
            continue; // Do NOT cross into another story's fixtures!
          }
        }
      } else if (el.kind !== "run_fitting") {
        continue;
      }
      for (const nb of runNeighbours(els, node)) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
    }

    // Direct branch / circuit vent tapping this horizontal branch
    if (hasBranchVent) continue;

    // IPC 912 horizontal wet venting: bathroom-group fixture (WC, urinal, shower/tub, FD) sharing
    // the SAME horizontal branch on the SAME floor with a dry-vented lavatory!
    const words = readPartText(def, part);
    const isBathroomWetVentCandidate = BATHROOM_GROUP_WET_VENT_RE.test(words);
    if (isBathroomWetVentCandidate) {
      const hasSameFloorVentedLav = sameBranchFixtures.some((other) => {
        if (other.levelId !== part.levelId) return false;
        if (!fixtureHasOwnVent(els, other)) return false;
        const oDef = partDefOf(els, other);
        return oDef ? WET_VENT_SOURCE_RE.test(readPartText(oDef, other)) : false;
      });
      if (hasSameFloorVentedLav) continue;
    }

    // IPC 913 single-story waste stack vent (only when not on a multi-story unvented stack)
    if (hasSingleStoryStackVent && !joinedMultiStoryStack) continue;

    const partName = part.mark.trim() || part.id;
    findings.push({
      kind: "trap_vent",
      code: "unvented_fixture_trap",
      severity: "error",
      elementIds: [part.id],
      anchorId: part.id,
      message: `${partName} drains to sanitary/waste with no vent branch, horizontal wet vent (IPC 912), or circuit vent protecting its trap (${code} / IPC 901.2 / 909.1)`,
      cite: `${code} / IPC 901.2`,
      fixHint: `connect ${partName}'s vent port to a branch vent header tied into the vent stack (VTR), or wet-vent via a dry-vented lavatory on the same horizontal bathroom-group branch`,
    });
  }

  return findings;
}

/** Runs circuit, island, stack, and trap venting checks together. */
// ------------------------------------------------------------------ 5. Vent connections to drains (IPC 905.3 / 918)

/**
 * How each vent meets the drain it relieves, and what ends it:
 *  - A dry vent taken off a horizontal drain from its side or its bottom is flagged: the vent joins
 *    a horizontal drain above its centreline (IPC 905.3), which here is a takeoff on the drain's top.
 *    A takeoff on an upright drain (a stack) is not judged.
 *  - Every air admittance valve joined to vent piping is reported as not verified. The model shows
 *    that the valve is there, not that its listing, height above the drain, access and location
 *    meet IPC 918. Unknown is reported, not passed.
 */
export function checkVentConnections(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  // One scan per model state: the lint rules ask once per vent system and per rule.
  if (rulesOverride === undefined) {
    const cached = VENT_CONNECTIONS.get(model.elements);
    if (cached) return cached;
    const found = scanVentConnections(model.elements, undefined);
    VENT_CONNECTIONS.set(model.elements, found);
    return found;
  }
  return scanVentConnections(model.elements, rulesOverride);
}

const VENT_CONNECTIONS = new WeakMap<Elements, readonly VentingFinding[]>();

/** A drain a vent may be taken off: one whose service counts in drainage fixture units (sanitary, grease waste, indirect waste). */
function isVentedDrain(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && primaryQuantity(sys.systemKind) === "dfu";
}

function scanVentConnections(els: Elements, rulesOverride: ResolvedPlumbingCodeRules | undefined): readonly VentingFinding[] {
  const code = codeRulesFor(els, rulesOverride).codeBasis;
  const findings: VentingFinding[] = [];
  for (const fitting of elementsOfKind(els, "run_fitting")) {
    const host = fitting.host ? els[fitting.host.segmentId] : undefined;
    const ventSystem = els[fitting.systemId];
    if (!fitting.host || ventSystem?.kind !== "mep_system" || serviceOf(ventSystem.systemKind) !== "vent") continue;
    if (!isVentedDrain(els, host) || isVertical(host) || fitting.host.face === "top") continue;
    const where = fitting.host.face === "bottom" ? "bottom" : "side";
    findings.push({
      kind: "vent_connection",
      code: "vent_takeoff_below_centerline",
      severity: "warning",
      elementIds: [fitting.id, host.id],
      anchorId: fitting.id,
      message: `The vent leaves ${runLabel(els, host)} from its ${where}. A dry vent joins a horizontal drain above the drain's centreline (${code} / IPC 905.3)`,
      cite: `${code} / IPC 905.3`,
      fixHint: "take the vent off the top of the drain (a branch with face: top), then turn it where it needs to go",
    });
  }
  for (const part of elementsOfKind(els, "part")) {
    if (part.planned !== undefined || !part.links) continue;
    const port = Object.keys(part.links).sort().find((id) => isAirAdmittanceVent(els, `${part.id}#${id}`, part.levelId));
    if (port === undefined) continue;
    const name = part.mark.trim() || "An air admittance valve";
    findings.push({
      kind: "vent_connection",
      code: "aav_installation_not_verified",
      severity: "info",
      elementIds: [part.id],
      anchorId: part.id,
      message: `${name} is an air admittance valve. The model shows it is connected, not that it is installed to code: its listing, its height above the drain it vents, an accessible and ventilated location, and a vent to the outdoors elsewhere on the system are not checked (${code} / IPC 918)`,
      cite: `${code} / IPC 918`,
      fixHint: "check the valve against the listed conditions and record the result; keep at least one vent to the open air on the drainage system",
    });
  }
  return findings;
}

export function checkAllPlumbingVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const rules = codeRulesFor(model.elements, rulesOverride);
  return [
    ...checkCircuitVenting(model, rules),
    ...checkIslandVenting(model, rules),
    ...checkStackVenting(model, rules),
    ...checkTrapVenting(model, rules),
    ...checkVentConnections(model, rules),
  ];
}
