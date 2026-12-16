import { asElementId, polygonAreaAndCentroid, type ElementId, type KindSolidShape, type Level, type Vec2 } from "@permitzip/bim-kernel";
import {
  alignment3dLengthMm,
  closedTriangleMeshVolumeM3,
  isSolidSweptDisk,
  MESH_GEOMETRY,
  sampleAlignment3d,
  solidCylinder,
  sweepSectionAlongAlignment,
  sweptDiskPathLengthMm,
  tessellateSectionedSolid,
  type Alignment3dSpec,
  type AlignmentProfileStation,
  type BimElement,
  type ClassSolidPart,
  type ClassSolidsRow,
  type ElementKindItem,
  type ImportMesh,
  type ImportProduct,
  type ImportRuleContext,
  type ImportRuleDef,
  type PackClass,
  type PlanGraphic,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import { BRIDGE_CLASS, BRIDGE_KIND, BRIDGE_PARAM } from "./ids";

type Elements = Readonly<Record<string, BimElement>>;

export interface BridgeAssetMetadata {
  readonly assetId?: string;
  /** Uniclass 2015 code (e.g. `Ci_36_10`, `En_20_10`, `En_20_25`, `Pr_20_85_07`). */
  readonly uniclassCode?: string;
  /** IFC 4.3 bridge part role (`FOUNDATION`, `SUBSTRUCTURE`, `ABUTMENT`, `PIER`, `SUPERSTRUCTURE`, `DECK`). */
  readonly bridgePart?: string;
  readonly materialGrade?: string;
  readonly designLifeYears?: number;
  /** When true, ISO 19650 Asset Data Dictionary lint rules enforce Uniclass 2015 + Asset ID. */
  readonly requireAssetData?: boolean;
}

export interface BridgeStoredMesh {
  readonly positionsMm: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export interface BridgeAlignmentRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.alignment;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.alignment;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly alignmentSpec: Alignment3dSpec;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeDeckSegmentSpec {
  readonly name: string;
  readonly alignmentId?: string;
  readonly profileStations?: readonly AlignmentProfileStation[];
  readonly stepMm?: number;
  readonly concreteGrade?: string;
  readonly soffitElevationMm?: number;
  /** Design precamber / target soffit elevation (mm) for as-built soffit deviation gating. */
  readonly designSoffitElevationMm?: number;
  readonly maxSoffitDeviationMm?: number;
  /** Composite / double-composite steelwork details (e.g. weathering steel girders + bottom pier concrete slab). */
  readonly compositeSteel?: {
    readonly steelGrade: string;
    readonly girderCount: number;
    readonly webDepthMm: number;
    readonly flangeWidthMm: number;
    readonly doubleCompositeBottomSlabMm?: number;
    readonly shearStudCount?: number;
    readonly stiffenerSpacingMm?: number;
    readonly steelMassKg?: number;
  };
  readonly minClearanceMm?: number;
  readonly groundReferenceElevationMm?: number;
  readonly sourceIfcEntity?: string;
  readonly mesh?: BridgeStoredMesh;
  readonly boundsMm?: { readonly minX: number; readonly minY: number; readonly minZ: number; readonly maxX: number; readonly maxY: number; readonly maxZ: number };
  readonly volumeM3?: number;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeDeckSegmentRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.deckSegment;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeDeck: BridgeDeckSegmentSpec;
}

export interface BridgeSubstructureSpec {
  readonly name: string;
  readonly role: "pier" | "pier_cap" | "abutment" | "wingwall" | "pile_cap" | "bearing_plinth" | "diaphragm" | "other";
  /** Counter-clockwise base footprint in world mm (supports arbitrary skewed polygons). */
  readonly baseOutlineMm?: readonly Vec2[];
  /** Optional battered top outline in world mm (defaults to `baseOutlineMm`). */
  readonly topOutlineMm?: readonly Vec2[];
  readonly baseZMm: number;
  readonly topZMm: number;
  readonly concreteGrade?: string;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeSubstructureRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.substructure;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.substructure;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeSubstructure: BridgeSubstructureSpec;
}

export interface BridgePileSpec {
  readonly mark: string;
  readonly pileType: "bored" | "driven" | "cfa" | "caisson" | "micropile";
  readonly xMm: number;
  readonly yMm: number;
  readonly cutOffElevationMm: number;
  readonly designToeElevationMm: number;
  readonly actualToeElevationMm?: number;
  readonly diameterMm: number;
  /** Optional rake/batter horizontal displacement at toe `(dxMm, dyMm)`. */
  readonly toeOffsetMm?: Vec2;
  /** As-built horizontal position eccentricity from design center, mm. */
  readonly asBuiltEccentricityMm?: number;
  readonly maxEccentricityMm?: number;
  readonly requiredRockSocketMm?: number;
  readonly rockheadElevationMm?: number;
  readonly concreteGrade?: string;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgePileRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.pile;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.pile;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgePile: BridgePileSpec;
}

export type BridgeBearingType = "pot" | "elastomeric" | "spherical" | "rocker" | "roller" | "guide" | "cylindrical" | "disk";
export type BridgeBearingDof = "fixed" | "longitudinal_guided" | "transverse_guided" | "free";

export interface BridgeBearingSpec {
  readonly mark: string;
  readonly bearingType: BridgeBearingType;
  readonly dof: BridgeBearingDof;
  readonly xMm: number;
  readonly yMm: number;
  readonly seatingElevationMm: number;
  readonly heightMm: number;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly designLoadKn?: number;
  readonly presetOffsetMm?: number;
  readonly maxMovementMm?: number;
  readonly pierId?: string;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeBearingRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.bearing;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.bearing;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeBearing: BridgeBearingSpec;
}

export interface BridgeTendonSpec {
  readonly mark: string;
  readonly paths: readonly SweptDiskPath[];
  readonly nominalDiameterMm: number;
  /** Net steel area stated independently of the visible tendon envelope. */
  readonly steelAreaMm2?: number;
  readonly ductDiameterMm?: number;
  readonly strandCount?: number;
  readonly steelGrade?: string;
  readonly jackingForceKn?: number;
  readonly minBendRadiusMm?: number;
  readonly hostId?: string;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeTendonRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.tendon;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.tendon;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeTendon: BridgeTendonSpec;
}

export interface BridgeAccessorySpec {
  readonly name: string;
  readonly category: "expansion_joint" | "fastener" | "parapet" | "sign" | "accessory" | "other";
  readonly sourceIfcEntity?: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeAccessoryRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.accessory;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeAccessory: BridgeAccessorySpec;
}

export interface BridgeGeotechStratumSpec {
  readonly name: string;
  readonly stratumKind: "solid" | "void" | "water";
  readonly topElevationMm?: number;
  readonly mesh?: BridgeStoredMesh;
  readonly meta?: BridgeAssetMetadata;
}

export interface BridgeGeotechStratumRecord {
  readonly id: ElementId;
  readonly kind: typeof BRIDGE_KIND.geotechStratum;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof BRIDGE_CLASS.geotechStratum;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly bridgeStratum: BridgeGeotechStratumSpec;
}

const STEEL_DENSITY_KG_PER_MM3 = 7.85e-6;

export function decodeBridgeAlignment(el: BimElement | undefined): BridgeAlignmentRecord | null {
  const r = el as unknown as Partial<BridgeAlignmentRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.alignment && r.alignmentSpec ? (r as BridgeAlignmentRecord) : null;
}

export function decodeBridgeDeckSegment(el: BimElement | undefined): BridgeDeckSegmentRecord | null {
  const r = el as unknown as Partial<BridgeDeckSegmentRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.deckSegment && r.bridgeDeck ? (r as BridgeDeckSegmentRecord) : null;
}

export function decodeBridgeSubstructure(el: BimElement | undefined): BridgeSubstructureRecord | null {
  const r = el as unknown as Partial<BridgeSubstructureRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.substructure && r.bridgeSubstructure ? (r as BridgeSubstructureRecord) : null;
}

export function decodeBridgePile(el: BimElement | undefined): BridgePileRecord | null {
  const r = el as unknown as Partial<BridgePileRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.pile && r.bridgePile ? (r as BridgePileRecord) : null;
}

export function decodeBridgeBearing(el: BimElement | undefined): BridgeBearingRecord | null {
  const r = el as unknown as Partial<BridgeBearingRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.bearing && r.bridgeBearing ? (r as BridgeBearingRecord) : null;
}

export function decodeBridgeTendon(el: BimElement | undefined): BridgeTendonRecord | null {
  const r = el as unknown as Partial<BridgeTendonRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.tendon && r.bridgeTendon ? (r as BridgeTendonRecord) : null;
}

export function decodeBridgeAccessory(el: BimElement | undefined): BridgeAccessoryRecord | null {
  const r = el as unknown as Partial<BridgeAccessoryRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.accessory && r.bridgeAccessory ? (r as BridgeAccessoryRecord) : null;
}

export function decodeBridgeGeotechStratum(el: BimElement | undefined): BridgeGeotechStratumRecord | null {
  const r = el as unknown as Partial<BridgeGeotechStratumRecord> | undefined;
  return r && r.kind === BRIDGE_KIND.geotechStratum && r.bridgeStratum ? (r as BridgeGeotechStratumRecord) : null;
}

export function computeTendonSteelMassKg(spec: BridgeTendonSpec): number {
  const radiusMm = Math.max(1, spec.nominalDiameterMm / 2);
  const areaMm2 = spec.steelAreaMm2 ?? Math.PI * radiusMm * radiusMm * Math.max(1, spec.strandCount ?? 1);
  let totalLenMm = 0;
  for (const path of spec.paths) totalLenMm += sweptDiskPathLengthMm(path);
  return Math.round(totalLenMm * areaMm2 * STEEL_DENSITY_KG_PER_MM3 * 100) / 100;
}

export function pileElevationIssue(spec: BridgePileSpec): string | null {
  if (spec.cutOffElevationMm <= spec.designToeElevationMm) return "Pile cutOffElevationMm must be above designToeElevationMm.";
  if (spec.actualToeElevationMm !== undefined && spec.cutOffElevationMm <= spec.actualToeElevationMm) {
    return "Pile cutOffElevationMm must be above actualToeElevationMm.";
  }
  return null;
}

export function pileLengthMm(spec: BridgePileSpec): number {
  const toe = spec.actualToeElevationMm ?? spec.designToeElevationMm;
  const dz = Math.max(0, spec.cutOffElevationMm - toe);
  const dx = spec.toeOffsetMm?.x ?? 0;
  const dy = spec.toeOffsetMm?.y ?? 0;
  return Math.hypot(dx, dy, dz);
}

export function computePileVolumeM3(spec: BridgePileSpec): number {
  const lengthMm = pileLengthMm(spec);
  const r = Math.max(0, spec.diameterMm / 2);
  return Math.round(((Math.PI * r * r * lengthMm) / 1e9) * 1000) / 1000;
}

function mergeImportMeshes(meshes: readonly ImportMesh[] | undefined): BridgeStoredMesh | undefined {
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
  let vOff = 0;
  for (const m of meshes) {
    const vCount = Math.floor(m.positionsMm.length / 3);
    if (vCount === 0 || m.indices.length < 3) continue;
    for (let i = 0; i < vCount * 3; i++) positionsMm[posOff++] = m.positionsMm[i]!;
    for (let i = 0; i < m.indices.length; i++) indices[idxOff++] = m.indices[i]! + vOff;
    vOff += vCount;
  }
  return { positionsMm, indices };
}

function boundsCenterAndSize(product: ImportProduct): {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly w: number;
  readonly d: number;
  readonly h: number;
} | null {
  const b = product.geometry.bounds;
  if (b) {
    return {
      cx: (b.min.x + b.max.x) / 2,
      cy: (b.min.y + b.max.y) / 2,
      cz: (b.min.z + b.max.z) / 2,
      minX: b.min.x,
      minY: b.min.y,
      minZ: b.min.z,
      maxX: b.max.x,
      maxY: b.max.y,
      maxZ: b.max.z,
      w: Math.max(10, b.max.x - b.min.x),
      d: Math.max(10, b.max.y - b.min.y),
      h: Math.max(10, b.max.z - b.min.z),
    };
  }
  if (product.placement) {
    const o = product.placement.origin;
    return {
      cx: o.x,
      cy: o.y,
      cz: o.z,
      minX: o.x - 100,
      minY: o.y - 100,
      minZ: o.z - 100,
      maxX: o.x + 100,
      maxY: o.y + 100,
      maxZ: o.z + 100,
      w: 200,
      d: 200,
      h: 200,
    };
  }
  return null;
}

function deckSolidShape(rec: BridgeDeckSegmentRecord, elements: Elements): KindSolidShape | null {
  const spec = rec.bridgeDeck;
  if (spec.mesh && spec.mesh.indices.length >= 3) {
    return {
      form: "mesh",
      positionsMm: spec.mesh.positionsMm,
      indices: spec.mesh.indices,
      category: "structure",
      role: "architecture",
    };
  }
  if (spec.alignmentId && spec.profileStations && spec.profileStations.length >= 2) {
    const alignRec = decodeBridgeAlignment(elements[spec.alignmentId]);
    if (alignRec) {
      const swept = sweepSectionAlongAlignment(alignRec.alignmentSpec, spec.profileStations, {
        stepMm: spec.stepMm ?? 2500,
      });
      if (swept && swept.indices.length >= 3) {
        return {
          form: "mesh",
          positionsMm: swept.positionsMm,
          indices: swept.indices,
          category: "structure",
          role: "architecture",
        };
      }
    }
  }
  if (spec.boundsMm) {
    const b = spec.boundsMm;
    return {
      form: "prism",
      outline: [
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
      ],
      z0: b.minZ,
      z1: Math.max(b.minZ + 50, b.maxZ),
      category: "structure",
      role: "architecture",
    };
  }
  return null;
}

function substructureSolidShape(rec: BridgeSubstructureRecord): KindSolidShape | null {
  const s = rec.bridgeSubstructure;
  if (s.mesh && s.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: s.mesh.positionsMm, indices: s.mesh.indices, category: "structure", role: "architecture" };
  }
  if (s.baseOutlineMm && s.baseOutlineMm.length >= 3) {
    const topZ = Math.max(s.baseZMm + 50, s.topZMm);
    if (s.topOutlineMm && s.topOutlineMm.length >= 3) {
      const loft = tessellateSectionedSolid([
        {
          frame: { origin: { x: 0, y: 0, z: s.baseZMm }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
          outer: s.baseOutlineMm,
        },
        {
          frame: { origin: { x: 0, y: 0, z: topZ }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
          outer: s.topOutlineMm,
        },
      ]);
      if (loft && loft.indices.length >= 3) {
        return { form: "mesh", positionsMm: loft.positionsMm, indices: loft.indices, category: "structure", role: "architecture" };
      }
    }
    return {
      form: "prism",
      outline: s.baseOutlineMm,
      z0: s.baseZMm,
      z1: topZ,
      category: "structure",
      role: "architecture",
    };
  }
  return null;
}

function pileSolidShape(rec: BridgePileRecord): KindSolidShape {
  const p = rec.bridgePile;
  if (p.mesh && p.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: p.mesh.positionsMm, indices: p.mesh.indices, category: "structure", role: "architecture" };
  }
  const toeZ = p.actualToeElevationMm ?? p.designToeElevationMm;
  const dx = p.toeOffsetMm?.x ?? 0;
  const dy = p.toeOffsetMm?.y ?? 0;
  return {
    form: "swept_disk",
    paths: [
      {
        radiusMm: p.diameterMm / 2,
        pointsMm: [
          { x: p.xMm, y: p.yMm, z: p.cutOffElevationMm },
          { x: p.xMm + dx, y: p.yMm + dy, z: toeZ },
        ],
      },
    ],
    radialSegments: 16,
    category: "structure",
    role: "architecture",
  };
}

function bearingSolidShape(rec: BridgeBearingRecord): KindSolidShape {
  const b = rec.bridgeBearing;
  if (b.mesh && b.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: b.mesh.positionsMm, indices: b.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = Math.max(50, b.widthMm / 2);
  const hl = Math.max(50, b.lengthMm / 2);
  return {
    form: "prism",
    outline: [
      { x: b.xMm - hw, y: b.yMm - hl },
      { x: b.xMm + hw, y: b.yMm - hl },
      { x: b.xMm + hw, y: b.yMm + hl },
      { x: b.xMm - hw, y: b.yMm + hl },
    ],
    z0: b.seatingElevationMm,
    z1: b.seatingElevationMm + Math.max(50, b.heightMm),
    category: "structure",
    role: "equipment",
  };
}

function tendonSolidShape(rec: BridgeTendonRecord): KindSolidShape | null {
  const t = rec.bridgeTendon;
  if (t.paths.length > 0) {
    return {
      form: "swept_disk",
      paths: t.paths,
      radialSegments: 10,
      category: "structure",
      role: "mep",
    };
  }
  if (t.mesh && t.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: t.mesh.positionsMm, indices: t.mesh.indices, category: "structure", role: "mep" };
  }
  return null;
}

function accessorySolidShape(rec: BridgeAccessoryRecord, detail?: "coarse" | "medium" | "fine", whole?: boolean): KindSolidShape {
  const a = rec.bridgeAccessory;
  const maxDim = Math.max(a.widthMm, a.depthMm, a.heightMm);
  const simplifyFastener =
    !whole && detail === "medium" && a.category === "fastener" && maxDim < 250 && (a.mesh?.indices.length ?? 0) > 72;
  if (!simplifyFastener && a.mesh && a.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: a.mesh.positionsMm, indices: a.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = Math.max(25, a.widthMm / 2);
  const hd = Math.max(25, a.depthMm / 2);
  return {
    form: "prism",
    outline: [
      { x: a.xMm - hw, y: a.yMm - hd },
      { x: a.xMm + hw, y: a.yMm - hd },
      { x: a.xMm + hw, y: a.yMm + hd },
      { x: a.xMm - hw, y: a.yMm + hd },
    ],
    z0: a.zMm - Math.max(25, a.heightMm / 2),
    z1: a.zMm + Math.max(25, a.heightMm / 2),
    category: "structure",
    role: "equipment",
  };
}

function byKindClass(kind: string, classId: string) {
  return { elementKinds: [kind], where: [{ path: "classId", op: "equals" as const, value: classId }] };
}

export const BRIDGE_CLASSES: readonly PackClass[] = [
  { id: BRIDGE_CLASS.alignment, label: "Bridge alignment", discipline: "civil", ifc: { entity: "IfcAlignment" }, recognize: byKindClass(BRIDGE_KIND.alignment, BRIDGE_CLASS.alignment), description: "3D bridge/corridor alignment with clothoids, vertical parabolic profile, and cant" },
  { id: BRIDGE_CLASS.deckSegment, label: "Bridge deck segment", discipline: "structure", ifc: { entity: "IfcBeam", predefinedType: "GIRDER_SEGMENT" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.deckSegment), description: "Parametric or imported bridge superstructure deck, box girder, or composite girder segment" },
  { id: BRIDGE_CLASS.substructure, label: "Bridge substructure", discipline: "structure", ifc: { entity: "IfcColumn", predefinedType: "PIERSTEM" }, recognize: byKindClass(BRIDGE_KIND.substructure, BRIDGE_CLASS.substructure), description: "Bridge pier stem, pier cap, abutment, wingwall, pile cap, or bearing plinth" },
  { id: BRIDGE_CLASS.pile, label: "Bridge pile", discipline: "structure", ifc: { entity: "IfcPile" }, recognize: byKindClass(BRIDGE_KIND.pile, BRIDGE_CLASS.pile), description: "Deep foundation bored/driven pile or caisson with cut-off, design toe, and as-built toe elevations" },
  { id: BRIDGE_CLASS.bearing, label: "Bridge bearing", discipline: "structure", ifc: { entity: "IfcBearing" }, recognize: byKindClass(BRIDGE_KIND.bearing, BRIDGE_CLASS.bearing), description: "Structural bridge bearing with movement DOFs, seating elevation, and temperature preset" },
  { id: BRIDGE_CLASS.tendon, label: "Prestressing tendon", discipline: "structure", ifc: { entity: "IfcTendon" }, recognize: byKindClass(BRIDGE_KIND.tendon, BRIDGE_CLASS.tendon), description: "3D draped post-tensioning / prestressing tendon or duct" },
  { id: BRIDGE_CLASS.accessory, label: "Bridge accessory", discipline: "structure", ifc: { entity: "IfcDiscreteAccessory" }, recognize: byKindClass(BRIDGE_KIND.accessory, BRIDGE_CLASS.accessory), description: "Expansion joints, brackets, anchor plates, and bridge mechanical accessories" },
  { id: BRIDGE_CLASS.geotechStratum, label: "Geotechnical stratum", discipline: "civil", ifc: { entity: "IfcGeotechnicalStratum" }, recognize: byKindClass(BRIDGE_KIND.geotechStratum, BRIDGE_CLASS.geotechStratum), description: "Soil or rockhead geotechnical stratum mesh" },
  // Additional IFC 4.3 bridge infrastructure classes for full corpus coverage:
  { id: BRIDGE_CLASS.pavement, label: "Bridge pavement", discipline: "civil", ifc: { entity: "IfcPavement" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.pavement), description: "Bridge carriageway pavement layer" },
  { id: BRIDGE_CLASS.course, label: "Bridge surfacing course", discipline: "civil", ifc: { entity: "IfcCourse" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.course), description: "Surfacing, waterproofing, or ballast course layer" },
  { id: BRIDGE_CLASS.kerb, label: "Bridge kerb", discipline: "civil", ifc: { entity: "IfcKerb" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.kerb), description: "Bridge edge kerb or upstand" },
  { id: BRIDGE_CLASS.covering, label: "Bridge covering", discipline: "structure", ifc: { entity: "IfcCovering" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.covering), description: "Waterproofing membrane, cladding, or protective deck covering" },
  { id: BRIDGE_CLASS.member, label: "Bridge structural member", discipline: "structure", ifc: { entity: "IfcMember" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.member), description: "Bracing, diaphragm, stiffener, or secondary bridge member" },
  { id: BRIDGE_CLASS.fastener, label: "Bridge mechanical fastener", discipline: "structure", ifc: { entity: "IfcMechanicalFastener" }, recognize: byKindClass(BRIDGE_KIND.accessory, BRIDGE_CLASS.fastener), description: "Shear connectors, anchor bolts, dowels, and splice fasteners" },
  { id: BRIDGE_CLASS.railing, label: "Bridge parapet / railing", discipline: "structure", ifc: { entity: "IfcRailing" }, recognize: byKindClass(BRIDGE_KIND.accessory, BRIDGE_CLASS.railing), description: "Bridge parapet, guardrail, or crash barrier" },
  { id: BRIDGE_CLASS.sign, label: "Bridge signage", discipline: "civil", ifc: { entity: "IfcSign" }, recognize: byKindClass(BRIDGE_KIND.accessory, BRIDGE_CLASS.sign), description: "Bridge highway/railway gantry or wayside signage" },
  { id: BRIDGE_CLASS.earthworks, label: "Bridge earthworks", discipline: "civil", ifc: { entity: "IfcEarthworksFill" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.earthworks), description: "Approach embankment, abutment backfill, or subgrade fill" },
  { id: BRIDGE_CLASS.builtElement, label: "Bridge built element", discipline: "structure", ifc: { entity: "IfcBuiltElement" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.builtElement), description: "Generic IFC 4.3 bridge built element" },
  { id: BRIDGE_CLASS.assembly, label: "Bridge assembly", discipline: "structure", ifc: { entity: "IfcElementAssembly" }, recognize: byKindClass(BRIDGE_KIND.deckSegment, BRIDGE_CLASS.assembly), description: "Precast girder, pier, abutment, or bridge deck assembly" },
];

export const BRIDGE_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: BRIDGE_KIND.alignment,
    label: "Bridge alignment",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeAlignment(el);
      const first = r?.alignmentSpec.horizontal[0]?.startPoint;
      return first ? { x: first.x, y: first.y } : { x: 0, y: 0 };
    },
    planGraphics: (el) => {
      const r = decodeBridgeAlignment(el);
      if (!r) return null;
      const len = alignment3dLengthMm(r.alignmentSpec);
      const step = Math.max(2000, Math.round(len / 40));
      const frames = sampleAlignment3d(r.alignmentSpec, step);
      const pts = frames.map((f) => ({ x: f.origin.x, y: f.origin.y }));
      if (pts.length < 2) return null;
      const g: PlanGraphic[] = [{ form: "polyline", points: pts, closed: false, pen: "medium", dash: "center" }];
      return g;
    },
  },
  {
    kind: BRIDGE_KIND.deckSegment,
    label: "Bridge deck segment",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeDeckSegment(el);
      const b = r?.bridgeDeck.boundsMm;
      return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      const r = decodeBridgeDeckSegment(el);
      return r ? deckSolidShape(r, ctx.elements) : null;
    },
  },
  {
    kind: BRIDGE_KIND.substructure,
    label: "Bridge substructure",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeSubstructure(el);
      const pts = r?.bridgeSubstructure.baseOutlineMm;
      if (pts && pts.length > 0) {
        const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        return { x, y };
      }
      return { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeBridgeSubstructure(el);
      return r ? substructureSolidShape(r) : null;
    },
  },
  {
    kind: BRIDGE_KIND.pile,
    label: "Bridge pile",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgePile(el);
      return r ? { x: r.bridgePile.xMm, y: r.bridgePile.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeBridgePile(el);
      return r ? pileSolidShape(r) : null;
    },
    tagText: (el) => decodeBridgePile(el)?.bridgePile.mark ?? null,
  },
  {
    kind: BRIDGE_KIND.bearing,
    label: "Bridge bearing",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeBearing(el);
      return r ? { x: r.bridgeBearing.xMm, y: r.bridgeBearing.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeBridgeBearing(el);
      return r ? bearingSolidShape(r) : null;
    },
    tagText: (el) => decodeBridgeBearing(el)?.bridgeBearing.mark ?? null,
  },
  {
    kind: BRIDGE_KIND.tendon,
    label: "Prestressing tendon",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeTendon(el);
      const p = r?.bridgeTendon.paths[0]?.pointsMm[0];
      return p ? { x: p.x, y: p.y } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      if (ctx.detail === "coarse" && !ctx.whole) return null;
      const r = decodeBridgeTendon(el);
      return r ? tendonSolidShape(r) : null;
    },
    tagText: (el) => decodeBridgeTendon(el)?.bridgeTendon.mark ?? null,
  },
  {
    kind: BRIDGE_KIND.accessory,
    label: "Bridge accessory",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeBridgeAccessory(el);
      return r ? { x: r.bridgeAccessory.xMm, y: r.bridgeAccessory.yMm } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      const r = decodeBridgeAccessory(el);
      if (!r) return null;
      if (ctx.detail === "coarse" && !ctx.whole && (r.bridgeAccessory.category === "fastener" || r.bridgeAccessory.category === "sign")) return null;
      return accessorySolidShape(r, ctx.detail, ctx.whole);
    },
  },
  {
    kind: BRIDGE_KIND.geotechStratum,
    label: "Geotechnical stratum",
    viewCategory: "structure",
    nature: "physical",
    anchor: () => ({ x: 0, y: 0 }),
    solid: (el) => {
      const r = decodeBridgeGeotechStratum(el);
      const m = r?.bridgeStratum.mesh;
      return m && m.indices.length >= 3
        ? { form: "mesh", positionsMm: m.positionsMm, indices: m.indices, category: "structure", role: "architecture" }
        : null;
    },
  },
];

