import { z } from "zod";
import {
  aabbOf,
  asElementId,
  evaluateHorizontal2d,
  type ElementId,
  type KindSolidShape,
  type Level,
  type Point3,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  isSolidSweptDisk,
  MESH_GEOMETRY,
  sweepSectionAlongAlignment,
  sweptDiskArcs,
  sweptDiskPathLengthMm,
  type Alignment3dSpec,
  type BimElement,
  type ClassSolidsRow,
  type ElementKindItem,
  type ImportMesh,
  type ImportProduct,
  type ImportRuleContext,
  type ImportRuleDef,
  type PackClass,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import { RAIL_CLASS, RAIL_KIND, RAIL_PARAM } from "./ids";

export interface RailAssetMetadata {
  readonly assetId?: string;
  readonly uniclassCode?: string;
  readonly elrCode?: string;
  readonly trackId?: string;
  readonly designLifeYears?: number;
  readonly requireAssetData?: boolean;
}

export interface RailLinearPlacementSpec {
  readonly alignmentId: string;
  readonly distanceAlongMm: number;
  readonly offsetLateralMm?: number;
  readonly offsetVerticalMm?: number;
}

export interface RailStoredMesh {
  readonly positionsMm: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export type RailProfileCode = "UIC60" | "54E1" | "115RE" | "136RE" | "BS113A" | "60E2";
export type TrackFormKind = "ballasted" | "slab" | "embedded";

export interface RailTrackCorridorSpec {
  readonly name: string;
  readonly alignmentId?: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly gaugeMm: number;
  readonly railProfile: RailProfileCode;
  readonly trackForm: TrackFormKind;
  readonly designSpeedKmh: number;
  readonly maxCantDeficiencyMm?: number;
  readonly sleeperSpacingMm?: number;
  readonly ballastDepthMm?: number;
  readonly ballastTopWidthMm?: number;
  readonly ballastSlopeRatio?: number;
  readonly trackLengthM: number;
  readonly railSteelKg: number;
  readonly sleeperCount: number;
  readonly ballastVolumeM3: number;
  readonly profileStations?: readonly { readonly distanceAlongMm: number; readonly outer: readonly Vec2[] }[];
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailTrackCorridorRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.trackCorridor;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railTrack: RailTrackCorridorSpec;
}

export interface RailTurnoutSpec {
  readonly mark: string;
  readonly turnoutType: "simple" | "crossover" | "diamond" | "slip";
  readonly hand: "left" | "right" | "symmetrical";
  readonly frogRatio: string;
  readonly divergingRadiusMm: number;
  readonly lengthMm: number;
  readonly switchBladeLengthMm?: number;
  readonly maxDivergingSpeedKmh?: number;
  readonly branchAlignmentId?: string;
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly headingRad?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailTurnoutRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.turnout;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.turnout;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railTurnout: RailTurnoutSpec;
}

export interface RailOleStructureSpec {
  readonly mark: string;
  readonly structureType: "single_mast" | "twin_cantilever" | "portal" | "headspan" | "bridge_mount";
  readonly voltageKv: number;
  readonly mastHeightMm: number;
  readonly cantileverArmMm?: number;
  readonly foundationType?: "piled" | "pad" | "bridge_anchor";
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly baseZMm: number;
  readonly mastWidthMm?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailOleStructureRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.oleStructure;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.oleStructure;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railOle: RailOleStructureSpec;
}

export const DROPPER_RADIUS_MM = 3;

/** The wire schedule covers the contact and messenger runs. Droppers are separate fittings. */
export function oleWireLengthM(paths: readonly SweptDiskPath[]): number {
  const lengthMm = paths.reduce((sum, path) => sum + sweptDiskPathLengthMm(path), 0);
  return Math.round(lengthMm / 10) / 100;
}

// IFC export removes redundant collinear vertices. A dropper can therefore meet
// the middle of a run segment. Index contiguous spans once for all fittings.
interface WireContact {
  min: Point3;
  max: Point3;
  touches(p: Point3): boolean;
}

function wireContact(path: SweptDiskPath): WireContact {
  // Each coordinate is rounded to 0.01 mm at export.
  const tolerance = 0.02;
  const points = path.pointsMm;
  const arcs = sweptDiskArcs(path);
  const spans: WireContact[] = [];
  let next = 0;
  const end = points.length - (path.closed ? 0 : 1);
  for (let i = 0; i < end;) {
    const arc = arcs[next];
    if (arc && arc.start === i) {
      // Bound the entire finite arc, including extrema between display samples.
      const bounds = [arc.at(0), arc.at(arc.sweepRad)];
      arc.extrema(p => bounds.push(p));
      spans.push({ ...aabbOf(bounds), touches: p => arc.distanceTo(p) <= tolerance });
      i = arc.end;
      next++;
      continue;
    }
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
    const length2 = x * x + y * y + z * z;
    spans.push({
      ...aabbOf([a, b]),
      touches(p) {
        const dx = p.x - a.x, dy = p.y - a.y, dz = p.z - a.z;
        const t = length2 ? Math.max(0, Math.min(1, (dx * x + dy * y + dz * z) / length2)) : 0;
        return Math.hypot(dx - t * x, dy - t * y, dz - t * z) <= tolerance;
      },
    });
    i++;
  }
  function tree(start: number, stop: number): WireContact {
    if (stop - start === 1) return spans[start]!;
    const mid = Math.floor((start + stop) / 2);
    const left = tree(start, mid);
    const right = tree(mid, stop);
    const { min, max } = aabbOf([left.min, left.max, right.min, right.max]);
    return {
      min, max,
      touches: (p) => p.x >= min.x - tolerance && p.x <= max.x + tolerance &&
        p.y >= min.y - tolerance && p.y <= max.y + tolerance &&
        p.z >= min.z - tolerance && p.z <= max.z + tolerance &&
        (left.touches(p) || right.touches(p)),
    };
  }
  return tree(0, spans.length);
}

// IFC representation items are unordered. Only separate droppers for the pack's
// two-wire profile (wire diameters >= 8 mm and straight 6 mm droppers).
function importedWireRuns(paths: readonly SweptDiskPath[]): readonly SweptDiskPath[] {
  if (paths.length <= 2) return paths;
  const runs = paths.filter((p) => p.radiusMm >= 4);
  if (runs.length !== 2 || runs.some(p => p.pointsMm.length < 2) || !paths.every((p) => p.radiusMm >= 4 ||
    (Math.abs(p.radiusMm - DROPPER_RADIUS_MM) < 1e-6 && p.pointsMm.length === 2))) return paths;
  const first = wireContact(runs[0]!);
  const second = wireContact(runs[1]!);
  return paths.filter((path) => {
    if (path.radiusMm >= 4) return true;
    const [a, b] = path.pointsMm;
    if (!a || !b) return true;
    return !((first.touches(a) && second.touches(b)) || (first.touches(b) && second.touches(a)));
  });
}

export interface RailOleWireSpec {
  readonly name: string;
  readonly alignmentId?: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly contactHeightMm: number;
  readonly systemHeightMm: number;
  readonly staggerMm: number;
  readonly maxStaggerMm?: number;
  readonly minContactHeightMm?: number;
  readonly maxContactHeightMm?: number;
  readonly mastSpacingMm: number;
  readonly dropperSpacingMm?: number;
  readonly catenarySagMm?: number;
  readonly contactWireDiameterMm?: number;
  readonly catenaryWireDiameterMm?: number;
  readonly wireLengthM: number;
  readonly paths: readonly SweptDiskPath[];
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailOleWireRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.oleWire;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railWire: RailOleWireSpec;
}

export const signalingCategorySchema = z.enum(["signal", "etcs_balise", "axle_counter", "aws_tpws", "lineside_cabinet", "telecom_mast"]);
export type SignalingAssetCategory = z.infer<typeof signalingCategorySchema>;

/** Authoring and IFC input must agree on which categories share a class. */
export const signalingClass = {
  signal: RAIL_CLASS.signal,
  etcs_balise: RAIL_CLASS.sensor,
  axle_counter: RAIL_CLASS.sensor,
  aws_tpws: RAIL_CLASS.sensor,
  lineside_cabinet: RAIL_CLASS.commsAppliance,
  telecom_mast: RAIL_CLASS.commsAppliance,
} as const satisfies Record<SignalingAssetCategory, string>;

export interface RailSignalingAssetSpec {
  readonly mark: string;
  readonly category: SignalingAssetCategory;
  readonly aspectOrModel?: string;
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailSignalingAssetRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.signalingAsset;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railSignal: RailSignalingAssetSpec;
}

export interface RailClearanceEnvelopeSpec {
  readonly name: string;
  readonly alignmentId: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly gaugeStandard: "UIC_GC" | "UK_W12" | "UK_W10" | "HS_GAUGE" | "CUSTOM";
  /** Static kinematic half-width at vehicle body waist (mm). */
  readonly halfWidthMm: number;
  /** Maximum vehicle height above rail level (mm). */
  readonly heightMm: number;
  /** Vehicle bogie-center wheelbase (mm) used to compute curve versine throw `v = L^2 / (8 R)`. */
  readonly bogieCentersMm: number;
  /** Extra dynamic lateral sway & pantograph/structure margin (mm). */
  readonly lateralMarginMm: number;
  /** Extra vertical clearance margin above static envelope (mm). */
  readonly verticalMarginMm: number;
  /** Sample interval along alignment for swept envelope and clash checks (mm). */
  readonly stepMm?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailClearanceEnvelopeRecord {
  readonly id: ElementId;
  readonly kind: typeof RAIL_KIND.clearanceEnvelope;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.clearanceEnvelope;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railEnvelope: RailClearanceEnvelopeSpec;
}

export const RAIL_MASS_KG_PER_M: Readonly<Record<RailProfileCode, number>> = {
  UIC60: 60.21,
  "60E2": 60.03,
  "54E1": 54.77,
  "115RE": 56.9,
  "136RE": 67.6,
  BS113A: 56.39,
};

/** Duck-typed lookup so rail corridors share alignments with `bridge.alignment` or any alignment provider. */
export function findAlignmentSpec(
  elements: Readonly<Record<string, BimElement>>,
  alignmentId: string | undefined,
): Alignment3dSpec | null {
  if (!alignmentId) return null;
  const el = elements[alignmentId];
  if (!el) return null;
  const spec: unknown = Reflect.get(el, "alignmentSpec");
  if (typeof spec !== "object" || spec === null) return null;
  const horiz: unknown = Reflect.get(spec, "horizontal");
  return Array.isArray(horiz) && horiz.length > 0 ? (spec as Alignment3dSpec) : null;
}

export function decodeRailTrackCorridor(el: BimElement | undefined): RailTrackCorridorRecord | null {
  const r = el as unknown as Partial<RailTrackCorridorRecord> | undefined;
  return r && r.kind === RAIL_KIND.trackCorridor && r.railTrack ? (r as RailTrackCorridorRecord) : null;
}

export function decodeRailTurnout(el: BimElement | undefined): RailTurnoutRecord | null {
  const r = el as unknown as Partial<RailTurnoutRecord> | undefined;
  return r && r.kind === RAIL_KIND.turnout && r.railTurnout ? (r as RailTurnoutRecord) : null;
}

export function decodeRailOleStructure(el: BimElement | undefined): RailOleStructureRecord | null {
  const r = el as unknown as Partial<RailOleStructureRecord> | undefined;
  return r && r.kind === RAIL_KIND.oleStructure && r.railOle ? (r as RailOleStructureRecord) : null;
}

export function decodeRailOleWire(el: BimElement | undefined): RailOleWireRecord | null {
  const r = el as unknown as Partial<RailOleWireRecord> | undefined;
  return r && r.kind === RAIL_KIND.oleWire && r.railWire ? (r as RailOleWireRecord) : null;
}

export function decodeRailSignalingAsset(el: BimElement | undefined): RailSignalingAssetRecord | null {
  const r = el as unknown as Partial<RailSignalingAssetRecord> | undefined;
  return r && r.kind === RAIL_KIND.signalingAsset && r.railSignal ? (r as RailSignalingAssetRecord) : null;
}

export function decodeRailClearanceEnvelope(el: BimElement | undefined): RailClearanceEnvelopeRecord | null {
  const r = el as unknown as Partial<RailClearanceEnvelopeRecord> | undefined;
  return r && r.kind === RAIL_KIND.clearanceEnvelope && r.railEnvelope ? (r as RailClearanceEnvelopeRecord) : null;
}

/** Computes dynamic curve versine throw `v = L^2 / (8 |R|)` in mm for a given wheelbase and radius. */
export function computeCurveVersineMm(bogieCentersMm: number, radiusMm: number): number {
  if (!Number.isFinite(radiusMm) || Math.abs(radiusMm) < 1) return 0;
  return (bogieCentersMm * bogieCentersMm) / (8 * Math.abs(radiusMm));
}

/** Local track dimensions in mm, shared by the swept geometry and the clearance rule. */
export function kinematicGaugeSection(
  spec: RailClearanceEnvelopeSpec,
  alignment: Alignment3dSpec,
  distanceAlongMm: number,
) {
  const h = evaluateHorizontal2d(alignment.horizontal, distanceAlongMm);
  const absK = Math.abs(h.curvaturePerMm);
  const radiusMm = absK > 1e-11 ? 1 / absK : Infinity;
  const versineMm = Number.isFinite(radiusMm) ? computeCurveVersineMm(spec.bogieCentersMm, radiusMm) : 0;
  const hw = spec.halfWidthMm + versineMm + spec.lateralMarginMm;
  const topZ = spec.heightMm + spec.verticalMarginMm;
  return { hw, topZ, versineMm, roofChamferW: hw * 0.72, shoulderZ: topZ * 0.78, baseZ: 100 };
}

/** Builds a kinematic cross-section polygon in local track `(lateral, vertical)` mm at station `s`. */
export function buildKinematicGaugePolygon(
  spec: RailClearanceEnvelopeSpec,
  alignment: Alignment3dSpec,
  distanceAlongMm: number,
): readonly Vec2[] {
  const { hw, topZ, roofChamferW, shoulderZ, baseZ } = kinematicGaugeSection(spec, alignment, distanceAlongMm);
  return [
    { x: -hw, y: baseZ },
    { x: hw, y: baseZ },
    { x: hw, y: shoulderZ },
    { x: roofChamferW, y: topZ },
    { x: -roofChamferW, y: topZ },
    { x: -hw, y: shoulderZ },
  ];
}

function trackCorridorSolidShape(rec: RailTrackCorridorRecord, elements: Readonly<Record<string, BimElement>>): KindSolidShape | null {
  const t = rec.railTrack;
  if (t.mesh && t.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: t.mesh.positionsMm, indices: t.mesh.indices, category: "structure", role: "architecture" };
  }
  const alignment = findAlignmentSpec(elements, t.alignmentId);
  if (alignment && t.profileStations && t.profileStations.length >= 2) {
    const swept = sweepSectionAlongAlignment(alignment, t.profileStations, { stepMm: 5000, cantMode: "follow" });
    if (swept && swept.indices.length >= 3) {
      return { form: "mesh", positionsMm: swept.positionsMm, indices: swept.indices, category: "structure", role: "architecture" };
    }
  }
  return null;
}

function turnoutSolidShape(rec: RailTurnoutRecord): KindSolidShape {
  const t = rec.railTurnout;
  if (t.mesh && t.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: t.mesh.positionsMm, indices: t.mesh.indices, category: "structure", role: "equipment" };
  }
  const cos = Math.cos(t.headingRad ?? 0);
  const sin = Math.sin(t.headingRad ?? 0);
  const hw = 1800;
  const len = Math.max(4000, t.lengthMm);
  const pts: Vec2[] = [
    { x: t.xMm - sin * hw, y: t.yMm + cos * hw },
    { x: t.xMm + cos * len - sin * (hw * 1.4), y: t.yMm + sin * len + cos * (hw * 1.4) },
    { x: t.xMm + cos * len + sin * (hw * 1.4), y: t.yMm + sin * len - cos * (hw * 1.4) },
    { x: t.xMm + sin * hw, y: t.yMm - cos * hw },
  ];
  return { form: "prism", outline: pts, z0: t.zMm - 250, z1: t.zMm + 175, category: "structure", role: "equipment" };
}

function oleStructureSolidShape(rec: RailOleStructureRecord): KindSolidShape {
  const o = rec.railOle;
  if (o.mesh && o.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: o.mesh.positionsMm, indices: o.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = Math.max(120, (o.mastWidthMm ?? 320) / 2);
  return {
    form: "prism",
    outline: [
      { x: o.xMm - hw, y: o.yMm - hw },
      { x: o.xMm + hw, y: o.yMm - hw },
      { x: o.xMm + hw, y: o.yMm + hw },
      { x: o.xMm - hw, y: o.yMm + hw },
    ],
    z0: o.baseZMm,
    z1: o.baseZMm + Math.max(2000, o.mastHeightMm),
    category: "structure",
    role: "equipment",
  };
}

function oleWireSolidShape(rec: RailOleWireRecord): KindSolidShape | null {
  const w = rec.railWire;
  if (w.paths.length > 0) {
    return { form: "swept_disk", paths: w.paths, radialSegments: 8, category: "structure", role: "mep" };
  }
  if (w.mesh && w.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: w.mesh.positionsMm, indices: w.mesh.indices, category: "structure", role: "mep" };
  }
  return null;
}

function signalingSolidShape(rec: RailSignalingAssetRecord): KindSolidShape {
  const s = rec.railSignal;
  if (s.mesh && s.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: s.mesh.positionsMm, indices: s.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = Math.max(50, s.widthMm / 2);
  const hd = Math.max(50, s.depthMm / 2);
  return {
    form: "prism",
    outline: [
      { x: s.xMm - hw, y: s.yMm - hd },
      { x: s.xMm + hw, y: s.yMm - hd },
      { x: s.xMm + hw, y: s.yMm + hd },
      { x: s.xMm - hw, y: s.yMm + hd },
    ],
    z0: s.zMm,
    z1: s.zMm + Math.max(100, s.heightMm),
    category: "structure",
    role: "equipment",
  };
}

function clearanceEnvelopeSolidShape(rec: RailClearanceEnvelopeRecord): KindSolidShape | null {
  const m = rec.railEnvelope.mesh;
  if (m && m.indices.length >= 3) {
    return { form: "mesh", positionsMm: m.positionsMm, indices: m.indices, category: "structure", role: "mep" };
  }
  return null;
}

function byKindClass(kind: string, classId: string) {
  return { elementKinds: [kind], where: [{ path: "classId", op: "equals" as const, value: classId }] };
}

export const RAIL_CLASSES: readonly PackClass[] = [
  { id: RAIL_CLASS.trackCorridor, label: "Railway track corridor", discipline: "civil", ifc: { entity: "IfcRail", import: { rule: RAIL_CLASS.trackCorridor } }, recognize: byKindClass(RAIL_KIND.trackCorridor, RAIL_CLASS.trackCorridor), description: "Canted railway track superstructure (rails, sleepers, ballast/slab) swept along a 3D alignment" },
  { id: RAIL_CLASS.trackElement, label: "Railway track element", discipline: "civil", ifc: { entity: "IfcTrackElement", import: { rule: RAIL_CLASS.trackElement } }, recognize: byKindClass(RAIL_KIND.trackCorridor, RAIL_CLASS.trackElement), description: "Sleepers, frogs, derailers, and railway track elements" },
  { id: RAIL_CLASS.turnout, label: "Railway turnout", discipline: "civil", ifc: { entity: "IfcElementAssembly", predefinedType: "TURNOUTPANEL" }, recognize: byKindClass(RAIL_KIND.turnout, RAIL_CLASS.turnout), description: "Switch and crossing turnout, crossover, or diamond assembly" },
  { id: RAIL_CLASS.oleStructure, label: "OLE mast / portal", discipline: "electrical", ifc: { entity: "IfcElementAssembly", predefinedType: "MAST" }, recognize: byKindClass(RAIL_KIND.oleStructure, RAIL_CLASS.oleStructure), description: "Overhead line equipment mast, cantilever, or portal structure" },
  { id: RAIL_CLASS.oleContactWire, label: "OLE contact wire", discipline: "electrical", ifc: { entity: "IfcCableSegment", predefinedType: "CONTACTWIRESEGMENT", requiresPredefinedType: true }, recognize: byKindClass(RAIL_KIND.oleWire, RAIL_CLASS.oleContactWire), description: "Staggered overhead contact wire and catenary span" },
  { id: RAIL_CLASS.oleCatenaryWire, label: "OLE catenary wire", discipline: "electrical", ifc: { entity: "IfcCableCarrierSegment", predefinedType: "CATENARYWIRE", requiresPredefinedType: true }, recognize: byKindClass(RAIL_KIND.oleWire, RAIL_CLASS.oleCatenaryWire), description: "Overhead catenary messenger wire and droppers" },
  { id: RAIL_CLASS.signal, label: "Railway signal", discipline: "electrical", ifc: { entity: "IfcSignal", import: { rule: RAIL_CLASS.signal } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.signal), description: "Lineside optical or audible railway signal" },
  { id: RAIL_CLASS.sensor, label: "Trackside sensor / balise", discipline: "electrical", ifc: { entity: "IfcSensor", predefinedType: "TRAINSENSOR", requiresPredefinedType: true, import: { rule: RAIL_CLASS.sensor } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.sensor), description: "ETCS Eurobalise, axle counter, wheel sensor, or trackside detector" },
  { id: RAIL_CLASS.commsAppliance, label: "Railway telecom / cabinet", discipline: "electrical", ifc: { entity: "IfcCommunicationsAppliance", predefinedType: "LINESIDEELECTRONICUNIT", requiresPredefinedType: true, import: { rule: RAIL_CLASS.commsAppliance } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.commsAppliance), description: "Lineside electronic unit, radio block center, or signaling cabinet" },
  { id: RAIL_CLASS.clearanceEnvelope, label: "Kinematic clearance envelope", discipline: "civil", ifc: { entity: "IfcVirtualElement", predefinedType: "CLEARANCE" }, recognize: byKindClass(RAIL_KIND.clearanceEnvelope, RAIL_CLASS.clearanceEnvelope), description: "Swept kinematic train structure-gauge clearance volume" },
];

export const RAIL_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: RAIL_KIND.trackCorridor,
    label: "Railway track corridor",
    viewCategory: "structure",
    nature: "physical",
    anchor: () => ({ x: 0, y: 0 }),
    solid: (el, ctx) => {
      const r = decodeRailTrackCorridor(el);
      return r ? trackCorridorSolidShape(r, ctx.elements) : null;
    },
    tagText: (el) => decodeRailTrackCorridor(el)?.railTrack.name ?? null,
  },
  {
    kind: RAIL_KIND.turnout,
    label: "Railway turnout",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeRailTurnout(el);
      return r ? { x: r.railTurnout.xMm, y: r.railTurnout.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeRailTurnout(el);
      return r ? turnoutSolidShape(r) : null;
    },
    tagText: (el) => decodeRailTurnout(el)?.railTurnout.mark ?? null,
  },
  {
    kind: RAIL_KIND.oleStructure,
    label: "OLE mast / portal",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeRailOleStructure(el);
      return r ? { x: r.railOle.xMm, y: r.railOle.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeRailOleStructure(el);
      return r ? oleStructureSolidShape(r) : null;
    },
    tagText: (el) => decodeRailOleStructure(el)?.railOle.mark ?? null,
  },
  {
    kind: RAIL_KIND.oleWire,
    label: "OLE contact / catenary wire",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeRailOleWire(el);
      const p = r?.railWire.paths[0]?.pointsMm[0];
      return p ? { x: p.x, y: p.y } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      if (ctx.detail === "coarse" && !ctx.whole) return null;
      const r = decodeRailOleWire(el);
      return r ? oleWireSolidShape(r) : null;
    },
    tagText: (el) => decodeRailOleWire(el)?.railWire.name ?? null,
  },
  {
    kind: RAIL_KIND.signalingAsset,
    label: "Signaling / trackside asset",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeRailSignalingAsset(el);
      return r ? { x: r.railSignal.xMm, y: r.railSignal.yMm } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      if (ctx.detail === "coarse" && !ctx.whole) return null;
      const r = decodeRailSignalingAsset(el);
      return r ? signalingSolidShape(r) : null;
    },
    tagText: (el) => decodeRailSignalingAsset(el)?.railSignal.mark ?? null,
    ifcParameters: (el) => {
      const asset = decodeRailSignalingAsset(el);
      return asset ? { [RAIL_PARAM.signalingCategory]: asset.railSignal.category } : null;
    },
  },
  {
    kind: RAIL_KIND.clearanceEnvelope,
    label: "Kinematic clearance envelope",
    viewCategory: "structure",
    nature: "physical",
    anchor: () => ({ x: 0, y: 0 }),
    solid: (el) => {
      const r = decodeRailClearanceEnvelope(el);
      return r ? clearanceEnvelopeSolidShape(r) : null;
    },
    tagText: (el) => decodeRailClearanceEnvelope(el)?.railEnvelope.name ?? null,
  },
];

