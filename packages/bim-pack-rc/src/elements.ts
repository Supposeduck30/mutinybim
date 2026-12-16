import { lengthText, asElementId, type ElementId, type KindSolidShape, type RunPoint, type Vec2 } from "@permitzip/bim-kernel";
import {
  isSolidSweptDisk,
  sampleSweptDiskCenterline,
  sweptDiskPathLengthMm,
  type BimElement,
  type ClassSolidPart,
  type ClassSolidsRow,
  type ElementKindItem,
  type IfcRelationRow,
  type ImportProduct,
  type ImportRuleContext,
  type ImportRuleDef,
  type PackClass,
  type PlanGraphic,
  type SectionGraphic,
  type SectionGraphicsContext,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import {
  buildConcreteStructureMesh,
  computeConcreteVolumeSummary,
  concreteStructurePlanOutline,
  regionTopZAt,
  type ConcreteRegion,
  type ConcreteStructureSpec,
  type RcConstructionJointSpec,
  type RcPenetrationSpec,
} from "./concrete";
import { RC_CLASS, RC_KIND, RC_PARAM } from "./ids";
import {
  computeBarMassKg,
  expandRebarSetBars,
  expandRebarSetPaths,
  REBAR_LAYERS,
  REBAR_SHAPE_CODES,
  summarizeRebarSet,
  type RebarLayer,
  type RebarSetSpec,
  type RebarShapeCode,
} from "./shapes";

type Elements = Readonly<Record<string, BimElement>>;

/** Stored record for an `rc.concrete_structure`. */
export interface ConcreteStructureRecord {
  readonly id: ElementId;
  readonly kind: typeof RC_KIND.concreteStructure;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.concreteStructure;
  readonly partition?: { readonly level: string; readonly discipline: string };
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcSpec: ConcreteStructureSpec;
}

/** Stored record for an `rc.construction_joint` (kicker / pour break). */
export interface ConstructionJointRecord {
  readonly id: ElementId;
  readonly kind: typeof RC_KIND.constructionJoint;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.constructionJoint;
  readonly partition?: { readonly level: string; readonly discipline: string };
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcJoint: RcConstructionJointSpec;
}

/** Stored record for an `rc.penetration` (spigot / pipe opening). */
export interface PenetrationRecord {
  readonly id: ElementId;
  readonly kind: typeof RC_KIND.penetration;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.penetration;
  readonly partition?: { readonly level: string; readonly discipline: string };
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcPenetration: RcPenetrationSpec;
}

/** Stored record for an `rc.rebar_set`. */
export interface RebarSetRecord {
  readonly id: ElementId;
  readonly kind: typeof RC_KIND.rebarSet;
  readonly version: number;
  readonly authoredRev: Readonly<Record<string, number>>;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.rebarSet;
  readonly partition?: { readonly level: string; readonly discipline: string };
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcRebar: RebarSetSpec;
  /** Optional explicit swept-disk paths preserved verbatim on external IFC imports (e.g. multi-bar Allplan groups). */
  readonly importedPaths?: readonly SweptDiskPath[];
}

export function isConcreteStructureRecord(el: BimElement | undefined): el is BimElement & ConcreteStructureRecord {
  const raw = el as unknown as Partial<ConcreteStructureRecord> | undefined;
  return Boolean(raw && raw.kind === RC_KIND.concreteStructure && typeof raw.rcSpec === "object" && raw.rcSpec !== null);
}

export function isConstructionJointRecord(el: BimElement | undefined): el is BimElement & ConstructionJointRecord {
  const raw = el as unknown as Partial<ConstructionJointRecord> | undefined;
  return Boolean(raw && raw.kind === RC_KIND.constructionJoint && typeof raw.rcJoint === "object" && raw.rcJoint !== null);
}

export function isPenetrationRecord(el: BimElement | undefined): el is BimElement & PenetrationRecord {
  const raw = el as unknown as Partial<PenetrationRecord> | undefined;
  return Boolean(raw && raw.kind === RC_KIND.penetration && typeof raw.rcPenetration === "object" && raw.rcPenetration !== null);
}

export function isRebarSetRecord(el: BimElement | undefined): el is BimElement & RebarSetRecord {
  const raw = el as unknown as Partial<RebarSetRecord> | undefined;
  return Boolean(raw && raw.kind === RC_KIND.rebarSet && typeof raw.rcRebar === "object" && raw.rcRebar !== null);
}

export function decodeConcreteStructure(el: BimElement | undefined): ConcreteStructureSpec | null {
  if (!isConcreteStructureRecord(el)) return null;
  const s = (el as unknown as ConcreteStructureRecord).rcSpec;
  if (!s || typeof s.name !== "string" || !Array.isArray(s.regions) || s.regions.length === 0) return null;
  return s;
}

export function decodeConstructionJoint(el: BimElement | undefined): RcConstructionJointSpec | null {
  if (!isConstructionJointRecord(el)) return null;
  const j = (el as unknown as ConstructionJointRecord).rcJoint;
  if (!j || typeof j.hostId !== "string" || !Number.isFinite(j.elevationMm)) return null;
  return j;
}

export function decodePenetration(el: BimElement | undefined): RcPenetrationSpec | null {
  if (!isPenetrationRecord(el)) return null;
  const p = (el as unknown as PenetrationRecord).rcPenetration;
  if (!p || typeof p.hostId !== "string" || typeof p.regionId !== "string") return null;
  return p;
}

export function decodeRebarSet(el: BimElement | undefined): { readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] } | null {
  if (!isRebarSetRecord(el)) return null;
  const rec = el as unknown as RebarSetRecord;
  const r = rec.rcRebar;
  if (!r || typeof r.barMark !== "string" || !(r.diameterMm > 0)) return null;
  return { spec: r, ...(rec.importedPaths ? { importedPaths: rec.importedPaths } : {}) };
}

