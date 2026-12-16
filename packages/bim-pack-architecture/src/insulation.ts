// SPDX-License-Identifier: Apache-2.0
import {
  activeClassRegistry, classSolidsFace, elementLevel, flatSlabTopOffsetMm, hostedIds, HOST_VOID_POINT,
  isLiveElement, kindRowOf, tiltedZ, type BimElement, type ModelState,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { convexBoundary, elementShape, penetration, planarGap, plateSolid, type Convex, type PlanarGap, type PlanarPlate } from "@permitzip/bim-lint";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { asRoof, roofPlane } from "./kinds";

type Elements = ModelState["elements"];
type HoldsAll = (kind: string) => boolean;
const EPS_MM = 1e-6; // Projection noise, independent of the requested tolerance.
// Bound the per-pair edge cross products on an explicit, interactive check.
const MAX_CORNERS = 64;
const knownVertical = (value: string) => value === "top" || value === "center" || value === "bottom";
const positive = (n: number | undefined) => n !== undefined && Number.isFinite(n) && n > 0;
const mm = (m?: Measure) => m?.kind === "length" && Number.isFinite(m.value) ? measureIn(m, "mm") : NaN;

export interface InsulationPenetrationSpec {
  readonly insulationId: string;
  readonly counterpartId: string;
  /** Minimum solid overlap to flag. Defaults to 1 mm. */
  readonly tolerance?: Measure;
}

export interface InsulationPenetrationResult {
  readonly insulationId: string;
  readonly counterpartId: string;
  readonly status: "clear" | "collision" | "not_verified";
  readonly penetrationMm?: number;
  readonly toleranceMm?: number;
  readonly reason?: string;
}

export interface InsulationFitSpec {
  readonly insulationId: string;
  readonly liningId: string;
  /** Convex patch in plan on the named insulation face, corners in order. */
  readonly interface: {
    readonly face: "underside" | "top";
    readonly outline: readonly { readonly x: Measure; readonly y: Measure }[];
  };
  /** Zero requests contact. Omission never implies contact. */
  readonly expectedGap?: Measure;
  readonly tolerance: Measure;
}

export interface InsulationFitResult extends Partial<PlanarGap> {
  readonly insulationId: string;
  readonly liningId: string;
  readonly status: "fit" | "mismatch" | "not_verified";
  readonly expectedGapMm?: number;
  readonly toleranceMm?: number;
  readonly reason?: string;
}

/** A scoped read cannot prove an uncut face if it omitted any registered cutter kind. */
function uncut(elements: Elements, el: BimElement, holdsAll: HoldsAll): boolean {
  const cuts = activePackSet().items(HOST_VOID_POINT).filter(row => row.hostKinds.includes(el.kind));
  return cuts.every(row => holdsAll(row.kind) && !hostedIds(elements, el.id).some(id => elements[id]?.kind === row.kind));
}

/** Only authored, single-plane plates. An assembly's material layers do not supply separate solids. */
function plate(elements: Elements, el: BimElement, holdsAll: HoldsAll): PlanarPlate | null {
  if ("typeId" in el && el.typeId && elements[el.typeId]?.kind !== "element_type") return null;
  if (!uncut(elements, el, holdsAll) || classSolidsFace(el, elements, activeClassRegistry())) return null;
  if (el.kind === "slab") {
    const p = el.placement;
    if (!p && !holdsAll("level")) return null;
    if (p && (p.kind !== "area" || !knownVertical(p.vertical) || p.slope || p.holes?.length || elements[p.levelId]?.kind !== "level" || !Number.isFinite(p.offsetMm))) return null;
    const level = elementLevel(elements, el);
    const outline = el.outline.length <= MAX_CORNERS && convexBoundary(el.outline);
    if (!level || !outline || !positive(el.thickness)) return null;
    const z1 = level.elevationMm + flatSlabTopOffsetMm(el);
    return Number.isFinite(z1) ? { outline, z0: z1 - el.thickness, z1 } : null;
  }
  const roof = asRoof(el);
  if (!roof || !kindRowOf(el.kind)?.solid || !positive(roof.thicknessMm) || roof.form === "gable" || roof.form === "hip") return null;
  // The tolerant renderer ignores unrecognised fields. A verifier must not flatten them.
  if ((roof.form === "shed" && !roof.slope?.rise) || (roof.form === "flat" && roof.slope?.rise)
    || ("form" in el && el.form !== undefined && !roof.form)
    || ("slope" in el && el.slope !== undefined && !roof.slope)
    || ("baseOffsetMm" in el && el.baseOffsetMm !== undefined && !Number.isFinite(el.baseOffsetMm))) return null;
  const level = elements[roof.levelId];
  const outline = roof.outline.length <= MAX_CORNERS && convexBoundary(roof.outline);
  if (level?.kind !== "level" || !outline) return null;
  const plane = roofPlane(roof);
  const tilt = plane ? { at: plane.low, rise: plane.rise } : undefined;
  const z0 = level.elevationMm + roof.baseOffsetMm;
  const z1 = z0 + roof.thicknessMm;
  if (!outline.every(p => Number.isFinite(tiltedZ(z0, tilt, p)) && Number.isFinite(tiltedZ(z1, tilt, p)))) return null;
  return { outline, z0, z1, tilt };
}

function counterpart(elements: Elements, el: BimElement, holdsAll: HoldsAll): readonly Convex[] | null {
  if (el.kind !== "beam") {
    const body = plate(elements, el, holdsAll);
    return body ? [plateSolid(body)] : null;
  }
  const p = el.placement;
  if (!p && !holdsAll("level")) return null;
  if (p && (p.kind !== "line" || !knownVertical(p.vertical) || p.rollDeg || p.lateral !== "center" || elements[p.levelId]?.kind !== "level"
    || !Number.isFinite(p.startOffsetMm) || !Number.isFinite(p.endOffsetMm))) return null;
  const level = elementLevel(elements, el);
  if (!level || !Number.isFinite(level.elevationMm) || !uncut(elements, el, holdsAll) || classSolidsFace(el, elements, activeClassRegistry())) return null;
  const type = el.typeId ? elements[el.typeId] : undefined;
  if (el.typeId && type?.kind !== "element_type") return null;
  const size = type?.kind === "element_type" ? type.size : undefined;
  // Class bodies can substitute a default section. Only use a dimensioned
  // rectangular beam, including older beams located by their partition.
  if (!positive(el.widthMm ?? size?.widthMm) || !positive(el.depthMm ?? size?.depthMm)) return null;
  const pieces = elementShape(elements, el, () => level.elevationMm)?.pieces();
  return pieces?.every(c => c.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) ? pieces : null;
}

/** A positive minimum separating-axis overlap proves volume for these nondegenerate convex solids. */
export function checkInsulationPenetration(elements: Elements, spec: InsulationPenetrationSpec, holdsAll: HoldsAll): InsulationPenetrationResult {
  const { insulationId, counterpartId } = spec;
  const ids = { insulationId, counterpartId };
  const toleranceMm = spec.tolerance === undefined ? 1 : mm(spec.tolerance);
  if (!Number.isFinite(toleranceMm) || toleranceMm < 0) return { ...ids, status: "not_verified", reason: "Give a nonnegative length tolerance." };
  const a = elements[insulationId], b = elements[counterpartId];
  const first = isLiveElement(a) && plate(elements, a, holdsAll);
  const pieces = isLiveElement(b) && counterpart(elements, b, holdsAll);
  if (a === b || !first || !pieces || !pieces.length) {
    return { ...ids, status: "not_verified", reason: "Read two distinct solids with levels, types and cutters. Use uncut convex flat or shed roofs or flat slabs (up to 64 corners). A dimensioned rectangular beam can also be the counterpart." };
  }
  const solid = plateSolid(first);
  let depth = 0;
  for (const piece of pieces) depth = Math.max(depth, penetration(solid, piece));
  if (!Number.isFinite(depth)) return { ...ids, status: "not_verified", reason: "Check the solid dimensions." };
  return { ...ids, toleranceMm, penetrationMm: depth <= EPS_MM ? 0 : depth, status: depth > toleranceMm + EPS_MM ? "collision" : "clear" };
}

export function checkInsulationFit(elements: Elements, spec: InsulationFitSpec, holdsAll: HoldsAll): InsulationFitResult {
  const { insulationId, liningId, interface: patch } = spec;
  const ids = { insulationId, liningId };
  const expectedGapMm = mm(spec.expectedGap), toleranceMm = mm(spec.tolerance);
  const outline = Array.isArray(patch?.outline) && patch.outline.length <= MAX_CORNERS
    && convexBoundary(patch.outline.map(p => ({ x: mm(p?.x), y: mm(p?.y) })));
  if (!outline || (patch.face !== "top" && patch.face !== "underside")) {
    return { ...ids, status: "not_verified", reason: "Specify the insulation face and a convex plan outline with 3 to 64 corners in order." };
  }
  const a = elements[insulationId], b = elements[liningId];
  const first = isLiveElement(a) && plate(elements, a, holdsAll);
  const second = isLiveElement(b) && plate(elements, b, holdsAll);
  const gap = a !== b && first && second && planarGap(first, second, patch.face, outline);
  if (!gap) return { ...ids, status: "not_verified", reason: "Read two distinct opposing plates with their levels and cutters. Use uncut convex flat or shed roofs or flat slabs (up to 64 corners)." };
  if (!Number.isFinite(expectedGapMm) || expectedGapMm < 0 || !Number.isFinite(toleranceMm) || toleranceMm < 0) {
    return { ...ids, ...gap, status: "not_verified", reason: "Supply a nonnegative expected gap (zero for contact) and tolerance as lengths." };
  }
  // An area ratio can round up to one even with a corner missing.
  const fits = gap.fullCoverage && gap.minGapMm !== undefined && gap.maxGapMm !== undefined
    && gap.minGapMm >= expectedGapMm - toleranceMm - EPS_MM && gap.maxGapMm <= expectedGapMm + toleranceMm + EPS_MM;
  return { ...ids, ...gap, expectedGapMm, toleranceMm, status: fits ? "fit" : "mismatch" };
}
