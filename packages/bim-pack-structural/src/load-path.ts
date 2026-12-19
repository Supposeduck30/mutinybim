import { activePackSet, elementPlacementOf, serviceNetworkTotals, type NetworkAdapter, type NetworkAdapterItem, type NetworkAggregation, type NetworkQuantities } from "@permitzip/bim-pack/runtime";
import { derivedZoneRule, derivedZonesOfHost } from "@permitzip/bim-kernel/spaces";
import { lengthText, unitSystemOf, type UnitSystem } from "@permitzip/bim-kernel";
import type { ModelState, Vec2 } from "@permitzip/bim-kernel/types";
import { fromCanonical, type Quantity } from "@permitzip/bim-units";
import { GRAVITY_LOAD_SERVICE_ID, LOAD_KEYS, LOAD_PATH_ADAPTER_ID } from "./catalog";
import { beamExtentOf, frameOf, frameSupportsOf, type Frame, type FrameBeam, type FrameColumn, type FrameDeck, type FrameFooting, type FrameSupportColumn, type FrameSupports } from "./frame";
import { liveLoadRate } from "./live-loads";
import { simpleBeam, SimpleBeamInputError, type PointLoad } from "./simple-beam";
import { carriesDeck, deckPointShares } from "./tributary";
import { TRIBUTARY_RULE_ID } from "./tributary-zone";

/**
 * The gravity load path (KERNEL-FOUNDATION §3.5): a `struct.gravity_load`
 * network whose nodes are members and supports. Each beam is a simple span:
 * its uniform load (self-weight, and live and superimposed dead load over its
 * tributary strip) and its point loads (equipment standing on it or on the
 * deck beside it, and the reactions of beams bearing on it) give two end
 * reactions. Each end bears on a column, else on a beam (a double tee on a
 * girder's ledge, a filler beam framed into a girder), whose span takes the
 * reaction as a point load at that station; carried beams are solved before
 * their carriers. Each column bears on a footing or on the column below, also
 * through a girder seated on that column's top (the lower column stops under
 * the girder at the level the upper one stands on). The pack contributes that network (`LOAD_PATH_ADAPTER`)
 * and the kernel totals it downward (`serviceNetworkTotals`: `networkTotals`
 * over `accumulateBelow`, each load-case key summed), the same core electrical
 * demand totals through.
 *
 * One service-level case: dead (member self-weight and a deck's superimposed
 * dead load), live (by use, ASCE 7-22 Table 4.3-1, unreduced) and equipment
 * (operating weights; ASCE 7 counts fixed equipment as dead load, kept apart
 * here so it can be traced). No load factors or combinations: those are
 * scenarios (round 6). Footing and slab self-weight are not counted (a field
 * topping goes in as the deck's superimposed dead load); bearing walls are
 * not followed.
 */

export const LOAD_CASES = ["dead", "live", "equipment"] as const;
export type LoadCase = (typeof LOAD_CASES)[number];

/** Newtons by case, inside the walk. */
type Vector = Readonly<Record<LoadCase, number>>;

const ZERO: Vector = { dead: 0, live: 0, equipment: 0 };

const addVectors = (a: Vector, b: Vector): Vector => ({ dead: a.dead + b.dead, live: a.live + b.live, equipment: a.equipment + b.equipment });

export interface CaseLoads {
  readonly dead: Quantity<"force">;
  readonly live: Quantity<"force">;
  readonly equipment: Quantity<"force">;
  /** The service-level total: dead + live + equipment, unfactored. */
  readonly total: Quantity<"force">;
}

function loads(v: Vector): CaseLoads {
  return {
    dead: fromCanonical("force", v.dead),
    live: fromCanonical("force", v.live),
    equipment: fromCanonical("force", v.equipment),
    total: fromCanonical("force", v.dead + v.live + v.equipment),
  };
}

export interface BeamLoadResult {
  readonly id: string;
  readonly label: string;
  readonly span: Quantity<"length">;
  readonly uniformDead: Quantity<"line_load">;
  readonly uniformLive: Quantity<"line_load">;
  /** Equipment standing on it and the end reactions of beams bearing on it: `load` is the total, `cases` by case. */
  readonly pointLoads: readonly { readonly from: string; readonly load: Quantity<"force">; readonly at: Quantity<"length">; readonly cases: CaseLoads }[];
  readonly startColumnId: string | null;
  readonly endColumnId: string | null;
  /** The beam each end bears on (a girder's ledge or seat) when no column carries it. */
  readonly startBeamId: string | null;
  readonly endBeamId: string | null;
  readonly startReaction: CaseLoads;
  readonly endReaction: CaseLoads;
  readonly maxMoment: Quantity<"moment">;
  readonly maxMomentAt: Quantity<"length">;
  /** Largest elastic bending deflection (positive down), present only when both explicit `E` and catalog `Ix` are available. */
  readonly maxDeflection?: Quantity<"length">;
  /** Distance from beam start to `maxDeflection`; present with `maxDeflection`. */
  readonly maxDeflectionAt?: Quantity<"length">;
  /** Largest elastic bending deflection under the modeled live load only. */
  readonly maxLiveDeflection?: Quantity<"length">;
  /** Distance from beam start to `maxLiveDeflection`; present with `maxLiveDeflection`. */
  readonly maxLiveDeflectionAt?: Quantity<"length">;
}