/** Resolve all penetrations hosted on a concrete structure id. */
export function penetrationsForHost(elements: Elements, hostId: string): RcPenetrationSpec[] {
  const out: RcPenetrationSpec[] = [];
  for (const el of Object.values(elements)) {
    const pen = decodePenetration(el);
    if (pen && pen.hostId === hostId) out.push(pen);
  }
  return out;
}

/** Resolve all construction joints hosted on a concrete structure id. */
export function constructionJointsForHost(elements: Elements, hostId: string): RcConstructionJointSpec[] {
  const out: RcConstructionJointSpec[] = [];
  for (const el of Object.values(elements)) {
    const j = decodeConstructionJoint(el);
    if (j && j.hostId === hostId) out.push(j);
  }
  return out;
}

/** Resolve all rebar sets hosted on a concrete structure id (or all sets when hostId is omitted). */
export function rebarSetsInModel(elements: Elements, hostId?: string): Array<{ readonly id: ElementId; readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }> {
  const out: Array<{ readonly id: ElementId; readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }> = [];
  for (const el of Object.values(elements)) {
    const dec = decodeRebarSet(el);
    if (!dec) continue;
    if (hostId !== undefined && dec.spec.hostId !== hostId) continue;
    out.push({ id: el.id, spec: dec.spec, ...(dec.importedPaths ? { importedPaths: dec.importedPaths } : {}) });
  }
  return out;
}

/** Paths for a rebar record: preserves verbatim imported IFC paths when present, otherwise expands parametric spec. */
export function rebarPathsOf(record: { readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }): readonly SweptDiskPath[] {
  if (record.importedPaths && record.importedPaths.length > 0) return record.importedPaths;
  return expandRebarSetPaths(record.spec);
}

/** Create a canonical stored `ConcreteStructureRecord`. */
export function concreteStructureRecord(
  spec: ConcreteStructureSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  const vol = computeConcreteVolumeSummary(spec);
  return {
    id: asElementId(spec.id),
    kind: RC_KIND.concreteStructure,
    version,
    authoredRev: {},
    levelId: spec.levelId,
    classId: RC_CLASS.concreteStructure,
    partition: { level: levelName, discipline: "structure" },
    values: {
      name: spec.name,
      [RC_PARAM.concreteGrade]: spec.concreteGrade,
      [RC_PARAM.nominalCoverMm]: spec.nominalCoverMm,
      [RC_PARAM.translucent]: Boolean(spec.translucent),
      gross_volume_m3: Math.round(vol.grossVolumeM3 * 1000) / 1000,
    },
    rcSpec: spec,
  } as unknown as BimElement;
}

/** Create a canonical stored `ConstructionJointRecord`. */
export function constructionJointRecord(
  joint: RcConstructionJointSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  const kickerMm = joint.elevationMm - joint.baseSlabTopZMm;
  return {
    id: asElementId(joint.id),
    kind: RC_KIND.constructionJoint,
    version,
    authoredRev: {},
    levelId: joint.levelId,
    classId: RC_CLASS.constructionJoint,
    partition: { level: levelName, discipline: "structure" },
    values: {
      label: joint.label,
      host_id: joint.hostId,
      elevation_mm: joint.elevationMm,
      [RC_PARAM.kickerHeightMm]: kickerMm,
    },
    rcJoint: joint,
  } as unknown as BimElement;
}

/** Create a canonical stored `PenetrationRecord`. */
export function penetrationRecord(
  pen: RcPenetrationSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  return {
    id: asElementId(pen.id),
    kind: RC_KIND.penetration,
    version,
    authoredRev: {},
    levelId: pen.levelId,
    classId: RC_CLASS.penetration,
    partition: { level: levelName, discipline: "structure" },
    values: {
      name: pen.name,
      host_id: pen.hostId,
      region_id: pen.regionId,
      shape: pen.shape,
      ...(pen.diameterMm !== undefined ? { diameter_mm: pen.diameterMm } : {}),
      ...(pen.widthMm !== undefined ? { width_mm: pen.widthMm } : {}),
      ...(pen.heightMm !== undefined ? { height_mm: pen.heightMm } : {}),
    },
    rcPenetration: pen,
  } as unknown as BimElement;
}

