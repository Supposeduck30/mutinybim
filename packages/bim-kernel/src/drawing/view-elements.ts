import { DEFAULT_PARTITION, type BimElement, type Level, type ModelState, type ViewElement } from "../types";
import { disciplineCovers, disciplineDef } from "../disciplines/registry";
import { resolveViewProps } from "../documents";
import { levelOf } from "../fields/providers/level-room";
import { kindRowOf } from "../kinds";
import { modelLevels, viewFloorMm, viewLevelNames, viewModelLevel } from "../levels";
import { DOCUMENT_ZONE, forEachPartitionMember, partitionMembers, partitionOf } from "../partition";
import { columnVerticalSpan } from "../placement/top-tie";
import { elementKindTable } from "../registry/element-kind-point";
import { isBuildingStoryLevel, isRoofDatumLevel } from "../routing/levels-across";
import { elementValues, elementsOfKind, recordsOfKinds } from "../store";
import { elementSolid, kindHasBody, type ElementSolid } from "./solids";

/**
 * Which elements a view draws from, and how high each one stands. The drawing
 * engine (`views.ts`) draws from these lists and the default crop
 * (`view-content.ts`) measures them, so a new view's frame holds what it
 * draws. Below both, and below the edit commands: it imports neither.
 */

const FT = 304.8;

/** Highest an element stands above its level's floor and still belongs to that storey (the storey's own height, generously). */
export const STOREY_REACH_MM = 40 * FT;

/**
 * A plan drawn for one discipline leaves out the runs (segments and fittings)
 * of every other registered discipline that isn't an underlay (the building:
 * `DisciplineDef.underlay`). Another discipline's equipment stays, halftone,
 * because the plan's own work connects to it. An element with no partition,
 * or of a discipline this model's set doesn't register, is never left out.
 */
export function leftOutOfDisciplineView(view: Pick<ViewElement, "props">, el: BimElement): boolean {
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return false;
  const discipline = view.props?.discipline;
  const own = el.partition?.discipline;
  if (!discipline || !own || disciplineCovers(discipline, own)) return false;
  const def = disciplineDef(own);
  return def !== null && def.underlay !== true;
}

/**
 * Model elements a view draws from: its level's, read through the shared
 * partition index, or everything when it has none. The view's level matches
 * every model level on the same floor (name ignoring case and punctuation, or
 * elevation), so ductwork routed on "Level 1" draws in a plan of the linked
 * storey "LEVEL 1". A plan adds what passes through its level from others
 * (`elementsPassingThrough`).
 */
export function viewLevelElements(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): BimElement[] {
  const names = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
  if (!names) return elementValues(model.elements);
  const own = partitionMembers(model, (p) => names.has(p.level));
  const passing = elementsPassingThrough(model, view, names);
  return passing.length > 0 ? [...own, ...passing] : own;
}

/**
 * What a plan draws on its level from other levels whatever its view range.
 * Structural grids are vertical 3D datum planes that appear on every floor
 * plan and RCP, as do columns standing below the floor and topping out above
 * it; floor plans also include level-spanning elements (`KindRow.spansLevels`)
 * from the level below. `names` are the view's own levels (`viewLevelNames`).
 */