export interface ColumnLoadResult {
  readonly id: string;
  readonly label: string;
  /** What it bears on: a footing, the column below, or nothing. */
  readonly bearsOn: Bearing;
  /** Everything it carries down, its own weight included. */
  readonly load: CaseLoads;
}

export interface FootingLoadResult {
  readonly id: string;
  readonly label: string;
  readonly columnIds: readonly string[];
  readonly load: CaseLoads;
}

export interface LoadPathResult {
  readonly beams: readonly BeamLoadResult[];
  readonly columns: readonly ColumnLoadResult[];
  readonly footings: readonly FootingLoadResult[];
  /** Beam ends that bear on no column or beam, and their reactions (they reach no footing). */
  readonly unsupportedBeamEnds: readonly { readonly beamId: string; readonly end: "start" | "end"; readonly load: CaseLoads }[];
  /** What the walk could not count, in plain words. */
  readonly problems: readonly string[];
  readonly basis: string;
}

export const LOAD_PATH_BASIS = "One service-level case (dead + live + equipment, unfactored). Dead load is member self-weight plus each deck's superimposed dead load; slab, footing and wall self-weight are not counted. Live load by use from ASCE 7-22 Table 4.3-1, unreduced. Load combinations are not applied.";

/** A beam end this far beyond a column's half-size, in plan, still bears on it. */
const BEARING_SLACK_MM = 50;
/** Heights this close are the same bearing elevation (a beam's depth below its top, a base plate). */
const BEARING_HEIGHT_MM = 600;
/**
 * A column stopped this far at most under the level the next column stands
 * on still carries it: the girder seated between them (the deepest catalogue
 * member is a 7 ft spandrel). A gap any larger is a storey, not a seat.
 */
const SEAT_GAP_MM = 2500;
/** A beam bears on another only when it meets it at this angle or more (not one continuing the other's line). */
const MIN_BEARING_SIN = Math.sin((20 * Math.PI) / 180);

const sub = (a: Vec2, b: Vec2) => ({ x: a.x - b.x, y: a.y - b.y });
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Station along a beam (mm from its start) and distance off its line. */
function onBeam(beam: FrameBeam, p: Vec2): { readonly station: number; readonly off: number; readonly length: number } {
  const d = sub(beam.end, beam.start);
  const length = Math.hypot(d.x, d.y);
  const q = sub(p, beam.start);
  const station = length > 0 ? (q.x * d.x + q.y * d.y) / length : 0;
  const off = length > 0 ? Math.abs(q.x * d.y - q.y * d.x) / length : Math.hypot(q.x, q.y);
  return { station, off, length };
}

function onFooting(f: FrameFooting, p: Vec2): boolean {
  const r = (-f.rotationDeg * Math.PI) / 180;
  const q = sub(p, f.position);
  const x = q.x * Math.cos(r) - q.y * Math.sin(r);
  const y = q.x * Math.sin(r) + q.y * Math.cos(r);
  return Math.abs(x) <= f.size.x / 2 + 25 && Math.abs(y) <= f.size.y / 2 + 25;
}