/** Create a canonical stored `RebarSetRecord`. */
export function rebarSetRecord(
  spec: RebarSetSpec,
  levelName = "L1",
  version = 1,
  importedPaths?: readonly SweptDiskPath[],
): BimElement {
  let barCount: number;
  let cutLengthMm: number;
  let totalMassKg: number;
  if (importedPaths && importedPaths.length > 0) {
    barCount = importedPaths.length;
    const totalLen = importedPaths.reduce((sum, p) => sum + sweptDiskPathLengthMm(p), 0);
    cutLengthMm = Math.round(totalLen / barCount);
    totalMassKg = importedPaths.reduce((sum, p) => sum + computeBarMassKg(p.radiusMm * 2, sweptDiskPathLengthMm(p)), 0);
  } else {
    const s = summarizeRebarSet(spec);
    barCount = s.barCount;
    cutLengthMm = Math.round(s.meanCutLengthMm);
    totalMassKg = s.totalMassKg;
  }
  return {
    id: asElementId(spec.id),
    kind: RC_KIND.rebarSet,
    version,
    authoredRev: {},
    levelId: spec.levelId,
    classId: RC_CLASS.rebarSet,
    partition: { level: levelName, discipline: "structure" },
    values: {
      mark: spec.barMark,
      [RC_PARAM.barMark]: spec.barMark,
      [RC_PARAM.shapeCode]: spec.shapeCode,
      [RC_PARAM.diameterMm]: spec.diameterMm,
      [RC_PARAM.steelGrade]: spec.steelGrade,
      [RC_PARAM.barSurface]: spec.barSurface,
      [RC_PARAM.cutLengthMm]: cutLengthMm,
      [RC_PARAM.barCount]: barCount,
      [RC_PARAM.spacingMm]: spec.spacingMm,
      [RC_PARAM.layer]: spec.layer,
      [RC_PARAM.totalMassKg]: Math.round(totalMassKg * 1000) / 1000,
    },
    rcRebar: spec,
    ...(importedPaths && importedPaths.length > 0 ? { importedPaths } : {}),
  } as unknown as BimElement;
}

function projectToSection(pt: RunPoint, ctx: SectionGraphicsContext): { readonly u: number; readonly z: number; readonly depth: number } {
  const dx = pt.x - ctx.cutStart.x;
  const dy = pt.y - ctx.cutStart.y;
  return {
    u: dx * ctx.axis.x + dy * ctx.axis.y,
    z: pt.z,
    depth: dx * ctx.look.x + dy * ctx.look.y,
  };
}

function concreteAnchor(el: BimElement): Vec2 | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const outline = concreteStructurePlanOutline(spec);
  if (!outline || outline.length < 4) return null;
  return { x: (outline[0]!.x + outline[2]!.x) / 2, y: (outline[0]!.y + outline[2]!.y) / 2 };
}

function concretePlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const out: PlanGraphic[] = [];
  for (const r of spec.regions) {
    const pts: Vec2[] = [
      { x: r.minXMm, y: r.minYMm },
      { x: r.maxXMm, y: r.minYMm },
      { x: r.maxXMm, y: r.maxYMm },
      { x: r.minXMm, y: r.maxYMm },
    ];
    const isWall = r.role === "back_wall" || r.role === "wingwall" || r.role === "culvert_wall";
    out.push({
      form: "polyline",
      points: pts,
      closed: true,
      pen: isWall ? "cut" : "medium",
      ...(r.role === "cutoff_toe" ? { dash: "dashed" } : {}),
    });
  }
  return out;
}

function concreteSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const out: SectionGraphic[] = [];
  for (const r of spec.regions) {
    const corners: RunPoint[] = [
      { x: r.minXMm, y: r.minYMm, z: r.baseZMm },
      { x: r.maxXMm, y: r.minYMm, z: r.baseZMm },
      { x: r.maxXMm, y: r.maxYMm, z: r.baseZMm },
      { x: r.minXMm, y: r.maxYMm, z: r.baseZMm },
    ];
    const proj = corners.map((c) => projectToSection(c, ctx));
    const minDepth = Math.min(...proj.map((p) => p.depth));
    const maxDepth = Math.max(...proj.map((p) => p.depth));
    if (maxDepth < -50 || minDepth > ctx.depthMm + 50) continue;

    // Build section profile polygon along cut u-axis, respecting topSlope accurately!
    const topCorners: RunPoint[] = [
      { x: r.minXMm, y: r.minYMm, z: regionTopZAt(r, r.minXMm, r.minYMm) },
      { x: r.maxXMm, y: r.minYMm, z: regionTopZAt(r, r.maxXMm, r.minYMm) },
      { x: r.maxXMm, y: r.maxYMm, z: regionTopZAt(r, r.maxXMm, r.maxYMm) },
      { x: r.minXMm, y: r.maxYMm, z: regionTopZAt(r, r.minXMm, r.maxYMm) },
    ];
    const projTop = topCorners.map((c) => projectToSection(c, ctx));
    const minU = Math.min(...proj.map((p) => p.u));
    const maxU = Math.max(...proj.map((p) => p.u));
    // Find max top z at minU and at maxU for crisp sloped elevation/section outline.
    const zAtMinU = Math.max(...projTop.filter((p) => Math.abs(p.u - minU) <= Math.max(10, (maxU - minU) * 0.05)).map((p) => p.z));
    const zAtMaxU = Math.max(...projTop.filter((p) => Math.abs(p.u - maxU) <= Math.max(10, (maxU - minU) * 0.05)).map((p) => p.z));
    const isCut = minDepth <= 0 && maxDepth >= 0;
    out.push({
      depthMm: Math.max(0, minDepth),
      graphic: {
        form: "polyline",
        points: [
          { x: minU, y: r.baseZMm },
          { x: maxU, y: r.baseZMm },
          { x: maxU, y: Number.isFinite(zAtMaxU) ? zAtMaxU : r.topZMm },
          { x: minU, y: Number.isFinite(zAtMinU) ? zAtMinU : r.topZMm },
        ],
        closed: true,
        pen: isCut ? "cut" : "medium",
      },
    });
  }
  return out;
}

function constructionJointSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const j = decodeConstructionJoint(el);
  if (!j) return null;
  const host = decodeConcreteStructure(ctx.elements[j.hostId]);
  if (!host) return null;
  const targetRegions = j.regionIds && j.regionIds.length > 0 ? host.regions.filter((r) => j.regionIds!.includes(r.id)) : host.regions;
  const us: number[] = [];
  for (const r of targetRegions) {
    for (const [x, y] of [
      [r.minXMm, r.minYMm],
      [r.maxXMm, r.minYMm],
      [r.maxXMm, r.maxYMm],
      [r.minXMm, r.maxYMm],
    ] as const) {
      us.push(projectToSection({ x, y, z: j.elevationMm }, ctx).u);
    }
  }
  if (us.length === 0) return null;
  const minU = Math.min(...us) - 120;
  const maxU = Math.max(...us) + 120;
  const kickerMm = Math.round(j.elevationMm - j.baseSlabTopZMm);
  return [
    {
      depthMm: 0,
      graphic: {
        form: "line",
        a: { x: minU, y: j.elevationMm },
        b: { x: maxU, y: j.elevationMm },
        pen: "medium",
        dash: "dashed",
      },
    },
    {
      depthMm: 0,
      graphic: {
        form: "text",
        at: { x: maxU + 40, y: j.elevationMm },
        text: `${j.label} (${lengthText(kickerMm, "metric")} kicker)`,
        heightMm: 2.2,
        rotationDeg: 0,
        anchor: "start",
      },
    },
  ];
}

function penetrationSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const pen = decodePenetration(el);
  if (!pen) return null;
  const host = decodeConcreteStructure(ctx.elements[pen.hostId]);
  const reg = host?.regions.find((r) => r.id === pen.regionId);
  if (!reg) return null;
  const centerWorld: RunPoint =
    pen.throughAxis === "x"
      ? { x: (reg.minXMm + reg.maxXMm) / 2, y: pen.centerUMm, z: pen.centerZMm }
      : { x: pen.centerUMm, y: (reg.minYMm + reg.maxYMm) / 2, z: pen.centerZMm };
  const c = projectToSection(centerWorld, ctx);
  if (c.depth < -1000 || c.depth > ctx.depthMm + 1000) return [];
  // Check if view looks roughly along throughAxis (showing the circular/rect opening face-on).
  const lookAlongThrough = pen.throughAxis === "x" ? Math.abs(ctx.look.x) > 0.7 : Math.abs(ctx.look.y) > 0.7;
  if (lookAlongThrough) {
    if (pen.shape === "circle" && (pen.diameterMm ?? 0) > 0) {
      return [
        {
          depthMm: Math.max(0, c.depth),
          graphic: {
            form: "arc",
            center: { x: c.u, y: c.z },
            radiusMm: (pen.diameterMm ?? 0) / 2,
            startDeg: 0,
            sweepDeg: 360,
            pen: "cut",
          },
        },
      ];
    }
    if (pen.shape === "rectangle" && (pen.widthMm ?? 0) > 0 && (pen.heightMm ?? 0) > 0) {
      return [
        {
          depthMm: Math.max(0, c.depth),
          graphic: {
            form: "rect",
            center: { x: c.u, y: c.z },
            size: { x: pen.widthMm ?? 0, y: pen.heightMm ?? 0 },
            pen: "cut",
          },
        },
      ];
    }
  }
  // Cut perpendicular to opening: show dashed tunnel top & bottom lines across wall thickness.
  const halfH = pen.shape === "circle" ? (pen.diameterMm ?? 0) / 2 : (pen.heightMm ?? 0) / 2;
  const tStart: RunPoint = pen.throughAxis === "x" ? { x: reg.minXMm, y: pen.centerUMm, z: pen.centerZMm } : { x: pen.centerUMm, y: reg.minYMm, z: pen.centerZMm };
  const tEnd: RunPoint = pen.throughAxis === "x" ? { x: reg.maxXMm, y: pen.centerUMm, z: pen.centerZMm } : { x: pen.centerUMm, y: reg.maxYMm, z: pen.centerZMm };
  const p0 = projectToSection(tStart, ctx);
  const p1 = projectToSection(tEnd, ctx);
  return [
    { depthMm: Math.max(0, Math.min(p0.depth, p1.depth)), graphic: { form: "line", a: { x: p0.u, y: pen.centerZMm + halfH }, b: { x: p1.u, y: pen.centerZMm + halfH }, pen: "medium", dash: "dashed" } },
    { depthMm: Math.max(0, Math.min(p0.depth, p1.depth)), graphic: { form: "line", a: { x: p0.u, y: pen.centerZMm - halfH }, b: { x: p1.u, y: pen.centerZMm - halfH }, pen: "medium", dash: "dashed" } },
  ];
}

function penetrationPlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const pen = decodePenetration(el);
  if (!pen || !pen.bounds2d) return null;
  const halfSpan = pen.shape === "circle" ? (pen.diameterMm ?? 0) / 2 : (pen.widthMm ?? 0) / 2;
  if (halfSpan <= 0) return null;
  const b = pen.bounds2d;
  if (pen.throughAxis === "x") {
    return [
      { form: "line", a: { x: b.minXMm, y: pen.centerUMm - halfSpan }, b: { x: b.maxXMm, y: pen.centerUMm - halfSpan }, pen: "medium", dash: "dashed" },
      { form: "line", a: { x: b.minXMm, y: pen.centerUMm + halfSpan }, b: { x: b.maxXMm, y: pen.centerUMm + halfSpan }, pen: "medium", dash: "dashed" },
      { form: "line", a: { x: b.minXMm - 100, y: pen.centerUMm }, b: { x: b.maxXMm + 100, y: pen.centerUMm }, pen: "thin", dash: "dashed" },
    ];
  }
  return [
    { form: "line", a: { x: pen.centerUMm - halfSpan, y: b.minYMm }, b: { x: pen.centerUMm - halfSpan, y: b.maxYMm }, pen: "medium", dash: "dashed" },
    { form: "line", a: { x: pen.centerUMm + halfSpan, y: b.minYMm }, b: { x: pen.centerUMm + halfSpan, y: b.maxYMm }, pen: "medium", dash: "dashed" },
    { form: "line", a: { x: pen.centerUMm, y: b.minYMm - 100 }, b: { x: pen.centerUMm, y: b.maxYMm + 100 }, pen: "thin", dash: "dashed" },
  ];
}

function rebarPlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const out: PlanGraphic[] = [];
  for (const p of paths) {
    const pts = sampleSweptDiskCenterline(p, 2);
    if (pts.length < 2) continue;
    out.push({
      form: "polyline",
      points: pts.map((q) => ({ x: q.x, y: q.y })),
      closed: Boolean(p.closed),
      pen: "thin",
    });
  }
  return out;
}

function rebarSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const out: SectionGraphic[] = [];
  for (const p of paths) {
    const pts = sampleSweptDiskCenterline(p, 2);
    if (pts.length < 2) continue;
    const proj = pts.map((q) => projectToSection(q, ctx));
    const minD = Math.min(...proj.map((q) => q.depth));
    const maxD = Math.max(...proj.map((q) => q.depth));
    if (maxD < -50 || minD > ctx.depthMm + 50) continue;
    // Check if the bar crosses the cut plane (depth = 0) roughly perpendicular -> draw cut-bar circle!
    let drewCutDot = false;
    for (let i = 0; i + 1 < proj.length; i++) {
      const a = proj[i]!;
      const b = proj[i + 1]!;
      if ((a.depth <= 0 && b.depth >= 0) || (a.depth >= 0 && b.depth <= 0)) {
        const denom = b.depth - a.depth;
        const t = Math.abs(denom) > 1e-6 ? -a.depth / denom : 0.5;
        const u = a.u + (b.u - a.u) * t;
        const z = a.z + (b.z - a.z) * t;
        const spanU = Math.abs(b.u - a.u) + Math.abs(b.z - a.z);
        if (Math.abs(denom) > spanU * 0.5) {
          out.push({
            depthMm: 0,
            graphic: {
              form: "arc",
              center: { x: u, y: z },
              radiusMm: Math.max(p.radiusMm, 8),
              startDeg: 0,
              sweepDeg: 360,
              pen: "cut",
            },
          });
          drewCutDot = true;
        }
      }
    }
    if (!drewCutDot) {
      out.push({
        depthMm: Math.max(0, minD),
        graphic: {
          form: "polyline",
          points: proj.map((q) => ({ x: q.u, y: q.z })),
          closed: Boolean(p.closed),
          pen: "medium",
        },
      });
    }
  }
  return out;
}

function rebarAnchor(el: BimElement): Vec2 | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const first = paths[0]?.pointsMm[0];
  return first ? { x: first.x, y: first.y } : { x: dec.spec.frame.originMm.x, y: dec.spec.frame.originMm.y };
}