export const RAIL_CLASS_SOLIDS: readonly ClassSolidsRow[] = [];

function mergeImportMeshes(meshes: readonly ImportMesh[] | undefined): RailStoredMesh | undefined {
  if (!meshes || meshes.length === 0) return undefined;
  if (meshes.length === 1) {
    const m = meshes[0]!;
    return m.indices.length >= 3 && m.positionsMm.length >= 9
      ? { positionsMm: m.positionsMm, indices: m.indices }
      : undefined;
  }
  let totalPos = 0;
  let totalIdx = 0;
  for (const m of meshes) {
    const vCount = Math.floor(m.positionsMm.length / 3);
    if (vCount === 0 || m.indices.length < 3) continue;
    totalPos += vCount * 3;
    totalIdx += m.indices.length;
  }
  if (totalIdx < 3) return undefined;
  const positionsMm = new Float64Array(totalPos);
  const indices = new Uint32Array(totalIdx);
  let posOff = 0;
  let idxOff = 0;
  let base = 0;
  for (const m of meshes) {
    const vCount = Math.floor(m.positionsMm.length / 3);
    if (vCount === 0 || m.indices.length < 3) continue;
    for (let i = 0; i < vCount * 3; i++) positionsMm[posOff++] = m.positionsMm[i]!;
    for (let i = 0; i < m.indices.length; i++) indices[idxOff++] = m.indices[i]! + base;
    base += vCount;
  }
  return { positionsMm, indices };
}

