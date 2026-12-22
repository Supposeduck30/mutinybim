import { elementLook } from "../categories/element";
import { resolveViewProps, type ViewProps } from "../documents";
import { add, distance, perp, scale, segmentSpansInOutline, sub, tiltedZ, unit } from "../geometry";
import { modelLevels, viewFloorMm, viewLevelNames } from "../levels";
import { displayContextOf, displayResolver } from "../organization/model";
import { readSlabEdgeThickenings } from "../placement/slab-edge-thickening";
import { slabTop } from "../placement/slab-top";
import type { BimElement, ModelState, Slab, Vec2, ViewElement } from "../types";
import { elementPlanPoints, levelContentExtent, rectOf, type Rect } from "../view-extents";
import { clipEdge, projectSolid, sectionProjector, type ProjPoint, type Projector } from "./projection";
import { elementSolid, planPointsOf, type ElementSolid } from "./solids";
import { cachedHeightRange, cachedMemberHeightRange, elementsPassingThrough, leftOutOfDisciplineView, otherLevelElementsInRange, ownFloor, solidHeightRange, viewLevelElements } from "./view-elements";

/**
 * How far what a plan or section draws reaches: the measure behind a new
 * view's crop, "Fit crop to content" and a view with its crop off (`crop.ts`).
 * It reads the lists the drawing engine draws from (`view-elements.ts`), so
 * the frame and the drawing can't disagree about what is in the view.
 */

const FT = 304.8;
/** Clear space around measured content. */
const CONTENT_MARGIN_MM = 10 * FT;
/** Work from other levels this close to a level's own work belongs to the same building: over the longest usual bay (60 ft precast). */
const SAME_BUILDING_MM = 75 * FT;

type AnyView = Pick<ViewElement, "viewType" | "props">;
export type SectionCut = NonNullable<ViewProps["section"]>;

/** Whether the view's categories, hidden elements, groups and phases show an element, with its template applied. */
function shownIn(model: ModelState, view: AnyView): (el: BimElement) => boolean {
  const shownAs = displayResolver(model, displayContextOf(view));
  return (el) => elementLook(model, view, el).visible && shownAs(el).visible && !leftOutOfDisciplineView(view, el);
}

function resolved(model: ModelState, view: AnyView): AnyView {
  return view.props?.viewTemplateId ? { ...view, props: resolveViewProps(model.elements, view).props } : view;
}

const union = (a: Rect, b: Rect): Rect => ({ min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y) }, max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y) } });
const near = (a: Rect, b: Rect, gapMm: number): boolean => a.min.x - b.max.x <= gapMm && b.min.x - a.max.x <= gapMm && a.min.y - b.max.y <= gapMm && b.min.y - a.max.y <= gapMm;

/** Rectangles joined into the groups that stand within `gapMm` of each other. */
function clusters(rects: readonly Rect[], gapMm: number): Rect[] {
  let groups: Rect[] = [];
  for (const rect of rects) {
    let joined = rect;
    // A group that takes in another may now reach a third.
    for (let before = -1; before !== groups.length; ) {
      before = groups.length;
      groups = groups.filter((g) => {
        if (!near(g, joined, gapMm)) return true;
        joined = union(joined, g);
        return false;
      });
    }
    groups.push(joined);
  }
  return groups;
}

/**
 * Plan extent of what a plan draws, with a margin; null when it draws nothing.
 *
 * The level's own work always counts. Grid lines, columns and stairs passing
 * through from other levels count when they stand no farther than a long bay
 * from it, so the frame takes in the building's whole grid but not the grid of
 * another building across the site. On a level with no work of its own they
 * decide the extent alone, and with none of those either, the work reaching
 * into the plan's height range does (a unit standing on a low roof).
 */
export function planContentExtent(model: ModelState, rawView: AnyView, marginMm = CONTENT_MARGIN_MM): Rect | null {
  const level = rawView.props?.level;
  const elevation = rawView.props?.levelElevationMm;
  const own = levelContentExtent(model, level, 0, elevation);
  const names = viewLevelNames(model, level, elevation);
  let extent = own;
  if (names) {
    const view = resolved(model, rawView);
    const shows = shownIn(model, view);
    const rects = (els: readonly BimElement[]) => els.filter(shows).flatMap((el) => rectOf(elementPlanPoints(el)) ?? []);
    const passing = clusters(rects(elementsPassingThrough(model, view, names)), SAME_BUILDING_MM);
    for (const group of own ? clusters([own, ...passing], SAME_BUILDING_MM).filter((g) => near(g, own, 0)) : passing) extent = extent ? union(extent, group) : group;
    if (!extent) for (const r of rects(otherLevelElementsInRange(model, view))) extent = extent ? union(extent, r) : r;
  }
  if (!extent) return null;
  return rectOf([sub(extent.min, { x: marginMm, y: marginMm }), add(extent.max, { x: marginMm, y: marginMm })]);
}

// ── Sections and elevations ──────────────────────────────────────────────────

/** Unit vectors along a section's cut and the way it looks. */
export function sectionAxes(cut: SectionCut): { readonly axis: Vec2; readonly look: Vec2 } {
  const axis = unit(sub(cut.end, cut.start));
  return { axis, look: scale(perp(axis), cut.direction) };
}