export const BRIDGE_CLASS_SOLIDS: readonly ClassSolidsRow[] = [
  {
    classId: BRIDGE_CLASS.deckSegment,
    label: "Bridge deck segment",
    solids: (el, ctx) => {
      const r = decodeBridgeDeckSegment(el);
      const s = r ? deckSolidShape(r, ctx.elements) : null;
      return s ? [{ shape: s, look: "solid" }] as readonly ClassSolidPart[] : null;
    },
  },
];

// ---------------------------------------------------------------------------
// IFC 4.3 Import Rules (unlocking Piles, Bearings, Tendons, Deck/Girder Meshes,
// Surfacing/Courses/Kerbs/Coverings, Fasteners/Accessories/Railings, Geotech)
// ---------------------------------------------------------------------------

type SpatialLevels = readonly { readonly sourceId: string; readonly facilityKind?: string }[];
const bridgeLevels = new WeakMap<SpatialLevels, ReadonlySet<string>>();

/** Only a declined product in its own bridge container can become a bridge component. */
function belongsToBridge(product: ImportProduct, source: { readonly storeys: SpatialLevels }): boolean {
  if (product.storeyId === null) return false;
  let ids = bridgeLevels.get(source.storeys);
  if (!ids) {
    ids = new Set(source.storeys.filter((s) => s.facilityKind === "IFCBRIDGE" || s.facilityKind === "IFCBRIDGEPART").map((s) => s.sourceId));
    bridgeLevels.set(source.storeys, ids);
  }
  return ids.has(product.storeyId);
}