export const RC_CLASSES: readonly PackClass[] = [
  {
    id: RC_CLASS.concreteStructure,
    label: "Cast-in-place concrete structure",
    discipline: "structure",
    ifc: { entity: "IfcCivilElement", predefinedType: "USERDEFINED", objectType: "CONCRETE_STRUCTURE" },
    recognize: { elementKinds: [RC_KIND.concreteStructure] },
    drawsUnder: "structure",
    description: "Parametric cast-in-place reinforced concrete structure (headwall, culvert, retaining wall, slab, footing)",
  },
  {
    id: RC_CLASS.constructionJoint,
    label: "Construction joint (kicker)",
    discipline: "structure",
    ifc: { entity: "IfcSurfaceFeature", predefinedType: "USERDEFINED", objectType: "CONSTRUCTION_JOINT" },
    recognize: { elementKinds: [RC_KIND.constructionJoint] },
    drawsUnder: "structure",
    description: "Horizontal pour break / kicker joint in cast-in-place concrete",
  },
  {
    id: RC_CLASS.penetration,
    label: "Concrete penetration (spigot/opening)",
    discipline: "structure",
    ifc: { entity: "IfcVoidingFeature", predefinedType: "HOLE" },
    recognize: { elementKinds: [RC_KIND.penetration] },
    drawsUnder: "structure",
    description: "Circular or rectangular penetration cut through a concrete wall or slab",
  },
  {
    id: RC_CLASS.rebarSet,
    label: "Reinforcing bar set",
    discipline: "structure",
    ifc: { entity: "IfcReinforcingBar" },
    recognize: { elementKinds: [RC_KIND.rebarSet] },
    drawsUnder: "structure",
    description: "3D reinforcing bar set (BS 8666 / ISO 3766 shapes or imported IFC swept-disk bars)",
  },
];

function boxCorners2d(b: { readonly minXMm: number; readonly maxXMm: number; readonly minYMm: number; readonly maxYMm: number }): Vec2[] {
  return [
    { x: b.minXMm, y: b.minYMm },
    { x: b.maxXMm, y: b.minYMm },
    { x: b.maxXMm, y: b.maxYMm },
    { x: b.minXMm, y: b.maxYMm },
  ];
}