export function elementsPassingThrough(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, names: ReadonlySet<string>): BimElement[] {
  if (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") return [];
  const elsewhere = (el: BimElement) => !names.has(partitionOf(el).level);
  const out: BimElement[] = elementsOfKind(model.elements, "grid").filter(elsewhere);
  const viewLvl = viewModelLevel(model, view.props?.level);
  if (!viewLvl) return out;
  for (const col of elementsOfKind(model.elements, "column")) {
    if (!elsewhere(col)) continue;
    const span = columnVerticalSpan(model.elements, col, ownFloor(model, col, 0));
    if (span.baseZMm < viewLvl.elevationMm - 1 && span.topZMm > viewLvl.elevationMm + 1) out.push(col);
  }
  const spanningKinds = view.viewType === "floor_plan" ? elementKindTable().kinds.filter((k) => kindRowOf(k)?.spansLevels) : [];
  const spanning = spanningKinds.length > 0 ? recordsOfKinds(model.elements, spanningKinds) : [];
  if (spanning.length > 0) {
    const lower = modelLevels(model).sort((a, b) => b.elevationMm - a.elevationMm);
    const under = lower.slice(lower.findIndex((l) => l.id === viewLvl.id) + 1);
    // Prefer the nearest building story below (skipping non-story ceiling datums).
    const below = under.find(isBuildingStoryLevel) ?? under[0];
    const seen = new Set(out.map((el) => el.id));
    for (const el of spanning) {
      if (seen.has(el.id) || !elsewhere(el)) continue;
      const record: object = el;
      const levelId = "levelId" in record ? record.levelId : undefined;
      const topLevelId = "topLevelId" in record ? record.topLevelId : undefined;
      if (topLevelId === viewLvl.id || (!topLevelId && below && levelId === below.id)) out.push(el);
    }
  }
  return out;
}

/** The floor an element stands on in a view that spans levels (a section, a 3D view): its own level's, else the view's. */
export function ownFloor(model: ModelState, el: BimElement, fallbackMm: number): number {
  return levelOf(model.elements, el)?.elevationMm ?? fallbackMm;
}

/**
 * The heights a plan shows, absolute mm: from its bottom less the view depth
 * up to its top. Supports Revit-standard level-relative top planes:
 * - `viewTopRef: "unlimited"` -> no upper clip (`highMm: null`)
 * - `viewTopRef: "level_above"` -> next story/roof above + optional `viewTopMm` offset (default 0)
 * - `viewTopRef: "associated_level"` (or unset with `viewTopMm !== undefined`) -> `floorMm + viewTopMm`
 * - Both unset -> `highMm: null` (legacy plans draw everything on their level; `planReachRange` uses `planAutoTopLimit`).
 */
export function planHeightRange(
  view: Pick<ViewElement, "viewType" | "props">,
  floorMm: number,
  model?: ModelState,
): { readonly lowMm: number | null; readonly highMm: number | null } {
  const props = view.props ?? {};
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (!isPlan) return { lowMm: null, highMm: null };
  const lowMm = props.viewBottomMm === undefined ? null : floorMm + props.viewBottomMm - (props.viewDepthMm ?? 0);
  if (props.viewTopRef === "unlimited") {
    return { lowMm, highMm: null };
  }
  if (props.viewTopRef === "level_above") {
    const refElevation = model ? planAutoTopLimit(model, floorMm).elevationMm : floorMm + STOREY_REACH_MM;
    return { lowMm, highMm: refElevation + (props.viewTopMm ?? 0) };
  }
  return {
    lowMm,
    highMm: props.viewTopMm === undefined ? null : floorMm + props.viewTopMm,
  };
}

/** Touching a plan's range at one end is not reaching into it (a wall that stops at the floor above). */
const REACH_EPS_MM = 1;

/**
 * The automatic upper height limit of a plan view when `viewTopMm` is unset:
 * - If another building story exists above this level, stop at the lowest
 *   building story above (multi-story separation).
 * - Otherwise, if one or more roof levels exist above this level (including
 *   stepped high-bay roofs like Low Roof / High Roof), reach up to the highest
 *   roof so high-bay runs beneath a stepped roof are not silently clipped by a
 *   partial ceiling datum or lower roof.
 * - Otherwise fall back to `floor + STOREY_REACH_MM`.
 */
export function planAutoTopLimitForLevels(
  levels: readonly Level[],
  floorMm: number,
): { readonly elevationMm: number; readonly levelName: string | null } {
  let nextStory: { readonly elevationMm: number; readonly name: string } | null = null;
  let highestRoof: { readonly elevationMm: number; readonly name: string } | null = null;
  for (const l of levels) {
    if (l.elevationMm <= floorMm + REACH_EPS_MM) continue;
    if (isBuildingStoryLevel(l)) {
      if (!nextStory || l.elevationMm < nextStory.elevationMm) {
        nextStory = { elevationMm: l.elevationMm, name: l.name };
      }
    } else if (isRoofDatumLevel(l)) {
      if (!highestRoof || l.elevationMm > highestRoof.elevationMm) {
        highestRoof = { elevationMm: l.elevationMm, name: l.name };
      }
    }
  }
  if (nextStory) return { elevationMm: nextStory.elevationMm, levelName: nextStory.name };
  if (highestRoof) return { elevationMm: highestRoof.elevationMm, levelName: highestRoof.name };
  return { elevationMm: floorMm + STOREY_REACH_MM, levelName: null };
}

export function planAutoTopLimit(
  model: ModelState,
  floorMm: number,
): { readonly elevationMm: number; readonly levelName: string | null } {
  return planAutoTopLimitForLevels(modelLevels(model), floorMm);
}

/**
 * The heights a plan draws other levels' work from, absolute mm: its view
 * range where it sets one; otherwise from its floor up to the next building
 * story (or highest roof above on a top/single-story floor, else a storey's reach).
 */
export function planReachRange(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props">): { readonly lowMm: number; readonly highMm: number } | null {
  const view = rawView.props?.viewTemplateId ? { ...rawView, props: resolveViewProps(model.elements, rawView).props } : rawView;
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (!isPlan || !view.props?.level) return null;
  const floor = viewFloorMm(model, view.props.level, view.props.levelElevationMm) ?? 0;
  const range = planHeightRange(view, floor, model);
  const auto = planAutoTopLimit(model, floor);
  const highMm = view.props?.viewTopRef === "unlimited" ? floor + STOREY_REACH_MM * 4 : (range.highMm ?? auto.elevationMm);
  return { lowMm: range.lowMm ?? floor, highMm };
}

/**
 * Elements standing on other levels that reach into a plan's height range:
 * RTUs hosted on "ROOF LOW POINT" show on the ROOF plan. Read through the
 * partition index, never the whole model: only the levels whose floor lies
 * inside the range, and the one level just below it (what stands on it rises
 * into the range), are opened; then each candidate's own heights decide,
 * read from a cache that lives as long as the element record does.
 */
export function otherLevelElementsInRange(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): BimElement[] {
  return otherLevelReach(model, view).map((x) => x.el);
}

/**
 * An element's heights by its record, with what else they were read from: the
 * floor of its level (a level that moves gets a new floor) and its type's
 * record (a type made taller is a new record). Records never change in place.
 */
const HEIGHTS = new WeakMap<BimElement, { readonly floorMm: number; readonly type: BimElement | undefined; readonly z: readonly [number, number] | null }>();

export function cachedHeightRange(model: ModelState, el: BimElement, floorMm: number): readonly [number, number] | null {
  const type = "typeId" in el && typeof el.typeId === "string" ? model.elements[el.typeId] : undefined;
  const held = HEIGHTS.get(el);
  if (held && held.floorMm === floorMm && held.type === type) return held.z;
  const z = elementHeightRange(model, el, floorMm);
  HEIGHTS.set(el, { floorMm, type, z });
  return z;
}

/**
 * Framing and foundation members have no kind-row solid, but their class bodies state a real height. A view range
 * clips them by it, measured from their own level's floor: a brace filed under the foundation level but raised to the
 * roof is above a foundation plan's top, and a beam below its bottom is under it.
 */
export const RANGE_CLIPPED_MEMBER_KINDS: ReadonlySet<string> = new Set(["beam", "column", "component"]);

/**
 * A framing or foundation member's heights from its class body, measured from its own level's floor; null for any other
 * element or one with no body. Only the plan's own range test reads it: work on other levels still reaches into a plan
 * by `otherLevelReach`, as it always has.
 */
function memberHeightRange(model: ModelState, el: BimElement): [number, number] | null {
  if (!RANGE_CLIPPED_MEMBER_KINDS.has(el.kind)) return null;
  const solid = elementSolid(model, el, ownFloor(model, el, 0));
  return solid ? solidHeightRange(solid) : null;
}

const MEMBER_HEIGHTS = new WeakMap<BimElement, { readonly floorMm: number | undefined; readonly type: BimElement | undefined; readonly z: readonly [number, number] | null }>();

export function cachedMemberHeightRange(model: ModelState, el: BimElement): readonly [number, number] | null {
  if (!RANGE_CLIPPED_MEMBER_KINDS.has(el.kind)) return null;
  const floorMm = levelOf(model.elements, el)?.elevationMm;
  const type = "typeId" in el && typeof el.typeId === "string" ? model.elements[el.typeId] : undefined;
  const held = MEMBER_HEIGHTS.get(el);
  if (held && held.floorMm === floorMm && held.type === type) return held.z;
  const z = memberHeightRange(model, el);
  MEMBER_HEIGHTS.set(el, { floorMm, type, z });
  return z;
}

/** Each element with the floor of the level it stands on (legacy walls and columns are placed from it). */
export function otherLevelReach(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): Array<{ readonly el: BimElement; readonly floorMm: number }> {
  const reach = planReachRange(model, view);
  if (!reach) return [];
  const own = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm) ?? new Set<string>();
  const others = modelLevels(model).filter((l) => !own.has(l.name));
  let belowStory = -Infinity;
  let belowAny = -Infinity;
  for (const l of others) {
    if (l.elevationMm <= reach.lowMm + REACH_EPS_MM) {
      if (l.elevationMm > belowAny) belowAny = l.elevationMm;
      if (isBuildingStoryLevel(l) && l.elevationMm > belowStory) belowStory = l.elevationMm;
    }
  }
  // Drop to at least the nearest building story below `reach.lowMm` so an intermediate ceiling
  // datum (e.g. L1 Ceiling at 9'-0") never blocks elements hosted on the story below (Level 1)
  // that rise into this floor's under-slab / floor-plan range.
  const below = belowStory > -Infinity ? belowStory : belowAny;
  const floors = new Map<string, number>();
  for (const l of others) if (l.elevationMm <= reach.highMm && l.elevationMm >= below) floors.set(l.name, l.elevationMm);
  if (floors.size === 0) return [];
  const out: Array<{ el: BimElement; floorMm: number }> = [];
  forEachPartitionMember(
    model,
    (p) => p.zone !== DOCUMENT_ZONE && floors.has(p.level),
    (el) => {
      const floorMm = floors.get((el.partition ?? DEFAULT_PARTITION).level);
      if (floorMm === undefined) return;
      const z = cachedHeightRange(model, el, floorMm);
      if (z !== null && z[1] > reach.lowMm + REACH_EPS_MM && z[0] < reach.highMm - REACH_EPS_MM) out.push({ el, floorMm });
    },
  );
  return out;
}

/** Lowest and highest point of a body, mm. */
export function solidHeightRange(solid: ElementSolid): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (z: number) => {
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  };
  for (const piece of solid.pieces) for (const q of [...piece.r0, ...piece.r1]) take(q.z);
  if (solid.mesh) for (let i = 2; i < solid.mesh.positions.length; i += 3) take(solid.mesh.positions[i] ?? 0);
  return Number.isFinite(lo) ? [lo, hi] : null;
}

/** Lowest and highest point of an element with a body, mm; null for drafting-like kinds that always draw on their level. */
export function elementHeightRange(model: ModelState, el: BimElement, floorMm: number): [number, number] | null {
  if (!kindHasBody(el.kind)) return null;
  const solid = elementSolid(model, el, floorMm);
  const z = solid ? solidHeightRange(solid) : null;
  if (z) return z;
  // A symbol-only part with no 3D solids still sits at its level elevation + offset, so plan view range clips it accurately.
  if (el.kind === "part" && el.planned === undefined) {
    const z = ownFloor(model, el, floorMm) + el.offsetMm;
    return [z, z];
  }
  return null;
}