/** Keep open surfaces visible without inferring a concrete quantity. */
function importedVolumeM3(mesh: BridgeStoredMesh | undefined): number | undefined {
  return mesh && closedTriangleMeshVolumeM3(mesh.positionsMm, mesh.indices);
}

/**
 * The authored bridge.volume_m3 is concrete, in cubic metres. A composite
 * girder's whole solid includes steel too. Only carry the subtotal when the
 * source geometry supports it. Never use a bounding box as volume evidence.
 */
function bridgeConcreteVolumeM3(product: ImportProduct, mesh: BridgeStoredMesh | undefined): number | undefined {
  const { extrusions, sweptDisks, unread } = product.geometry;
  if (product.openings || (unread && unread !== MESH_GEOMETRY)) return undefined;
  // Neither volume calculation covers a mixture of solid types.
  if (sweptDisks?.length || (mesh && extrusions.length)) return undefined;
  const calculated = importedVolumeM3(mesh);
  const authored = product.properties.MutinyBIM_Parameters?.[BRIDGE_PARAM.volumeM3];
  if (typeof authored !== "number" || !Number.isFinite(authored) || authored <= 0) return calculated;
  if (mesh) return calculated !== undefined && authored <= calculated ? authored : calculated;

  // Straight, prismatic abutments are exported as extrusions, not meshes.
  const prism = extrusions[0];
  if (extrusions.length !== 1 || !prism || prism.outerBound || prism.circle || prism.topCuts?.length || prism.holes?.length) return undefined;
  if (prism.base.length < 3 || prism.base.some((pt) => pt.z !== prism.base[0]!.z)) return undefined;
  const gross = polygonAreaAndCentroid(prism.base).areaMm2 * Math.abs(prism.along.z) / 1e9;
  if (!Number.isFinite(gross)) return undefined;
  // placeSubstructure publishes the prism volume to 0.001 m³. Only accept
  // an upward rounding when the subtotal exactly matches that published value.
  const roundedPier = product.entity === "IfcColumn" && product.predefinedType === "PIERSTEM" &&
    authored === Math.round(gross * 1000) / 1000;
  return authored <= gross || roundedPier ? authored : undefined;
}