export const RC_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: RC_KIND.concreteStructure,
    label: "Concrete structure",
    nature: "physical",
    classId: RC_CLASS.concreteStructure,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcSpec", form: "rc.concrete_structure_spec", authored: true },
      ],
      accepts: (record) => decodeConcreteStructure(record as unknown as BimElement) !== null,
      points: (el) => {
        const s = decodeConcreteStructure(el);
        const outline = s ? concreteStructurePlanOutline(s) : null;
        if (outline && outline.length > 0) return [...outline];
        const a = concreteAnchor(el);
        return a ? [a] : [];
      },
    },
    anchor: concreteAnchor,
    read: (record) => (decodeConcreteStructure(record as unknown as BimElement) ? { ok: true } : { ok: false, reason: "Invalid rc.concrete_structure record" }),
    tagText: (el) => {
      const s = decodeConcreteStructure(el);
      return s ? `${s.name} (${s.concreteGrade})` : null;
    },
    pickShape: (el) => {
      const s = decodeConcreteStructure(el);
      const outline = s ? concreteStructurePlanOutline(s) : null;
      return outline ? { form: "outline", points: outline } : null;
    },
    planGraphics: (el) => concretePlanGraphics(el),
    sectionGraphics: (el, ctx) => concreteSectionGraphics(el, ctx),
    solid: (el, ctx): KindSolidShape | null => {
      const s = decodeConcreteStructure(el);
      if (!s) return null;
      const pens = penetrationsForHost(ctx.elements, s.id);
      const mesh = buildConcreteStructureMesh(s, pens);
      if (mesh.positionsMm.length < 9 || mesh.indices.length < 3) return null;
      return {
        form: "mesh",
        positionsMm: Array.from(mesh.positionsMm),
        indices: Array.from(mesh.indices),
        category: "structure",
        role: "architecture",
      };
    },
  },
  {
    kind: RC_KIND.constructionJoint,
    label: "Construction joint",
    nature: "physical",
    classId: RC_CLASS.constructionJoint,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcJoint", form: "rc.construction_joint_spec", authored: true },
      ],
      accepts: (record) => decodeConstructionJoint(record as unknown as BimElement) !== null,
      points: (el) => {
        const j = decodeConstructionJoint(el);
        return j?.bounds2d ? boxCorners2d(j.bounds2d) : [{ x: 0, y: 0 }];
      },
    },
    anchor: (el) => {
      const j = decodeConstructionJoint(el);
      return j?.bounds2d ? { x: (j.bounds2d.minXMm + j.bounds2d.maxXMm) / 2, y: (j.bounds2d.minYMm + j.bounds2d.maxYMm) / 2 } : null;
    },
    read: (record) => (decodeConstructionJoint(record as unknown as BimElement) ? { ok: true } : { ok: false, reason: "Invalid rc.construction_joint record" }),
    tagText: (el) => {
      const j = decodeConstructionJoint(el);
      return j ? `${j.label} (${lengthText(j.elevationMm - j.baseSlabTopZMm, "metric")} kicker)` : null;
    },
    sectionGraphics: (el, ctx) => constructionJointSectionGraphics(el, ctx),
  },
  {
    kind: RC_KIND.penetration,
    label: "Concrete penetration",
    nature: "physical",
    classId: RC_CLASS.penetration,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcPenetration", form: "rc.penetration_spec", authored: true },
      ],
      accepts: (record) => decodePenetration(record as unknown as BimElement) !== null,
      points: (el) => {
        const p = decodePenetration(el);
        if (!p) return [];
        if (p.bounds2d) return boxCorners2d(p.bounds2d);
        return [p.throughAxis === "x" ? { x: 0, y: p.centerUMm } : { x: p.centerUMm, y: 0 }];
      },
    },
    anchor: (el) => {
      const p = decodePenetration(el);
      if (!p) return null;
      if (p.bounds2d) {
        return p.throughAxis === "x"
          ? { x: (p.bounds2d.minXMm + p.bounds2d.maxXMm) / 2, y: p.centerUMm }
          : { x: p.centerUMm, y: (p.bounds2d.minYMm + p.bounds2d.maxYMm) / 2 };
      }
      return p.throughAxis === "x" ? { x: 0, y: p.centerUMm } : { x: p.centerUMm, y: 0 };
    },
    read: (record) => (decodePenetration(record as unknown as BimElement) ? { ok: true } : { ok: false, reason: "Invalid rc.penetration record" }),
    tagText: (el) => {
      const p = decodePenetration(el);
      if (!p) return null;
      return p.shape === "circle" ? `${p.name} Ø${Math.round(p.diameterMm ?? 0)}` : `${p.name} ${Math.round(p.widthMm ?? 0)}×${Math.round(p.heightMm ?? 0)}`;
    },
    planGraphics: (el) => penetrationPlanGraphics(el),
    sectionGraphics: (el, ctx) => penetrationSectionGraphics(el, ctx),
  },
  {
    kind: RC_KIND.rebarSet,
    label: "Reinforcing bar set",
    nature: "physical",
    classId: RC_CLASS.rebarSet,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    ifcPredefinedType: (el) => {
      const dec = decodeRebarSet(el);
      return { entity: "IfcReinforcingBar", predefinedType: dec?.spec.shapeCode === "51" ? "LIGATURE" : "MAIN" };
    },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcRebar", form: "rc.rebar_set_spec", authored: true },
        { name: "importedPaths", form: "rc.swept_disk_paths", optional: true },
      ],
      accepts: (record) => decodeRebarSet(record as unknown as BimElement) !== null,
      points: (el) => {
        const dec = decodeRebarSet(el);
        if (!dec) return [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of rebarPathsOf(dec)) {
          for (const q of p.pointsMm) {
            if (q.x < minX) minX = q.x;
            if (q.x > maxX) maxX = q.x;
            if (q.y < minY) minY = q.y;
            if (q.y > maxY) maxY = q.y;
          }
        }
        if (Number.isFinite(minX)) return boxCorners2d({ minXMm: minX, maxXMm: maxX, minYMm: minY, maxYMm: maxY });
        const a = rebarAnchor(el);
        return a ? [a] : [];
      },
    },
    anchor: rebarAnchor,
    read: (record) => (decodeRebarSet(record as unknown as BimElement) ? { ok: true } : { ok: false, reason: "Invalid rc.rebar_set record" }),
    tagText: (el) => {
      const dec = decodeRebarSet(el);
      if (!dec) return null;
      const count = dec.importedPaths ? dec.importedPaths.length : expandRebarSetBars(dec.spec).length;
      const range = dec.spec.markRange ? `(${dec.spec.markRange})` : "";
      return `${count} B${Math.round(dec.spec.diameterMm)} ${dec.spec.barMark}${range}-${Math.round(dec.spec.spacingMm)} ${dec.spec.layer}`;
    },
    planGraphics: (el) => rebarPlanGraphics(el),
    sectionGraphics: (el, ctx) => rebarSectionGraphics(el, ctx),
    solid: (el): KindSolidShape | null => {
      const dec = decodeRebarSet(el);
      if (!dec) return null;
      const paths = rebarPathsOf(dec);
      if (paths.length === 0) return null;
      return {
        form: "swept_disk",
        paths,
        radialSegments: 8,
        category: "structure",
        role: "equipment",
      };
    },
  },
];

/** Class solids row: gives `rc.concrete_structure` a translucent envelope in 3D when `translucent: true`. */
export const RC_CLASS_SOLIDS: readonly ClassSolidsRow[] = [
  {
    classId: RC_CLASS.concreteStructure,
    label: "Translucent or solid cast-in-place concrete body",
    solids(el, ctx): readonly ClassSolidPart[] | null {
      const s = decodeConcreteStructure(el);
      if (!s) return null;
      const pens = penetrationsForHost(ctx.elements, s.id);
      const mesh = buildConcreteStructureMesh(s, pens);
      if (mesh.positionsMm.length < 9 || mesh.indices.length < 3) return null;
      return [
        {
          look: s.translucent ? "translucent" : "solid",
          shape: {
            form: "mesh",
            positionsMm: Array.from(mesh.positionsMm),
            indices: Array.from(mesh.indices),
            category: "structure",
            role: "architecture",
          },
        },
      ];
    },
  },
];