/** Cheap test before building a body: does an element come within `marginMm` of the plan strip a section sees (its cut to its far clip)? */
export function sectionReach(cut: SectionCut, marginMm: number): (el: BimElement) => boolean {
  const far = scale(sectionAxes(cut).look, cut.depthMm);
  const strip = [cut.start, cut.end, add(cut.end, far), add(cut.start, far)];
  const minX = Math.min(...strip.map((q) => q.x)) - marginMm;
  const minY = Math.min(...strip.map((q) => q.y)) - marginMm;
  const maxX = Math.max(...strip.map((q) => q.x)) + marginMm;
  const maxY = Math.max(...strip.map((q) => q.y)) + marginMm;
  return (el) => {
    const pts = planPointsOf(el);
    return pts.length > 0 && !(pts.every((q) => q.x < minX) || pts.every((q) => q.x > maxX) || pts.every((q) => q.y < minY) || pts.every((q) => q.y > maxY));
  };
}

/** A slab where a section cuts it, in the section's frame, standing on `floorMm`: the floor itself, then its turned-down edges. */
export function slabSectionCuts(el: Slab, cut: SectionCut, floorMm: number): Vec2[][] {
  const { axis } = sectionAxes(cut);
  const out: Vec2[][] = [];
  // A sloped floor (a ramp) cuts as a sloped band: its top is read from the one plane at each end of the cut.
  const plane = slabTop(el);
  const topAt = (s: number): number => floorMm + tiltedZ(plane.topMm, plane.tilt, add(cut.start, scale(axis, s)));
  const holes = el.placement?.kind === "area" ? el.placement.holes : undefined;
  for (const [s0, s1] of segmentSpansInOutline(el.outline, cut.start, cut.end, holes)) {
    const t0 = topAt(s0);
    const t1 = topAt(s1);
    out.push([{ x: s0, y: t0 - el.thickness }, { x: s1, y: t1 - el.thickness }, { x: s1, y: t1 }, { x: s0, y: t0 }]);
  }
  // Its turned-down edges cut below its underside: where the line crosses a band, a plumb-deep block (a taper narrows toward its bottom).
  for (const r of readSlabEdgeThickenings(el).resolved) {
    const tops = segmentSpansInOutline(r.topPlan, cut.start, cut.end);
    const bottoms = segmentSpansInOutline(r.bottomPlan, cut.start, cut.end);
    tops.forEach(([s0, s1], k) => {
      const [c0, c1] = (bottoms.length === tops.length ? bottoms[k] : undefined) ?? [s0, s1];
      const under = (s: number) => topAt(s) - el.thickness;
      out.push([{ x: s0, y: under(s0) }, { x: s1, y: under(s1) }, { x: c1, y: under(c1) - r.thickening.depthMm }, { x: c0, y: under(c0) - r.thickening.depthMm }]);
    });
  }
  return out;
}

/** Lowest and highest elevation, mm. */
export interface Heights {
  readonly lowMm: number;
  readonly highMm: number;
}

/** Elevations of a body's linework in a section: between its cut plane and far clip, and along the length of the cut. */
function drawnElevations(solid: ElementSolid, projector: Projector, lengthMm: number): number[] {
  const body = projectSolid(solid, projector);
  const lines: Array<readonly [ProjPoint, ProjPoint]> = [...body.edges, ...body.centerline].map((e) => [e.a, e.b] as const);
  for (const ring of [...body.cuts, ...body.cutOutlines]) {
    ring.forEach((q, i) => {
      const next = ring[(i + 1) % ring.length];
      if (next) lines.push([q, next]);
    });
  }
  // `clipEdge` clips on `near`: read the distance along the cut there.
  const alongCut = (q: ProjPoint): ProjPoint => ({ u: q.u, v: q.v, near: q.u });
  return lines.flatMap(([a, b]) => clipEdge(alongCut(a), alongCut(b), 0, lengthMm)?.map((q) => q.v) ?? []);
}

/**
 * How low and how high what a section or elevation draws reaches: bodies on
 * the view's level (every level when it names none) between its cut plane and
 * far clip, along its cut, as its categories, groups and phases show them.
 * Null when it draws none. Grid and level lines are datums, not content.
 *
 * A body is projected only when it stands past what is measured so far; the
 * rest are ruled out by their heights, read from the drawing's own cache.
 */
export function sectionContentHeights(model: ModelState, rawView: AnyView): Heights | null {
  const cut = rawView.props?.section;
  if (!cut) return null;
  const view = resolved(model, rawView);
  const viewFloor = viewFloorMm(model, view.props?.level, view.props?.levelElevationMm) ?? 0;
  const lengthMm = distance(cut.start, cut.end);
  const projector = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const reaches = sectionReach(cut, 0);
  const shows = shownIn(model, view);
  let low = Infinity;
  let high = -Infinity;
  const take = (z: number) => {
    if (z < low) low = z;
    if (z > high) high = z;
  };
  for (const el of viewLevelElements(model, view)) {
    if (!reaches(el) || !shows(el)) continue;
    const floor = ownFloor(model, el, viewFloor);
    if (el.kind === "slab") {
      for (const poly of slabSectionCuts(el, cut, floor)) for (const q of poly) take(q.y);
      continue;
    }
    const inside = (z: readonly [number, number] | null) => z !== null && z[0] >= low && z[1] <= high;
    if (inside(cachedHeightRange(model, el, floor) ?? cachedMemberHeightRange(model, el))) continue;
    // A wall has no cached heights: its body follows what joins it.
    const solid = elementSolid(model, el, floor);
    if (!solid || inside(solidHeightRange(solid))) continue;
    for (const v of drawnElevations(solid, projector, lengthMm)) take(v);
  }
  return Number.isFinite(low) ? { lowMm: low, highMm: high } : null;
}

/** Elevations of the model's levels, lowest first: the datum lines every section draws. */
export function levelElevationsMm(model: ModelState): number[] {
  return modelLevels(model).map((l) => l.elevationMm).sort((a, b) => a - b);
}