function importedElement(record: object, product: ImportProduct, ctx: ImportRuleContext, level: Level): BimElement {
  return { ...record, partition: ctx.partition(level), provenance: ctx.provenance(product) } as BimElement;
}

// Neither a placement nor points recovered from a rejected shell establish a body.
function missingBodyReason(product: ImportProduct, mesh: BridgeStoredMesh | undefined): string | null {
  const { bounds, unread, extrusions, sweptDisks } = product.geometry;
  if (mesh || extrusions.length || sweptDisks?.length) return null;
  return unread ?? (bounds ? null : "it has no readable geometry or bounds");
}

// A bearing can retain its complete mesh, but never infer its dimensions
// from one part of a mixed or cut body.
function incompleteBearingReason(product: ImportProduct, mesh: BridgeStoredMesh | undefined): string | null {
  const { unread, extrusions, sweptDisks = [] } = product.geometry;
  if (unread && unread !== MESH_GEOMETRY) return unread;
  if (product.openings || !sweptDisks.every(isSolidSweptDisk) ||
      extrusions.some(e => e.outerBound || e.holes?.length || e.topCuts?.length)) {
    return "the support has a bore, opening or cut that would be lost";
  }
  if (sweptDisks.length + extrusions.length + Number(!!mesh) > 1) return "the support has multiple bodies";
  return missingBodyReason(product, mesh);
}

