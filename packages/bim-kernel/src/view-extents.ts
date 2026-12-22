import { roundVec } from "./geometry";
import { viewLevelNames } from "./levels";
import { elementValues } from "./store";
import { DEFAULT_PARTITION, type BimElement, type ModelState, type Vec2 } from "./types";

/**
 * View extents: the rectangle type and a level's content extent, which both
 * the crop boxes (`crop.ts`) and the 3D views (`view3d.ts`) read. A leaf of
 * both, so neither imports the other for it.
 */

export interface Rect {
  readonly min: Vec2;
  readonly max: Vec2;
}

const FT = 304.8;

/** Grows a rectangle point by point. */
function bounds(): { take(points: readonly Vec2[]): void; rect(marginMm?: number): Rect | null } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  return {
    take(points) {
      for (const p of points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    },
    rect: (marginMm = 0) =>
      Number.isFinite(minX) ? { min: roundVec({ x: minX - marginMm, y: minY - marginMm }), max: roundVec({ x: maxX + marginMm, y: maxY + marginMm }) } : null,
  };
}

/** The rectangle around some points; null when there are none. */
export function rectOf(points: readonly Vec2[]): Rect | null {
  const b = bounds();
  b.take(points);
  return b.rect();
}

const NO_POINTS: readonly Vec2[] = [];

/** The points that say how far an element reaches in plan: its ends, its position or its outline. A tag follows what it marks, so it has none. */
export function elementPlanPoints(el: BimElement): readonly Vec2[] {
  if ("start" in el && "end" in el) return [el.start, el.end];
  if ("position" in el) return el.kind === "tag" ? NO_POINTS : [el.position];
  return "outline" in el ? el.outline : NO_POINTS;
}

const NOT_CONTENT: ReadonlySet<BimElement["kind"]> = new Set<BimElement["kind"]>(["view", "view_template", "sheet", "viewport", "drawing_item", "level"]);

/** Plan extent of everything on a level (all levels when none; same-floor model levels count), with a margin; null when there is nothing. */
export function levelContentExtent(model: Pick<ModelState, "elements"> & Partial<Pick<ModelState, "connections">>, level: string | undefined, marginMm = 10 * FT, levelElevationMm?: number): Rect | null {
  const names = viewLevelNames(model, level, levelElevationMm);
  const found = bounds();
  for (const el of elementValues(model.elements)) {
    if (NOT_CONTENT.has(el.kind)) continue;
    if (names && !names.has(el.partition?.level ?? DEFAULT_PARTITION.level)) continue;
    found.take(elementPlanPoints(el));
  }
  return found.rect(marginMm);
}