/** Plan buckets so a bearing search reads the few nearby supports, not all of them. */
class Buckets<T extends { readonly position: Vec2 }> {
  private readonly cells = new Map<string, T[]>();
  constructor(
    items: readonly T[],
    private readonly cellMm: number,
  ) {
    for (const it of items) {
      const k = this.key(it.position.x, it.position.y);
      const list = this.cells.get(k);
      if (list) list.push(it);
      else this.cells.set(k, [it]);
    }
  }
  private key(x: number, y: number): string {
    return `${Math.floor(x / this.cellMm)},${Math.floor(y / this.cellMm)}`;
  }
  near(p: Vec2): T[] {
    const cx = Math.floor(p.x / this.cellMm);
    const cy = Math.floor(p.y / this.cellMm);
    const out: T[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(...(this.cells.get(`${cx + dx},${cy + dy}`) ?? []));
    return out;
  }
}

/**
 * The column a beam end bears on: at a bearing height, its plan point within
 * the column's half-size plus 50 mm; the nearest when two reach. With `face`,
 * also a member hung on the column's face (a spandrel beside it): its depth
 * alongside the column's height, its plan point within the half-size plus the
 * member's half-width, up to the column's half-size again (so a wide double
 * tee's flange over a column is not taken as bearing on it).
 */
function bearingColumn<C extends FrameSupportColumn>(columns: Buckets<C>, beam: Pick<FrameBeam, "levelId" | "leftMm" | "rightMm" | "depthMm">, at: Vec2, z: number, face = false): C | null {
  let best: C | null = null;
  let bestD = Infinity;
  const half = face ? Math.max(beam.leftMm, beam.rightMm) : 0;
  const bottom = z - (beam.depthMm ?? 0);
  for (const c of columns.near(at)) {
    const reach = c.radiusMm + Math.min(half, c.radiusMm) + BEARING_SLACK_MM;
    const reaches = face
      ? bottom < c.topZMm && z > c.baseZMm
      : c.topLevelId === beam.levelId || Math.abs(c.topZMm - z) <= BEARING_HEIGHT_MM || (c.baseZMm < z - 100 && z <= c.topZMm + BEARING_HEIGHT_MM);
    const d = dist(c.position, at);
    if (reaches && d <= reach && d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

export type Bearing = { readonly kind: "footing" | "column"; readonly id: string } | null;

const supportBucketCache = new WeakMap<FrameSupports, Buckets<FrameSupportColumn>>();

/**
 * The column the load path finds a beam end bearing on (its plan point within
 * the column's half-size + 50 mm, at a bearing height), from the columns alone
 * (`frameSupportsOf`). The same test the gravity walk makes, so a check that
 * reports a beam end bearing on nothing never disagrees with the load path.
 * Null for an end no column carries, or an element that is not a placed beam.
 */
export function beamEndColumn(model: Pick<ModelState, "elements">, beamId: string, end: "start" | "end"): FrameSupportColumn | null {
  const el = model.elements[beamId];
  if (el?.kind !== "beam") return null;
  const view = elementPlacementOf(model.elements, el);
  const p = view?.placement;
  const level = p ? model.elements[p.levelId] : undefined;
  if (!view?.levelKnown || p?.kind !== "line" || level?.kind !== "level") return null;
  const supports = frameSupportsOf(model);
  let buckets = supportBucketCache.get(supports);
  if (!buckets) {
    buckets = new Buckets(supports.columns, 2000);
    supportBucketCache.set(supports, buckets);
  }
  const at = end === "start" ? el.start : el.end;
  const z = level.elevationMm + (end === "start" ? p.startOffsetMm : p.endOffsetMm);
  const beam = { levelId: p.levelId, ...beamExtentOf(model.elements, el) };
  return bearingColumn(buckets, beam, at, z) ?? bearingColumn(buckets, beam, at, z, true);
}

const columnBucketCache = new WeakMap<Frame, Buckets<FrameColumn>>();
const bearingCache = new WeakMap<object, ReadonlyMap<string, Bearing>>();

function columnBucketsOf(frame: Frame): Buckets<FrameColumn> {
  let b = columnBucketCache.get(frame);
  if (!b) {
    b = new Buckets(frame.columns, 2000);
    columnBucketCache.set(frame, b);
  }
  return b;
}

/**
 * What each column bears on: a footing under its base (in plan, top of
 * footing within a bearing height of the column's base), else a column whose
 * top meets its base, else a column under it that stops below the level it
 * stands on by no more than a girder seat (`SEAT_GAP_MM`: the girder seated
 * on that column's top carries this one), else nothing. Once per frame read.
 */
export function columnBearings(frame: Frame): ReadonlyMap<string, Bearing> {
  const hit = bearingCache.get(frame);
  if (hit) return hit;
  const out = bearingsOf(frame.columns, columnBucketsOf(frame), frame.footings);
  bearingCache.set(frame, out);
  return out;
}

/** `columnBearings` from the columns and footings alone (`frameSupportsOf`), once per supports read. */
export function supportBearings(supports: FrameSupports): ReadonlyMap<string, Bearing> {
  const hit = bearingCache.get(supports);
  if (hit) return hit;
  const out = bearingsOf(supports.columns, new Buckets(supports.columns, 2000), supports.footings);
  bearingCache.set(supports, out);
  return out;
}

function bearingsOf<C extends FrameSupportColumn>(list: readonly C[], columns: Buckets<C>, footingList: readonly FrameFooting[]): Map<string, Bearing> {
  const footings = new Buckets(footingList, 4000);
  const out = new Map<string, Bearing>();
  for (const c of list) {
    const footing = footings.near(c.position).find((f) => onFooting(f, c.position) && Math.abs(f.topZMm - c.baseZMm) <= BEARING_HEIGHT_MM);
    const below = footing ? null : columnBelow(c, columns.near(c.position));
    out.set(c.id, footing ? { kind: "footing", id: footing.id } : below ? { kind: "column", id: below.id } : null);
  }
  return out;
}

/** The column `c` stands on: one whose top meets its base, else one seated under the level it stands on; the closest top when two do. */
function columnBelow<C extends FrameSupportColumn>(c: C, near: readonly C[]): C | null {
  let best: C | null = null;
  let bestGap = Infinity;
  for (const o of near) {
    if (o === c || dist(o.position, c.position) > o.radiusMm + BEARING_SLACK_MM) continue;
    const gap = c.baseZMm - o.topZMm;
    const meets = Math.abs(gap) <= BEARING_HEIGHT_MM;
    const seated = o.topLevelId !== null && o.topLevelId === c.levelId && gap > 0 && gap <= SEAT_GAP_MM;
    if ((meets || seated) && Math.abs(gap) < bestGap) {
      best = o;
      bestGap = Math.abs(gap);
    }
  }
  return best;
}

function vectorOf(c: LoadCase, newtons: number): Vector {
  return { ...ZERO, [c]: newtons };
}

const sumOf = (v: Vector) => v.dead + v.live + v.equipment;

/** A point load on a beam by case: equipment standing on it, or a beam bearing on it. */
interface PointWork {
  readonly from: string;
  readonly load: Vector;
  readonly atM: number;
}

interface BeamWork {
  readonly beam: FrameBeam;
  readonly lengthM: number;
  deadNPerM: number;
  liveNPerM: number;
  liveIncomplete: boolean;
  /** Its own point loads (equipment); the reactions of beams bearing on it are added as they are solved. */
  readonly points: PointWork[];
}

function readBeams(model: ModelState, frame: Frame, problems: string[], units: UnitSystem): Map<string, BeamWork> {
  const work = new Map<string, BeamWork>();
  for (const beam of frame.beams) {
    const lengthM = dist(beam.start, beam.end) / 1000;
    if (!(lengthM > 0)) {
      problems.push(`${beam.label} has no length, so it carries nothing`);
      continue;
    }
    if (!beam.section) problems.push(`${beam.label}'s section "${beam.sectionName}" isn't in the catalogue, so its own weight isn't counted`);
    work.set(beam.id, { beam, lengthM, deadNPerM: beam.section?.weight ?? 0, liveNPerM: 0, liveIncomplete: false, points: [] });
  }

  const tributaryOn = derivedZoneRule(TRIBUTARY_RULE_ID) !== null;
  if (!tributaryOn && frame.decks.length > 0) problems.push("Tributary areas aren't computed for this model (the Structural pack isn't in its pack set), so no live or superimposed dead load reaches the beams");
  const decks = new Map<string, FrameDeck>(frame.decks.map((d) => [d.id, d]));
  for (const deck of frame.decks) {
    if (!deck.useId) problems.push(`${deck.label} has no use, so it carries no live load`);
    else if (!liveLoadRate(deck.useId)) problems.push(`${deck.label}'s use "${deck.useId}" has no live load in the Structural pack, so it carries none`);
  }
  /** Beams that carry a drawn deck: a double tee among them leaves its own deck loads to the deck. */
  const carriesDrawnDeck = new Set<string>();
  if (tributaryOn) {
    for (const w of work.values()) {
      const el = model.elements[w.beam.id];
      if (!el) continue;
      for (const region of derivedZonesOfHost(model, el, TRIBUTARY_RULE_ID)) {
        carriesDrawnDeck.add(w.beam.id);
        const deck = decks.get(region.clearanceId);
        const [o0, o1, o2] = region.outline;
        if (!o0 || !o1 || !o2) continue;
        // The strip is width (across the beam) by length (along it); spread over the span.
        const perM = (dist(o0, o1) / 1000) * (dist(o1, o2) / 1000) / w.lengthM;
        if (deck?.superimposedDead) w.deadNPerM += deck.superimposedDead * perM;
        const rate = deck?.useId ? liveLoadRate(deck.useId) : null;
        if (!rate) {
          w.liveIncomplete = true;
          continue;
        }
        w.liveNPerM += rate.value * perM;
      }
    }
  } else if (frame.decks.length > 0) {
    for (const w of work.values()) {
      const levelDecks = frame.decksByLevel.get(w.beam.levelId) ?? [];
      if (levelDecks.some((d) => carriesDeck(d, w.beam))) {
        w.liveIncomplete = true;
        carriesDrawnDeck.add(w.beam.id);
      }
    }
  }

  // A double tee is its own deck: its use and superimposed dead load over its flange width.
  for (const w of work.values()) {
    const own = w.beam.ownDeck;
    if (!own || (!own.useId && !own.superimposedDead)) continue;
    if (carriesDrawnDeck.has(w.beam.id)) {
      problems.push(`${w.beam.label} carries a deck drawn over it, so its own use and superimposed dead load aren't added`);
      continue;
    }
    const widthM = own.widthMm / 1000;
    if (own.superimposedDead) w.deadNPerM += own.superimposedDead * widthM;
    if (!own.useId) continue;
    const rate = liveLoadRate(own.useId);
    if (rate) w.liveNPerM += rate.value * widthM;
    else {
      problems.push(`${w.beam.label}'s use "${own.useId}" has no live load in the Structural pack, so it carries none`);
      w.liveIncomplete = true;
    }
  }

  const decksById = new Map<string, FrameDeck>(frame.decks.map((d) => [d.id, d]));
  for (const eq of frame.equipment) {
    const host = eq.host;
    if (host?.kind === "line") {
      const w = work.get(host.elementId);
      if (!w) {
        problems.push(`${eq.label} stands on ${host.elementId}, which isn't a beam the Structural pack reads, so its weight isn't in the load path`);
        continue;
      }
      const lengthMm = w.lengthM * 1000;
      if (host.stationMm > lengthMm + 1) problems.push(`${eq.label} stands ${lengthText(host.stationMm, units)} along ${w.beam.label}, past its end; it is taken at the end`);
      w.points.push({ from: eq.label, load: vectorOf("equipment", eq.weight), atM: Math.min(host.stationMm, lengthMm) / 1000 });
      continue;
    }
    const deck = host?.kind === "slab" ? decksById.get(host.elementId) : undefined;
    if (!deck) {
      problems.push(`${eq.label} stands on no beam or deck the Structural pack reads, so its weight isn't in the load path`);
      continue;
    }
    const { shares, cantilever } = deckPointShares(deck, frame.beamsByLevel.get(deck.levelId) ?? [], eq.position);
    if (shares.length === 0) problems.push(`${eq.label} stands on ${deck.label}, which no beam carries, so its weight isn't in the load path`);
    if (cantilever) problems.push(`${eq.label} stands on ${deck.label} past its last beam; that beam takes all of its weight`);
    for (const sh of shares) {
      const w = work.get(sh.supportId);
      if (!w) continue;
      const o = onBeam(w.beam, eq.position);
      w.points.push({ from: eq.label, load: vectorOf("equipment", eq.weight * sh.fraction), atM: Math.min(Math.max(o.station, 0), o.length) / 1000 });
    }
  }
  return work;
}

/** Plan buckets of beams by the cells their footprint covers, so an end's search reads the few beams near it. */
class BeamBuckets {
  private readonly cells = new Map<string, FrameBeam[]>();
  constructor(
    beams: Iterable<FrameBeam>,
    private readonly cellMm: number,
  ) {
    for (const b of beams) {
      const reach = Math.max(b.leftMm, b.rightMm) + BEARING_SLACK_MM;
      const x0 = Math.floor((Math.min(b.start.x, b.end.x) - reach) / cellMm);
      const x1 = Math.floor((Math.max(b.start.x, b.end.x) + reach) / cellMm);
      const y0 = Math.floor((Math.min(b.start.y, b.end.y) - reach) / cellMm);
      const y1 = Math.floor((Math.max(b.start.y, b.end.y) + reach) / cellMm);
      // A long diagonal beam's box covers cells it doesn't cross; they only cost a test.
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const k = `${x},${y}`;
          const list = this.cells.get(k);
          if (list) list.push(b);
          else this.cells.set(k, [b]);
        }
      }
    }
  }
  at(p: Vec2): readonly FrameBeam[] {
    return this.cells.get(`${Math.floor(p.x / this.cellMm)},${Math.floor(p.y / this.cellMm)}`) ?? [];
  }
}

/** Where a beam end bears on another beam: the carrier and the station along it, m. */
interface BeamSeat {
  readonly carrierId: string;
  readonly atM: number;
}

/**
 * The beam a beam end bears on when no column does: a double tee on a
 * girder's ledge, a filler beam framed into a girder's side. Its plan point
 * lies within the carrier's section across its line (an L-beam's ledge on its
 * left) and along its length (+ 50 mm), the two meet at 20° or more (not one
 * beam continuing another's line), and their depths overlap (the end's top no
 * higher than the carrier's top + 50 mm, its bottom no lower than the
 * carrier's bottom). The nearest carrier's line wins.
 */
function bearingBeam(buckets: BeamBuckets, beam: FrameBeam, end: "start" | "end"): BeamSeat | null {
  const at = end === "start" ? beam.start : beam.end;
  const z = end === "start" ? beam.startZMm : beam.endZMm;
  const d = sub(beam.end, beam.start);
  const len = Math.hypot(d.x, d.y);
  let best: BeamSeat | null = null;
  let bestOff = Infinity;
  for (const c of buckets.at(at)) {
    if (c.id === beam.id) continue;
    const cd = sub(c.end, c.start);
    const cl = Math.hypot(cd.x, cd.y);
    if (!(cl > 0) || !(len > 0)) continue;
    if (Math.abs(d.x * cd.y - d.y * cd.x) < MIN_BEARING_SIN * len * cl) continue;
    const q = sub(at, c.start);
    const station = (q.x * cd.x + q.y * cd.y) / cl;
    if (station < -BEARING_SLACK_MM || station > cl + BEARING_SLACK_MM) continue;
    // Positive to the carrier's left, looking from its start to its end.
    const left = (cd.x * q.y - cd.y * q.x) / cl;
    if (left > c.leftMm + BEARING_SLACK_MM || -left > c.rightMm + BEARING_SLACK_MM) continue;
    const t = Math.min(Math.max(station / cl, 0), 1);
    const top = c.startZMm + (c.endZMm - c.startZMm) * t;
    if (z > top + BEARING_SLACK_MM) {
      // Sitting on the carrier's top: its bottom on it.
      if (beam.depthMm === null || z - beam.depthMm > top + BEARING_SLACK_MM) continue;
    } else if (z < top - (c.depthMm ?? BEARING_HEIGHT_MM)) continue;
    if (Math.abs(left) < bestOff) {
      best = { carrierId: c.id, atM: Math.min(Math.max(station, 0), cl) / 1000 };
      bestOff = Math.abs(left);
    }
  }
  return best;
}

/** The load path of a model: every footing's, column's and beam's loads by case. */
interface BeamShare {
  /** What each end bears on: a column or a beam; null for neither. */
  readonly startParentId: string | null;
  readonly endParentId: string | null;
  /** Its full end reactions, the loads of beams bearing on it included. */
  readonly start: Vector;
  readonly end: Vector;
}

interface Built {
  readonly beams: readonly BeamLoadResult[];
  readonly network: NetworkAdapter<string, NetworkQuantities>;
  readonly bearsOn: ReadonlyMap<string, Bearing>;
  readonly unsupportedEnds: readonly { readonly beamId: string; readonly end: "start" | "end"; readonly load: Vector }[];
  readonly problems: readonly string[];
  /** The units the problems print lengths in. */
  readonly units: UnitSystem;
}

const toQuantities = (v: Vector): NetworkQuantities => ({ [LOAD_KEYS.dead]: v.dead, [LOAD_KEYS.live]: v.live, [LOAD_KEYS.equipment]: v.equipment });
const CASE_OF_KEY: ReadonlyMap<string, LoadCase> = new Map([
  [LOAD_KEYS.dead, "dead"],
  [LOAD_KEYS.live, "live"],
  [LOAD_KEYS.equipment, "equipment"],
]);
const fromQuantities = (q: NetworkQuantities | undefined): Vector => ({ dead: q?.[LOAD_KEYS.dead] ?? 0, live: q?.[LOAD_KEYS.live] ?? 0, equipment: q?.[LOAD_KEYS.equipment] ?? 0 });

interface EndSupports {
  readonly start: { readonly column: FrameColumn | null; readonly seat: BeamSeat | null };
  readonly end: { readonly column: FrameColumn | null; readonly seat: BeamSeat | null };
}

/**
 * Carried beams before their carriers (Kahn's order over beam → carrier
 * edges). A beam in a loop of beams bearing on each other has its seats on
 * the loop dropped, in words, and is solved as if those ends bore on nothing.
 */
function solveOrder(work: ReadonlyMap<string, BeamWork>, ends: Map<string, EndSupports>, problems: string[]): string[] {
  const waiting = new Map<string, number>();
  const carried = new Map<string, string[]>();
  for (const id of work.keys()) waiting.set(id, 0);
  for (const [id, e] of ends) {
    for (const seat of [e.start.seat, e.end.seat]) {
      if (!seat) continue;
      waiting.set(seat.carrierId, (waiting.get(seat.carrierId) ?? 0) + 1);
      const list = carried.get(id);
      if (list) list.push(seat.carrierId);
      else carried.set(id, [seat.carrierId]);
    }
  }
  const order = [...work.keys()].filter((id) => waiting.get(id) === 0);
  for (let i = 0; i < order.length; i++) {
    for (const c of carried.get(order[i] as string) ?? []) {
      const n = (waiting.get(c) ?? 0) - 1;
      waiting.set(c, n);
      if (n === 0) order.push(c);
    }
  }
  if (order.length < work.size) {
    const done = new Set(order);
    const loop = [...work.keys()].filter((id) => !done.has(id));
    for (const id of loop) {
      const e = ends.get(id);
      if (!e) continue;
      const drop = (s: BeamSeat | null) => (s && !done.has(s.carrierId) ? null : s);
      ends.set(id, { start: { ...e.start, seat: drop(e.start.seat) }, end: { ...e.end, seat: drop(e.end.seat) } });
    }
    problems.push(`${loop.map((id) => work.get(id)?.beam.label ?? id).join(", ")} bear on each other in a loop, so where they meet the load path leaves their ends unsupported`);
    return solveOrder(work, ends, problems);
  }
  return order;
}

/**
 * The load path's network, every node an element: footings are roots,
 * columns their children (and a column on a column the lower one's child),
 * each beam a child of the column or beam under each of its ends. A beam's
 * own quantities are its own load by case (self-weight, deck loads,
 * equipment); `across` hands each support that end's share of everything the
 * beam carries, by its full simple-span reactions case by case (a uniform
 * load splits evenly, an off-centre point load such as a tee's reaction
 * doesn't). Built once per frame read and pack set (the live load reads the
 * set).
 */
function build(model: ModelState): Built {
  const frame = frameOf(model);
  const set = activePackSet();
  let perSet = builtCache.get(frame);
  if (!perSet) {
    perSet = new WeakMap();
    builtCache.set(frame, perSet);
  }
  const units = unitSystemOf(model);
  const hit = perSet.get(set);
  if (hit && hit.units === units) return hit;
  const problems: string[] = [];
  for (const id of frame.unplaced) problems.push(`${id} has no placement with a level, so the Structural pack can't place it in the load path`);
  const work = readBeams(model, frame, problems, units);

  const columnBuckets = columnBucketsOf(frame);
  const beamBuckets = new BeamBuckets([...work.values()].map((w) => w.beam), 4000);
  const ends = new Map<string, EndSupports>();
  for (const w of work.values()) {
    // A column under the end, else a beam's ledge or side, else a column's face beside it.
    const support = (end: "start" | "end") => {
      const at = end === "start" ? w.beam.start : w.beam.end;
      const z = end === "start" ? w.beam.startZMm : w.beam.endZMm;
      const column = bearingColumn(columnBuckets, w.beam, at, z);
      if (column) return { column, seat: null };
      const s = bearingBeam(beamBuckets, w.beam, end);
      if (s && work.has(s.carrierId)) return { column: null, seat: s };
      return { column: bearingColumn(columnBuckets, w.beam, at, z, true), seat: null };
    };
    ends.set(w.beam.id, { start: support("start"), end: support("end") });
  }
  const order = solveOrder(work, ends, problems);

  const own = new Map<string, NetworkQuantities>();
  const shares = new Map<string, BeamShare>();
  const children = new Map<string, string[]>();
  const addChild = (parent: string, child: string) => {
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  };
  const roots: string[] = [];
  const results = new Map<string, BeamLoadResult>();
  const unsupportedEnds: { beamId: string; end: "start" | "end"; load: Vector }[] = [];
  /** Point loads from carried beams, delivered to each carrier as its carried beams are solved. */
  const delivered = new Map<string, PointWork[]>();

  for (const id of order) {
    const w = work.get(id);
    const supports = ends.get(id);
    if (!w || !supports) continue;
    const ownPoints = w.points;
    const points = [...ownPoints, ...(delivered.get(id) ?? [])];
    const span = fromCanonical("length", w.lengthM);
    const point = (c: LoadCase): PointLoad[] => points.filter((p) => p.load[c] !== 0).map((p) => ({ load: fromCanonical("force", p.load[c]), at: fromCanonical("length", p.atM), label: p.from }));
    const uniform = (c: LoadCase) => fromCanonical("line_load", c === "dead" ? w.deadNPerM : c === "live" ? w.liveNPerM : 0);
    let start = ZERO;
    let end = ZERO;
    let live: ReturnType<typeof simpleBeam> | undefined;
    let all: ReturnType<typeof simpleBeam>;
    try {
      let stiffness: { readonly elasticModulus: Quantity<"stress">; readonly momentOfInertia: Quantity<"second_moment_of_area"> } | undefined;
      if (w.beam.elasticModulus !== null && w.beam.section !== null) {
        const E = w.beam.elasticModulus;
        const I = w.beam.section.ix;
        if (!(Number.isFinite(E) && E > 0)) {
          const message = "The modulus of elasticity (E) must be a finite number greater than zero";
          console.error("[struct.load_path] deflection omitted", { beamId: w.beam.id, message });
          problems.push(`${w.beam.label}: deflection omitted: ${message}`);
        } else if (!(Number.isFinite(E * I) && E * I > 0)) {
          const message = "The flexural rigidity (E·I) must be finite and greater than zero";
          console.error("[struct.load_path] deflection omitted", { beamId: w.beam.id, message });
          problems.push(`${w.beam.label}: deflection omitted: ${message}`);
        } else {
          stiffness = { elasticModulus: E, momentOfInertia: I };
        }
      }
      for (const c of LOAD_CASES) {
        let r: ReturnType<typeof simpleBeam>;
        const base = { span, uniform: uniform(c), pointLoads: point(c) };
        if (c === "live" && stiffness && !w.liveIncomplete) {
          try {
            r = simpleBeam({ ...base, ...stiffness });
            live = r;
          } catch (err) {
            if (!(err instanceof SimpleBeamInputError)) throw err;
            r = simpleBeam(base);
            live = r;
            console.error("[struct.load_path] live deflection omitted", { beamId: w.beam.id, message: err.message });
            problems.push(`${w.beam.label}: live-load deflection omitted: ${err.message}`);
          }
        } else {
          r = simpleBeam(base);
          if (c === "live") live = r;
        }
        start = addVectors(start, vectorOf(c, r.startReaction));
        end = addVectors(end, vectorOf(c, r.endReaction));
      }
      const totalPoints = points.map((p) => ({ load: fromCanonical("force", sumOf(p.load)), at: fromCanonical("length", p.atM), label: p.from }));
      const totalInput = { span, uniform: fromCanonical("line_load", w.deadNPerM + w.liveNPerM), pointLoads: totalPoints };
      if (stiffness) {
        try {
          all = simpleBeam({ ...totalInput, ...stiffness });
        } catch (err) {
          if (!(err instanceof SimpleBeamInputError)) throw err;
          all = simpleBeam(totalInput);
          console.error("[struct.load_path] total deflection omitted", { beamId: w.beam.id, message: err.message });
          problems.push(`${w.beam.label}: total-load deflection omitted: ${err.message}`);
        }
      } else {
        all = simpleBeam(totalInput);
      }
    } catch (err) {
      if (!(err instanceof SimpleBeamInputError)) throw err;
      console.error("[struct.load_path] beam skipped", { beamId: w.beam.id, message: err.message });
      problems.push(`${w.beam.label}: ${err.message}`);
      continue;
    }
    // Its own load: what isn't delivered by beams bearing on it (those come through the network as children).
    let selfLoad: Vector = { dead: w.deadNPerM * w.lengthM, live: w.liveNPerM * w.lengthM, equipment: 0 };
    for (const p of ownPoints) selfLoad = addVectors(selfLoad, p.load);
    own.set(w.beam.id, toQuantities(selfLoad));

    const startParent = supports.start.column?.id ?? supports.start.seat?.carrierId ?? null;
    const endParent = supports.end.column?.id ?? supports.end.seat?.carrierId ?? null;
    shares.set(w.beam.id, { startParentId: startParent, endParentId: endParent, start, end });
    for (const [seat, reaction] of [[supports.start.seat, start], [supports.end.seat, end]] as const) {
      if (!seat) continue;
      const list = delivered.get(seat.carrierId);
      const p: PointWork = { from: w.beam.label, load: reaction, atM: seat.atM };
      if (list) list.push(p);
      else delivered.set(seat.carrierId, [p]);
    }
    if (startParent) addChild(startParent, w.beam.id);
    else unsupportedEnds.push({ beamId: w.beam.id, end: "start", load: start });
    if (endParent && endParent !== startParent) addChild(endParent, w.beam.id);
    else if (!endParent) unsupportedEnds.push({ beamId: w.beam.id, end: "end", load: end });
    if (!startParent && !endParent) roots.push(w.beam.id);
    results.set(w.beam.id, {
      id: w.beam.id,
      label: w.beam.label,
      span,
      uniformDead: fromCanonical("line_load", w.deadNPerM),
      uniformLive: fromCanonical("line_load", w.liveNPerM),
      pointLoads: points.map((p) => ({ from: p.from, load: fromCanonical("force", sumOf(p.load)), at: fromCanonical("length", p.atM), cases: loads(p.load) })),
      startColumnId: supports.start.column?.id ?? null,
      endColumnId: supports.end.column?.id ?? null,
      startBeamId: supports.start.seat?.carrierId ?? null,
      endBeamId: supports.end.seat?.carrierId ?? null,
      startReaction: loads(start),
      endReaction: loads(end),
      maxMoment: all.maxMoment,
      maxMomentAt: all.maxMomentAt,
      ...(all.maxDeflection !== undefined && all.maxDeflectionAt !== undefined
        ? { maxDeflection: all.maxDeflection, maxDeflectionAt: all.maxDeflectionAt }
        : {}),
      ...(live?.maxDeflection !== undefined && live.maxDeflectionAt !== undefined
        ? { maxLiveDeflection: live.maxDeflection, maxLiveDeflectionAt: live.maxDeflectionAt }
        : {}),
    });
  }
  // In the frame's order, as before carried beams were solved first.
  const beams = frame.beams.map((b) => results.get(b.id)).filter((b): b is BeamLoadResult => b !== undefined);

  const bearsOn = columnBearings(frame);
  for (const c of frame.columns) {
    const heightM = Math.max(0, c.topZMm - c.baseZMm) / 1000;
    if (!c.section) problems.push(`${c.label}'s section "${c.sectionName}" isn't in the catalogue, so its own weight isn't counted`);
    own.set(c.id, toQuantities({ ...ZERO, dead: (c.section?.weight ?? 0) * heightM }));
    const on = bearsOn.get(c.id) ?? null;
    if (on) addChild(on.id, c.id);
    else roots.push(c.id);
  }
  roots.unshift(...frame.footings.filter((f) => children.has(f.id)).map((f) => f.id));

  const network: NetworkAdapter<string, NetworkQuantities> = {
    roots: () => roots,
    children: (n) => children.get(n) ?? [],
    ownQuantities: (n) => own.get(n),
    across: (child, parent, total) => {
      const sh = shares.get(child);
      if (!sh || sh.startParentId === sh.endParentId) return total;
      const part = parent === sh.startParentId ? sh.start : parent === sh.endParentId ? sh.end : null;
      if (!part) return total;
      const whole = addVectors(sh.start, sh.end);
      const out: Record<string, number> = {};
      for (const [key, v] of Object.entries(total)) {
        const c = CASE_OF_KEY.get(key);
        out[key] = c === undefined ? v : whole[c] === 0 ? 0 : (v * part[c]) / whole[c];
      }
      return out;
    },
  };
  const built: Built = { beams, network, bearsOn, unsupportedEnds, problems, units };
  perSet.set(set, built);
  return built;
}

const builtCache = new WeakMap<Frame, WeakMap<object, Built>>();

/** The network-to-total the pack contributes for `struct.gravity_load`: the kernel walks and totals it (`serviceNetworkTotals`). */
export const LOAD_PATH_AGGREGATION: NetworkAggregation = {
  quantities: [LOAD_KEYS.dead, LOAD_KEYS.live, LOAD_KEYS.equipment],
  direction: "downward",
  over: ["physical"],
  network: (model) => {
    const frame = frameOf(model);
    return frame.columns.length === 0 && frame.beams.length === 0 ? null : build(model).network;
  },
};

export const LOAD_PATH_ADAPTER: NetworkAdapterItem = { id: LOAD_PATH_ADAPTER_ID, aggregation: LOAD_PATH_AGGREGATION };

/**
 * The load path of a model, totalled by the kernel through the service's
 * network (`serviceNetworkTotals`), so it is only computed where the
 * Structural pack is in force: every footing's, column's and beam's loads by
 * case.
 */
export function structuralLoadPath(model: ModelState): LoadPathResult {
  const built = build(model);
  const problems = [...built.problems];
  const walked = serviceNetworkTotals(model, GRAVITY_LOAD_SERVICE_ID);
  if (!walked.ok) problems.push(`The gravity load path wasn't totalled: ${walked.reason}`);
  const total = (n: string) => loads(fromQuantities(walked.ok ? walked.totals.get(n) : undefined));
  const frame = frameOf(model);
  const onFooting = new Map<string, string[]>();
  for (const c of frame.columns) {
    const on = built.bearsOn.get(c.id);
    if (on?.kind === "footing") onFooting.set(on.id, [...(onFooting.get(on.id) ?? []), c.id]);
  }
  return {
    beams: built.beams,
    columns: frame.columns.map((c) => ({ id: c.id, label: c.label, bearsOn: built.bearsOn.get(c.id) ?? null, load: total(c.id) })),
    footings: frame.footings.map((f) => ({ id: f.id, label: f.label, columnIds: onFooting.get(f.id) ?? [], load: total(f.id) })),
    unsupportedBeamEnds: built.unsupportedEnds.map((u) => ({ beamId: u.beamId, end: u.end, load: loads(walked.ok ? u.load : ZERO) })),
    problems,
    basis: LOAD_PATH_BASIS,
  };
}