function makeMeshDeckImportRule(
  classId: string,
  label: string,
  fallbackForEntities?: readonly string[],
): ImportRuleDef {
  return {
    id: classId,
    label,
    forKinds: [BRIDGE_KIND.deckSegment],
    ...(fallbackForEntities
      ? {
          fallbackForEntities,
          canFallback: (product, _reason, source) => belongsToBridge(product, source),
        }
      : {}),
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const reason = missingBodyReason(product, mesh);
      if (reason) return { ok: false, reason };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const volumeM3 = bridgeConcreteVolumeM3(product, mesh);
      const rec: BridgeDeckSegmentRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.deckSegment,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: fallbackForEntities?.includes(product.entity) ? classId : ctx.cls.id,
        values: {
          ...(volumeM3 !== undefined ? { [BRIDGE_PARAM.volumeM3]: Math.round(volumeM3 * 1000) / 1000 } : {}),
        },
        bridgeDeck: {
          name: product.name ?? product.entity,
          sourceIfcEntity: product.entity,
          ...(mesh ? { mesh } : {}),
          ...(box
            ? {
                boundsMm: {
                  minX: box.minX,
                  minY: box.minY,
                  minZ: box.minZ,
                  maxX: box.maxX,
                  maxY: box.maxY,
                  maxZ: box.maxZ,
                },
                soffitElevationMm: box.minZ,
              }
            : {}),
          ...(volumeM3 !== undefined ? { volumeM3 } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

function makeAccessoryImportRule(classId: string, category: BridgeAccessorySpec["category"]): ImportRuleDef {
  return {
    id: classId,
    label: classId,
    forKinds: [BRIDGE_KIND.accessory],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const inferredCategory: BridgeAccessorySpec["category"] =
        product.entity === "IfcMechanicalFastener"
          ? "fastener"
          : product.entity === "IfcRailing"
            ? "parapet"
            : product.entity === "IfcSign"
              ? "sign"
              : category;
      const rec: BridgeAccessoryRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.accessory,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: ctx.cls.id ?? classId,
        values: {},
        bridgeAccessory: {
          name: product.name ?? product.entity,
          category: inferredCategory,
          sourceIfcEntity: product.entity,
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

export const BRIDGE_IFC_IMPORT_RULES: readonly ImportRuleDef[] = [
  {
    id: BRIDGE_CLASS.alignment,
    label: "Bridge alignments",
    forKinds: [BRIDGE_KIND.alignment],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      if (!product.alignment || product.alignment.horizontal.length === 0) {
        return { ok: false, reason: "it has no readable horizontal alignment segments" };
      }
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const id = asElementId(ctx.idFor(product.sourceId));
      const spec: Alignment3dSpec = {
        ...product.alignment,
        id,
        name: product.name ?? product.alignment.name ?? "Alignment",
      };
      const rec: BridgeAlignmentRecord = {
        id,
        kind: BRIDGE_KIND.alignment,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.alignment,
        values: {},
        alignmentSpec: spec,
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: BRIDGE_CLASS.pile,
    label: "Bridge piles",
    forKinds: [BRIDGE_KIND.pile],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const cylinder = !product.openings && solidCylinder(product.geometry);
      if (!cylinder) return { ok: false, reason: product.geometry.unread ?? "the pile is not a single solid cylinder" };
      const { start, end, diameter } = cylinder;
      const [head, toe] = start.z < end.z ? [end, start] : [start, end];
      const pt = (product.predefinedType ?? "BORED").toLowerCase();
      const pileType: BridgePileSpec["pileType"] =
        pt === "driven" ? "driven" : pt === "cohesion" || pt === "friction" ? "cfa" : "bored";
      const spec: BridgePileSpec = {
        mark: product.tag ?? product.name ?? product.sourceId,
        pileType,
        xMm: head.x,
        yMm: head.y,
        cutOffElevationMm: head.z,
        designToeElevationMm: toe.z,
        toeOffsetMm: { x: toe.x - head.x, y: toe.y - head.y },
        diameterMm: diameter,
      };
      const issue = pileElevationIssue(spec);
      if (issue) return { ok: false, reason: issue };
      const rec: BridgePileRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.pile,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.pile,
        values: {
          [BRIDGE_PARAM.pileDiameterMm]: spec.diameterMm,
          [BRIDGE_PARAM.pileCutOffMm]: spec.cutOffElevationMm,
          [BRIDGE_PARAM.pileDesignToeMm]: spec.designToeElevationMm,
          [BRIDGE_PARAM.volumeM3]: computePileVolumeM3(spec),
        },
        bridgePile: spec,
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: BRIDGE_CLASS.bearing,
    label: "Bridge bearings",
    forKinds: [BRIDGE_KIND.bearing],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = product.geometry.bounds && boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: product.geometry.unread ?? "it has no readable body bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const reason = incompleteBearingReason(product, mesh);
      if (reason) return { ok: false, reason };
      const pt = (product.predefinedType ?? "POT").toLowerCase();
      const bearingType: BridgeBearingType =
        pt === "elastomeric" || pt === "spherical" || pt === "rocker" || pt === "roller" || pt === "guide" || pt === "cylindrical" || pt === "disk"
          ? pt
          : "pot";
      const params = product.properties.MutinyBIM_Parameters;
      const dof = params?.[BRIDGE_PARAM.bearingDof] ?? "fixed";
      const presetOffsetMm = params?.[BRIDGE_PARAM.bearingPresetMm];
      const designLoadKn = params?.[BRIDGE_PARAM.bearingLoadKn];
      const maxMovementMm = params?.[BRIDGE_PARAM.bearingMaxMovementMm];
      if (dof !== "fixed" && dof !== "free" && dof !== "longitudinal_guided" && dof !== "transverse_guided") {
        return { ok: false, reason: "the bearing movement setting is unknown" };
      }
      if ((presetOffsetMm !== undefined && (typeof presetOffsetMm !== "number" || !Number.isFinite(presetOffsetMm))) ||
          (designLoadKn !== undefined && (typeof designLoadKn !== "number" || !Number.isFinite(designLoadKn) || designLoadKn <= 0)) ||
          (maxMovementMm !== undefined && (typeof maxMovementMm !== "number" || !Number.isFinite(maxMovementMm) || maxMovementMm <= 0))) {
        return { ok: false, reason: "the bearing preset, load or movement limit is invalid" };
      }
      const rec: BridgeBearingRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.bearing,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.bearing,
        values: {
          [BRIDGE_PARAM.bearingType]: bearingType,
          [BRIDGE_PARAM.bearingDof]: dof,
          ...(presetOffsetMm !== undefined ? { [BRIDGE_PARAM.bearingPresetMm]: presetOffsetMm } : {}),
          ...(designLoadKn !== undefined ? { [BRIDGE_PARAM.bearingLoadKn]: designLoadKn } : {}),
          ...(maxMovementMm !== undefined ? { [BRIDGE_PARAM.bearingMaxMovementMm]: maxMovementMm } : {}),
          [BRIDGE_PARAM.bearingSeatingMm]: box.minZ,
        },
        bridgeBearing: {
          mark: product.tag ?? product.name ?? product.sourceId,
          bearingType,
          dof,
          ...(presetOffsetMm !== undefined ? { presetOffsetMm } : {}),
          ...(designLoadKn !== undefined ? { designLoadKn } : {}),
          ...(maxMovementMm !== undefined ? { maxMovementMm } : {}),
          xMm: box.cx,
          yMm: box.cy,
          seatingElevationMm: box.minZ,
          heightMm: box.h,
          widthMm: box.w,
          lengthMm: box.d,
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: BRIDGE_CLASS.tendon,
    label: "Prestressing tendons",
    forKinds: [BRIDGE_KIND.tendon],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const { sweptDisks: paths, unread, meshes, extrusions } = product.geometry;
      if (!paths?.length || !paths.every(isSolidSweptDisk) || product.openings || unread || meshes?.length || extrusions.length) {
        return { ok: false, reason: "it has no complete tendon path to measure" };
      }
      const attrs = product.properties.IfcTendon;
      const nominalDiameterMm = attrs?.NominalDiameter;
      const steelAreaMm2 = attrs?.CrossSectionArea;
      if (typeof nominalDiameterMm !== "number" || nominalDiameterMm <= 0 ||
          typeof steelAreaMm2 !== "number" || steelAreaMm2 <= 0) {
        return { ok: false, reason: "the tendon nominal diameter or steel area is unknown" };
      }
      const spec: BridgeTendonSpec = {
        mark: product.tag ?? product.name ?? product.sourceId,
        paths,
        nominalDiameterMm,
        steelAreaMm2,
        ...(typeof attrs?.SteelGrade === "string" ? { steelGrade: attrs.SteelGrade } : {}),
        ...(typeof attrs?.TensionForce === "number" ? { jackingForceKn: attrs.TensionForce / 1000 } : {}),
        ...(typeof attrs?.MinCurvatureRadius === "number" ? { minBendRadiusMm: attrs.MinCurvatureRadius } : {}),
      };
      const rec: BridgeTendonRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.tendon,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.tendon,
        values: {
          [BRIDGE_PARAM.tendonDiameterMm]: nominalDiameterMm,
          [BRIDGE_PARAM.tendonMassKg]: computeTendonSteelMassKg(spec),
        },
        bridgeTendon: spec,
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: BRIDGE_CLASS.geotechStratum,
    label: "Geotechnical strata",
    forKinds: [BRIDGE_KIND.geotechStratum],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = mergeImportMeshes(product.geometry.meshes);
      if (!mesh && product.geometry.unread !== MESH_GEOMETRY) {
        return { ok: false, reason: "it has no TIN or mesh geometry" };
      }
      const rec: BridgeGeotechStratumRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.geotechStratum,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.geotechStratum,
        values: {},
        bridgeStratum: {
          name: product.name ?? "Stratum",
          stratumKind: product.predefinedType === "WATER" ? "water" : product.predefinedType === "VOID" ? "void" : "solid",
          ...(product.geometry.bounds ? { topElevationMm: product.geometry.bounds.max.z } : {}),
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  makeMeshDeckImportRule(BRIDGE_CLASS.deckSegment, "Bridge deck segment", ["IfcBeam", "IfcSlab", "IfcWall", "IfcFooting"]),
  {
    id: BRIDGE_CLASS.substructure,
    label: "Bridge substructure",
    forKinds: [BRIDGE_KIND.substructure],
    fallbackForEntities: ["IfcColumn"],
    canFallback: (product, _reason, source) => belongsToBridge(product, source),
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      const mesh = mergeImportMeshes(product.geometry.meshes);
      const reason = missingBodyReason(product, mesh);
      if (reason) return { ok: false, reason };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const volumeM3 = bridgeConcreteVolumeM3(product, mesh);
      const rec: BridgeSubstructureRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: BRIDGE_KIND.substructure,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: BRIDGE_CLASS.substructure,
        values: {
          ...(volumeM3 !== undefined ? { [BRIDGE_PARAM.volumeM3]: Math.round(volumeM3 * 1000) / 1000 } : {}),
        },
        bridgeSubstructure: {
          name: product.name ?? product.entity,
          role: "pier",
          baseZMm: box?.minZ ?? 0,
          topZMm: box?.maxZ ?? 1000,
          ...(box
            ? {
                baseOutlineMm: [
                  { x: box.minX, y: box.minY },
                  { x: box.maxX, y: box.minY },
                  { x: box.maxX, y: box.maxY },
                  { x: box.minX, y: box.maxY },
                ],
              }
            : {}),
          ...(mesh ? { mesh } : {}),
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  makeMeshDeckImportRule(BRIDGE_CLASS.pavement, "IfcPavement"),
  makeMeshDeckImportRule(BRIDGE_CLASS.course, "IfcCourse"),
  makeMeshDeckImportRule(BRIDGE_CLASS.kerb, "IfcKerb"),
  makeMeshDeckImportRule(BRIDGE_CLASS.covering, "IfcCovering"),
  makeMeshDeckImportRule(BRIDGE_CLASS.member, "IfcMember"),
  makeMeshDeckImportRule(BRIDGE_CLASS.earthworks, "IfcEarthworksFill"),
  makeMeshDeckImportRule(BRIDGE_CLASS.builtElement, "IfcBuiltElement"),
  makeMeshDeckImportRule(BRIDGE_CLASS.assembly, "IfcElementAssembly"),
  makeAccessoryImportRule(BRIDGE_CLASS.accessory, "accessory"),
  makeAccessoryImportRule(BRIDGE_CLASS.fastener, "fastener"),
  makeAccessoryImportRule(BRIDGE_CLASS.railing, "parapet"),
  makeAccessoryImportRule(BRIDGE_CLASS.sign, "sign"),
];