function boundsCenterAndSize(product: ImportProduct) {
  const b = product.geometry.bounds;
  if (b) {
    return {
      cx: (b.min.x + b.max.x) / 2,
      cy: (b.min.y + b.max.y) / 2,
      cz: b.min.z,
      w: Math.max(100, b.max.x - b.min.x),
      d: Math.max(100, b.max.y - b.min.y),
      h: Math.max(100, b.max.z - b.min.z),
    };
  }
  if (product.placement) {
    const p = product.placement.origin;
    return { cx: p.x, cy: p.y, cz: p.z, w: 500, d: 500, h: 1000 };
  }
  return null;
}

// Quantities are authored along the alignment. An axis-aligned box cannot
// recover station lengths, type or gauge. Keep incomplete sources linked.
const trackProperties = z.object({
  [RAIL_PARAM.assetId]: z.string().trim().min(1).max(120).optional(),
  [RAIL_PARAM.uniclassCode]: z.string().trim().min(1).max(60).optional(),
  [RAIL_PARAM.startDistanceMm]: z.number().finite(),
  [RAIL_PARAM.endDistanceMm]: z.number().finite(),
  [RAIL_PARAM.trackLengthM]: z.number().finite().positive(),
  [RAIL_PARAM.gaugeMm]: z.number().finite().positive(),
  [RAIL_PARAM.trackForm]: z.enum(["ballasted", "slab", "embedded"]),
  [RAIL_PARAM.railProfile]: z.enum(["UIC60", "54E1", "115RE", "136RE", "BS113A", "60E2"]),
  [RAIL_PARAM.designSpeedKmh]: z.number().finite().positive(),
  [RAIL_PARAM.railSteelKg]: z.number().finite().nonnegative(),
  [RAIL_PARAM.sleeperSpacingMm]: z.number().finite().positive(),
  [RAIL_PARAM.sleeperCount]: z.number().int().nonnegative(),
  [RAIL_PARAM.ballastVolumeM3]: z.number().finite().nonnegative(),
});

