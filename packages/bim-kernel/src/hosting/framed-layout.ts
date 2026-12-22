import { lineJoinsOf } from "../joins/solve";
import type { PhaseStanding } from "../organization/standing";
import { wallBaseAtMm } from "../placement/wall-span";
import type { BimElement } from "../types";
import { hostVoidsOf } from "./voids";

/**
 * Where the bars and glass of a framed host (a storefront) go: uprights at both ends, both jambs of every hosted
 * opening and evenly between, a track along the bottom and top, a rail above the doors, and a bar at each opening's
 * head and raised sill. Nothing crosses an opening. The plan and the 3D view both draw this layout, so they agree.
 */

/** An upright's face width, mm. */
const FRAMED_UPRIGHT_MM = 55;
/** The bays' target width, mm. */
const FRAMED_BAY_MM = 1200;
const TRACK_MM = 70;
const RAIL_AT_MM = 2400;
const RAIL_MM = 60;
/** A host taller than this has the rail. */
const RAIL_HOST_MM = 2700;
/** Over an opening, a rail this close to the bar at its head is left out: the bar replaces it. */
const MIN_LITE_MM = 300;
/** Glass thinner than this is framed over, mm. */
const MIN_GLASS_MM = 20;

type Elements = Readonly<Record<string, BimElement>>;
type Range = readonly [number, number];

/** A stretch along the host from its start, mm. */
export interface FramedSpan {
  readonly a: number;
  readonly b: number;
}

/** A rectangle in the host's face: `a..b` along it, `lo..hi` up from its base at mid-length, mm. */
export interface FramedPiece extends FramedSpan {
  readonly lo: number;
  readonly hi: number;
}

export interface FramedLayout {
  /** The framed stretch, between the faces it joins. */
  readonly start: number;
  readonly end: number;
  /** Every upright, in order. */
  readonly uprights: readonly FramedSpan[];
  readonly frame: readonly FramedPiece[];
  readonly glass: readonly FramedPiece[];
}

function merged(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const [lo, hi] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1e-6) out[out.length - 1] = [last[0], Math.max(last[1], hi)];
    else out.push([lo, hi]);
  }
  return out;
}

/** What `cuts` (merged) leave of `ranges` (merged). */
function without(ranges: readonly Range[], cuts: readonly Range[]): Range[] {
  let left: Range[] = [...ranges];
  for (const [lo, hi] of cuts) left = left.flatMap(([a, b]): Range[] => (hi <= a || lo >= b ? [[a, b]] : [[a, lo], [hi, b]]));
  return left.filter(([a, b]) => b - a > 1e-6);
}

/** The rectangular openings hosted on it. A round bore (a pipe sleeve) gets no frame of its own. */
function openingsOf(elements: Elements, host: BimElement, length: number, standing: PhaseStanding | null): FramedPiece[] {
  const base = wallBaseAtMm(host, length / 2);
  return hostVoidsOf(elements, host.id, standing).flatMap((v) => {
    if (v.profile.length !== 4) return [];
    const x = v.profile.map((p) => p.x);
    const y = v.profile.map((p) => p.y);
    const a = Math.min(...x);
    const b = Math.max(...x);
    const up = wallBaseAtMm(host, (a + b) / 2) - base;
    return [{ a, b, lo: Math.min(...y) + up, hi: Math.max(...y) + up }];
  });
}

function uprightsOf(start: number, end: number, openings: readonly FramedPiece[]): FramedSpan[] {
  const w = FRAMED_UPRIGHT_MM;
  const taken = merged(openings.map((o): Range => [o.a, o.b]));
  const spans: Range[] = openings.flatMap((o): Range[] => [[o.a - w, o.a], [o.b, o.b + w]]);
  for (const [p, q] of without([[start, end]], taken)) {
    // From centre to centre of the uprights at its two ends: a wall end's is centred on the end, a jamb's stands beside it.
    const from = p > start ? p + w / 2 : p;
    const to = q < end ? q - w / 2 : q;
    const bays = (to - from) / FRAMED_BAY_MM;
    // A host with no opening keeps the nearest whole number of bays; beside an opening no bay is over the target.
    const count = Math.max(1, openings.length === 0 ? Math.round(bays) : Math.ceil(bays - 1e-6));
    for (let k = 0; k <= count; k++) {
      const at = from + ((to - from) * k) / count;
      spans.push([at - w / 2, at + w / 2]);
    }
  }
  const inside = spans.map(([a, b]): Range => [Math.max(start, a), Math.min(end, b)]).filter(([a, b]) => b - a > 1e-6);
  return merged(inside).map(([a, b]) => ({ a, b }));
}

/**
 * The layout of one line-placed host of this height, or null when it has no length to frame. With `standing`, framed
 * round only the openings cut in that view's phase.
 */
export function framedLayoutOf(elements: Elements, host: BimElement, heightMm: number, standing: PhaseStanding | null = null): FramedLayout | null {
  const joins = lineJoinsOf(elements, host.id, undefined, standing);
  if (!joins) return null;
  const start = Math.max(joins.faces.startLeft, joins.faces.startRight);
  const end = Math.min(joins.faces.endLeft, joins.faces.endRight);
  if (end <= start + 10) return null;
  const openings = openingsOf(elements, host, joins.length, standing).filter((o) => o.b > start && o.a < end);
  const uprights = uprightsOf(start, end, openings);
  const cuts = [...new Set([start, end, ...uprights.flatMap((u) => [u.a, u.b]), ...openings.flatMap((o) => [o.a, o.b])])]
    .filter((s) => s >= start && s <= end)
    .sort((x, y) => x - y);
  const frame: FramedPiece[] = [];
  const glass: FramedPiece[] = [];
  const clamp = (v: number) => Math.min(heightMm, Math.max(0, v));
  let a = start;
  for (const b of cuts) {
    if (b - a < 1e-6) continue;
    const mid = (a + b) / 2;
    const over = openings.filter((o) => o.a < mid && o.b > mid);
    const open = merged(over.map((o): Range => [clamp(o.lo), clamp(o.hi)]));
    const upright = uprights.some((u) => u.a < mid && u.b > mid);
    const heads = over.map((o): Range => [o.hi, o.hi + FRAMED_UPRIGHT_MM]);
    const sills = over.filter((o) => o.lo > TRACK_MM).map((o): Range => [o.lo - FRAMED_UPRIGHT_MM, o.lo]);
    const bars: Range[] = upright ? [[0, heightMm]] : [[0, TRACK_MM], [heightMm - TRACK_MM, heightMm], ...heads, ...sills];
    const railNear = [...heads, ...sills].some(([lo, hi]) => Math.abs((lo + hi) / 2 - RAIL_AT_MM) < MIN_LITE_MM);
    if (!upright && heightMm > RAIL_HOST_MM && !railNear) bars.push([RAIL_AT_MM - RAIL_MM / 2, RAIL_AT_MM + RAIL_MM / 2]);
    let solid = merged(bars.map(([lo, hi]): Range => [clamp(lo), clamp(hi)]));
    const panes = without(without([[0, heightMm]], open), solid);
    solid = merged([...solid, ...panes.filter(([lo, hi]) => hi - lo < MIN_GLASS_MM)]);
    for (const [lo, hi] of without(solid, open)) frame.push({ a, b, lo, hi });
    for (const [lo, hi] of panes) if (hi - lo >= MIN_GLASS_MM) glass.push({ a, b, lo, hi });
    a = b;
  }
  return { start, end, uprights, frame, glass };
}