function inferShapeCode(val: unknown): RebarShapeCode {
  if (typeof val === "string" && (REBAR_SHAPE_CODES as readonly string[]).includes(val)) return val as RebarShapeCode;
  return "99";
}

function inferLayer(val: unknown): RebarLayer {
  if (typeof val === "string" && (REBAR_LAYERS as readonly string[]).includes(val)) return val as RebarLayer;
  return "NF1";
}

/** IFC import rule: converts external `IfcReinforcingBar` / `IfcReinforcingMesh` with swept-disk geometry natively into `rc.rebar_set`. */
export const RC_IFC_IMPORT_RULES: readonly ImportRuleDef[] = [
  {
    id: RC_CLASS.rebarSet,
    label: "Reinforcing bar sets",
    forKinds: [RC_KIND.rebarSet],
    convert(p: ImportProduct, ctx: ImportRuleContext) {
      const disks = p.geometry.sweptDisks;
      if (!disks || disks.length === 0) {
        return { ok: false, reason: "no swept-disk bar geometry was found on this reinforcing element" };
      }
      if (p.openings) {
        return { ok: false, reason: "the file cuts openings in the bars that the bar schedule cannot represent" };
      }
      if (p.geometry.unread || p.geometry.meshes?.length || p.geometry.extrusions.length) {
        return { ok: false, reason: "the swept bars do not account for the complete reinforcing body" };
      }
      // The native bar schedule derives steel mass from the full circular area.
      if (!disks.every(isSolidSweptDisk)) {
        return { ok: false, reason: "the bar schedule requires solid circular sections throughout the set" };
      }
      const level = ctx.level(p);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const reinf = p.properties.IfcReinforcingBar ?? p.properties.IfcReinforcingMesh ?? {};
      const firstDisk = disks[0]!;
      const diameterMm = typeof reinf.NominalDiameter === "number" && reinf.NominalDiameter > 0 ? reinf.NominalDiameter : firstDisk.radiusMm * 2;
      const steelGrade = typeof reinf.SteelGrade === "string" && reinf.SteelGrade.trim() ? reinf.SteelGrade.trim() : "B500B";
      const barSurface = reinf.BarSurface === "PLAIN" ? "PLAIN" : "TEXTURED";
      const barMark = p.tag?.trim() || p.name?.trim() || p.sourceId.slice(0, 12);
      const id = ctx.idFor(p.sourceId);
      const spec: RebarSetSpec = {
        id,
        levelId: level.id,
        ...(p.aggregateParentId ? { hostId: ctx.idFor(p.aggregateParentId) } : {}),
        barMark,
        shapeCode: inferShapeCode(reinf.BendingShapeCode),
        diameterMm,
        steelGrade,
        barSurface,
        layer: inferLayer(p.properties.MutinyBIM_Element?.Layer),
        coverMm: 55,
        dims: { pointsMm: firstDisk.pointsMm, ...(firstDisk.closed ? { closed: true } : {}) },
        frame: {
          originMm: { x: 0, y: 0, z: 0 },
          uAxis: { x: 1, y: 0, z: 0 },
          vAxis: { x: 0, y: 1, z: 0 },
        },
        count: disks.length,
        spacingMm: 0,
      };
      const el = rebarSetRecord(spec, level.name, 0, disks);
      const withProv = {
        ...el,
        partition: ctx.partition(level),
        provenance: ctx.provenance(p),
      } as BimElement;
      return { ok: true, records: [withProv] };
    },
  },
];

/** Emit `IfcRelAggregates` linking each concrete host structure to its hosted `rc.rebar_set` records on IFC 4.3 export. */
export const RC_IFC_RELATIONS: readonly IfcRelationRow[] = [
  {
    id: "rc.rebar_aggregates_host",
    label: "Concrete host aggregates its reinforcing bar sets",
    kinds: [RC_KIND.concreteStructure],
    relations(el, elements) {
      const barIds = rebarSetsInModel(elements, el.id)
        .map((r) => r.id)
        .sort();
      if (barIds.length === 0) return { objects: [], relations: [] };
      return {
        objects: [],
        relations: [{ entity: "IfcRelAggregates", relating: el.id, related: barIds }],
      };
    },
  },
];

/** Helper to check if a region has valid positive extents. */
export function isValidConcreteRegion(r: ConcreteRegion): boolean {
  if (!(r.maxXMm > r.minXMm && r.maxYMm > r.minYMm)) return false;
  if (r.topSlope) {
    return r.topSlope.startZMm > r.baseZMm && r.topSlope.endZMm > r.baseZMm;
  }
  return r.topZMm > r.baseZMm;
}