function importedElement(record: object, product: ImportProduct, ctx: ImportRuleContext, level: Level): BimElement {
  return { ...record, partition: ctx.partition(level), provenance: ctx.provenance(product) } as BimElement;
}

function makeTrackImportRule(classId: string, label: string): ImportRuleDef {
  return {
    id: classId,
    label,
    forKinds: [RAIL_KIND.trackCorridor],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const { unread, sweptDisks, extrusions } = product.geometry;
      if ((unread && unread !== MESH_GEOMETRY) || sweptDisks?.length || extrusions.length || product.openings) {
        return { ok: false, reason: "the track mesh does not describe the complete body" };
      }
      const box = boundsCenterAndSize(product);
      const mesh = mergeImportMeshes(product.geometry.meshes);
      if (!box && !mesh) return { ok: false, reason: "it has no readable track geometry or placement" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const properties = trackProperties.safeParse(product.properties.MutinyBIM_Parameters);
      if (!properties.success || !mesh) return { ok: false, reason: "track geometry or schedule properties are incomplete" };
      const { [RAIL_PARAM.assetId]: assetId, [RAIL_PARAM.uniclassCode]: uniclassCode, ...values } = properties.data;
      const span = values[RAIL_PARAM.endDistanceMm] - values[RAIL_PARAM.startDistanceMm];
      if (span <= 0 || Math.abs(span - values[RAIL_PARAM.trackLengthM] * 1000) > 5.001) {
        return { ok: false, reason: "track length disagrees with station limits" };
      }
      const rec: RailTrackCorridorRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.trackCorridor,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId,
        values: {
          ...values,
          ...(assetId ? { [RAIL_PARAM.assetId]: assetId } : {}),
          ...(uniclassCode ? { [RAIL_PARAM.uniclassCode]: uniclassCode } : {}),
        },
        railTrack: {
          ...(assetId || uniclassCode ? { meta: { ...(assetId ? { assetId } : {}), ...(uniclassCode ? { uniclassCode } : {}) } } : {}),
          name: product.name ?? product.entity,
          startDistanceMm: values[RAIL_PARAM.startDistanceMm],
          endDistanceMm: values[RAIL_PARAM.endDistanceMm],
          gaugeMm: values[RAIL_PARAM.gaugeMm],
          railProfile: values[RAIL_PARAM.railProfile],
          trackForm: values[RAIL_PARAM.trackForm],
          designSpeedKmh: values[RAIL_PARAM.designSpeedKmh],
          trackLengthM: values[RAIL_PARAM.trackLengthM],
          railSteelKg: values[RAIL_PARAM.railSteelKg],
          sleeperSpacingMm: values[RAIL_PARAM.sleeperSpacingMm],
          sleeperCount: values[RAIL_PARAM.sleeperCount],
          ballastVolumeM3: values[RAIL_PARAM.ballastVolumeM3],
          mesh,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

function makeSignalingImportRule(fallback: SignalingAssetCategory): ImportRuleDef {
  const classId = signalingClass[fallback];
  return {
    id: classId,
    label: classId,
    forKinds: [RAIL_KIND.signalingAsset],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      if (product.ambiguousPredefinedType) return { ok: false, reason: "its signaling classification is ambiguous" };
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      // The IFC entity and predefined type select this rule first. An explicit
      // subtype may narrow that class, never turn a building product into rail.
      const supplied = product.properties.MutinyBIM_Parameters?.[RAIL_PARAM.signalingCategory];
      const category = signalingCategorySchema.safeParse(supplied === undefined ? fallback : supplied);
      if (!category.success || signalingClass[category.data] !== classId) {
        return { ok: false, reason: "its signaling category disagrees with its IFC class" };
      }
      const rec: RailSignalingAssetRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.signalingAsset,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId,
        values: {},
        railSignal: {
          mark: product.tag ?? product.name ?? product.sourceId,
          category: category.data,
          xMm: box.cx,
          yMm: box.cy,
          zMm: box.cz,
          widthMm: box.w,
          depthMm: box.d,
          heightMm: box.h,
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

// Railway containment alone cannot distinguish a contact wire from a conduit or a feeder.
function makeOleWireImportRule(classId: string, label: string): ImportRuleDef {
  return {
    id: classId,
    label,
    forKinds: [RAIL_KIND.oleWire],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      if (product.ambiguousPredefinedType) return { ok: false, reason: "its wire classification is ambiguous" };
      // A native wire stores solid paths. A partial or hollow run would lose its section on export.
      const { sweptDisks: paths, unread, meshes, extrusions } = product.geometry;
      if (!paths?.length || !paths.every(isSolidSweptDisk) || product.openings || unread || meshes?.length || extrusions.length) {
        return { ok: false, reason: "it has no complete solid wire path to measure" };
      }
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const runs = importedWireRuns(paths);
      // Without alignment stations, estimate the span in plan. Sag adds wire, not station length.
      const spanMm = runs.reduce((max, path) => {
        const plan = path.pointsMm.map(({ x, y }) => ({ x, y, z: 0 }));
        return Math.max(max, sweptDiskPathLengthMm({ ...path, pointsMm: plan }));
      }, 0);
      const lenM = oleWireLengthM(runs);
      const rec: RailOleWireRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.oleWire,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: ctx.cls.id,
        values: {
          [RAIL_PARAM.wireLengthM]: lenM,
        },
        railWire: {
          name: product.name ?? product.entity,
          startDistanceMm: 0,
          endDistanceMm: spanMm,
          contactHeightMm: 5080,
          systemHeightMm: 1400,
          staggerMm: 0,
          mastSpacingMm: 50_000,
          wireLengthM: lenM,
          paths,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

export const RAIL_IFC_IMPORT_RULES: readonly ImportRuleDef[] = [
  makeTrackImportRule(RAIL_CLASS.trackCorridor, "Railway rails"),
  makeTrackImportRule(RAIL_CLASS.trackElement, "Railway track elements"),
  makeOleWireImportRule(RAIL_CLASS.oleContactWire, "OLE contact wires"),
  makeOleWireImportRule(RAIL_CLASS.oleCatenaryWire, "OLE catenary wires"),
  {
    id: RAIL_CLASS.turnout,
    label: "Railway turnouts",
    forKinds: [RAIL_KIND.turnout],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable turnout placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const rec: RailTurnoutRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.turnout,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: RAIL_CLASS.turnout,
        values: {},
        railTurnout: {
          mark: product.tag ?? product.name ?? product.sourceId,
          turnoutType: "simple",
          hand: "right",
          frogRatio: "1:15",
          divergingRadiusMm: 500_000,
          lengthMm: Math.max(box.w, box.d),
          xMm: box.cx,
          yMm: box.cy,
          zMm: box.cz,
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: RAIL_CLASS.oleStructure,
    label: "OLE masts / portals",
    forKinds: [RAIL_KIND.oleStructure],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable OLE placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const rec: RailOleStructureRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.oleStructure,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: RAIL_CLASS.oleStructure,
        values: {},
        railOle: {
          mark: product.tag ?? product.name ?? product.sourceId,
          structureType: "single_mast",
          voltageKv: 25,
          mastHeightMm: Math.max(4000, box.h),
          xMm: box.cx,
          yMm: box.cy,
          baseZMm: box.cz,
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  makeSignalingImportRule("signal"),
  makeSignalingImportRule("etcs_balise"),
  makeSignalingImportRule("lineside_cabinet"),
];
