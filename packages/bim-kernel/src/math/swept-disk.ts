import type { RunPoint } from "../types";

/** Circular span over equally spaced samples. Indices include both endpoints.
 * On a closed path the last span can end at pointsMm.length, the first point again.
 */
export interface SweptDiskArc {
  readonly start: number;
  readonly end: number;
  /** Positive angular travel up to one turn. Point order supplies direction. */
  readonly sweepRad: number;
}

/**
 * Pure 3D swept-disk geometry (trade-neutral kernel primitive): sweeps a circular
 * disk of radius `radiusMm` along a 3D polyline with optional circular fillets at
 * interior bends, using rotation-minimizing (Bishop) frames so 3D non-planar paths
 * never twist. All lengths are millimetres.
 */
export interface SweptDiskPath {
  /** Ordered circular spans. Other edges are straight. Incompatible with polygonal fillets. */
  readonly arcs?: readonly SweptDiskArc[];
  /** Ordered 3D centerline vertices in model millimetres. */
  readonly pointsMm: readonly RunPoint[];
  /** Circular cross-section radius in millimetres (must be > 0). */
  readonly radiusMm: number;
  /** Optional circular bend fillet radius at interior corners in millimetres. */
  readonly filletRadiusMm?: number;
  /** True when the last vertex connects back to the first vertex. */
  readonly closed?: boolean;
}

export interface SweptDiskMesh {
  /** Flat world coordinates `[x0, y0, z0, ...]` in millimetres. */
  readonly positionsMm: Float64Array;
  /** Outward counter-clockwise triangle indices. */
  readonly indices: Uint32Array;
  /** World bounding box in millimetres (null when empty). */
  readonly boundsMm: { readonly min: RunPoint; readonly max: RunPoint } | null;
}

export interface SweptDiskTessellationOptions {
  /** Cross-section ring subdivisions (default 10, clamped to 4..32). */
  readonly radialSegments?: number;
  /** Arc subdivisions per 90° bend (default 4, clamped to 1..16). */
  readonly arcSegmentsPerQuarter?: number;
}

const EPS = 1e-6;
const DEDUP_MM = 1e-3;

function sub(a: RunPoint, b: RunPoint): RunPoint {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add(a: RunPoint, b: RunPoint): RunPoint {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(a: RunPoint, k: number): RunPoint {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

function dot(a: RunPoint, b: RunPoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: RunPoint, b: RunPoint): RunPoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function len(a: RunPoint): number {
  return Math.hypot(a.x, a.y, a.z);
}

function unit(a: RunPoint): RunPoint | null {
  const l = len(a);
  return l > EPS ? { x: a.x / l, y: a.y / l, z: a.z / l } : null;
}

function dist(a: RunPoint, b: RunPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Recover a circle in its own plane from a chord and the next equal chord.
 * Use interior samples where possible so a composite join cannot bias the radius.
 * The frame is derived from current coordinates, including after a rigid transform.
 */
function circularSpan(points: readonly RunPoint[], arc: SweptDiskArc) {
  const { start, end, sweepRad } = arc;
  const count = end - start;
  const step = sweepRad / count;
  const offset = count >= 5 ? 1 : 0;
  const stride = Math.floor((count - offset * 2) / 3);
  const origin = points[start + offset]!;
  const middle = points[start + offset + stride]!;
  const next = points[start + offset + 2 * stride]!;
  const u = unit(sub(middle, origin));
  if (!u) return null;
  const axis = cross(u, sub(next, middle));
  const normal = len(axis) > Number.EPSILON ? scale(axis, 1 / len(axis)) : null;
  if (!normal) return null;
  const v = cross(normal, u);
  const half = step * stride / 2;
  const radiusMm = dist(middle, origin) / (2 * Math.sin(half));
  if (!Number.isFinite(radiusMm)) return null;
  // Use a chord from the origin instead of subtracting two large radii on shallow arcs.
  const at = (angle: number) => {
    const a = (angle - offset * step) / 2;
    const d = 2 * radiusMm * Math.sin(a);
    return add(origin, add(scale(u, d * Math.cos(a - half)), scale(v, d * Math.sin(a - half))));
  };
  for (let i = 0; i <= count; i++) {
    const p = points[(start + i) % points.length]!;
    if (!(dist(p, at(i * step)) <= 0.010001)) return null;
  }
  const phase = offset * step + half;
  // Project into the circle plane. If the projection falls off this finite
  // span the closest point is one of its ends, even for a major arc.
  const distanceTo = (p: RunPoint) => {
    const d = sub(p, origin);
    const angle = Math.atan2(dot(d, u) - radiusMm * Math.sin(half), radiusMm * Math.cos(half) - dot(d, v)) + phase;
    const t = angle < 0 ? angle + 2 * Math.PI : angle;
    return t <= sweepRad ? dist(p, at(t)) : Math.min(dist(p, at(0)), dist(p, at(sweepRad)));
  };
  // The tangent has direction u cos(angle − phase) + v sin(angle − phase).
  const extrema = (include: (p: RunPoint) => void) => {
    for (const axis of ["x", "y", "z"] as const) {
      const angle = Math.atan2(-u[axis], v[axis]) + phase;
      const first = ((angle % Math.PI) + Math.PI) % Math.PI;
      for (let a = first; a < sweepRad; a += Math.PI) include(at(a));
    }
  };
  return { start, end, sweepRad, radiusMm, at, u, v, phase, distanceTo, extrema };
}

/** Ignore stale span metadata after a non-circular edit. Never infer curves from a polyline. */
export function sweptDiskArcs(path: SweptDiskPath) {
  const spans: NonNullable<ReturnType<typeof circularSpan>>[] = [];
  if (!path.arcs?.length || (path.filletRadiusMm ?? 0) > 0) return spans;
  let previous = 0;
  const last = path.pointsMm.length - (path.closed ? 0 : 1);
  for (const arc of path.arcs) {
    if (!arc || !Number.isInteger(arc.start) || !Number.isInteger(arc.end)
      || arc.start < previous || arc.end > last || arc.end - arc.start < 3
      || !(arc.sweepRad > 0 && arc.sweepRad <= 2 * Math.PI)) return [];
    const span = circularSpan(path.pointsMm, arc);
    if (!span) return [];
    spans.push(span);
    previous = arc.end;
  }
  return spans;
}

function cleanVertices(points: readonly RunPoint[], closed: boolean): RunPoint[] {
  const out: RunPoint[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
    const prev = out[out.length - 1];
    if (!prev || dist(prev, p) > DEDUP_MM) out.push(p);
  }
  if (closed && out.length > 2) {
    const first = out[0]!;
    const last = out[out.length - 1]!;
    if (dist(first, last) <= DEDUP_MM) out.pop();
  }
  // Remove redundant interior collinear points so fillets only act on real bends.
  if (out.length <= 2) return out;
  const simplified: RunPoint[] = [];
  const n = out.length;
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      simplified.push(out[i]!);
      continue;
    }
    const prev = out[(i - 1 + n) % n]!;
    const curr = out[i]!;
    const next = out[(i + 1) % n]!;
    const u1 = unit(sub(curr, prev));
    const u2 = unit(sub(next, curr));
    if (!u1 || !u2) continue;
    // A small turn at every station can accumulate into a large offset.
    if (dot(u1, u2) > 0 && len(cross(u1, u2)) <= 1e-12) continue;
    simplified.push(curr);
  }
  return simplified;
}

interface CornerFillet {
  readonly tIn: RunPoint;
  readonly tOut: RunPoint;
  readonly center: RunPoint;
  readonly effRadius: number;
  readonly sweepRad: number;
  readonly uVec: RunPoint;
  readonly vVec: RunPoint;
}

function cornerAngle(prev: RunPoint, curr: RunPoint, next: RunPoint): number {
  const dIn = unit(sub(curr, prev));
  const dOut = unit(sub(next, curr));
  if (!dIn || !dOut) return 0;
  const cosTurn = dot(dIn, dOut);
  // Nearly straight or 180° hairpin reversal cannot take a regular circular fillet.
  return cosTurn > 1 - 1e-5 || cosTurn < -1 + 1e-5 ? 0 : Math.acos(cosTurn);
}

function computeCornerFillet(
  prev: RunPoint,
  curr: RunPoint,
  next: RunPoint,
  theta: number,
  trim: number,
): CornerFillet | null {
  if (!(theta > 0 && trim > 0)) return null;
  const effRadius = trim / Math.tan(theta / 2);
  if (!(effRadius > DEDUP_MM)) return null;
  const dIn = unit(sub(curr, prev));
  const dOut = unit(sub(next, curr));
  if (!dIn || !dOut) return null;

  const tIn = add(curr, scale(dIn, -trim));
  const tOut = add(curr, scale(dOut, trim));

  // Bisector points from corner toward circle center: (-dIn) + dOut.
  const bisector = unit(add(scale(dIn, -1), dOut));
  if (!bisector) return null;
  const sinHalfInterior = Math.cos(theta / 2);
  if (!(sinHalfInterior > EPS)) return null;
  const center = add(curr, scale(bisector, effRadius / sinHalfInterior));

  const uVec = unit(sub(tIn, center));
  const planeNormal = unit(cross(dIn, dOut));
  if (!uVec || !planeNormal) return null;
  const vVec = unit(cross(planeNormal, uVec));
  if (!vVec) return null;

  return { tIn, tOut, center, effRadius, sweepRad: theta, uVec, vVec };
}

/**
 * Normalize once before measuring, tessellating or writing a path. A duplicate end point or a
 * redundant collinear vertex must not shorten the adjacent segment used to limit a bend.
 */
export function sweptDiskBends(path: SweptDiskPath) {
  const closed = Boolean(path.closed);
  const verts = cleanVertices(path.pointsMm, closed);
  const n = verts.length;
  const radius = path.filletRadiusMm;
  const filleted = n >= 3 && radius !== undefined && Number.isFinite(radius) && radius > EPS;
  if (!filleted) return { verts, closed, filleted, filletAt: (_i: number) => null };
  // One turn may legitimately consume more than half a segment when its
  // neighbour turns less. Reserve both actual tangent lengths before clamping.
  const angles = new Array<number>(n).fill(0);
  const trims = new Array<number>(n).fill(0);
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const angle = cornerAngle(verts[(i - 1 + n) % n]!, verts[i]!, verts[(i + 1) % n]!);
    angles[i] = angle;
    trims[i] = radius * Math.tan(angle / 2);
  }
  const available = (i: number, j: number): number => {
    const length = dist(verts[i]!, verts[j]!);
    if (trims[i]! + trims[j]! <= length + EPS) return trims[i]!;
    // Retain a small straight piece for oversized native paths.
    return length * (trims[j] ? 0.49 : 0.98);
  };
  const filletAt = (i: number): CornerFillet | null => {
    if (!angles[i]) return null;
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;
    const trim = Math.min(trims[i]!, available(i, prev), available(i, next));
    return computeCornerFillet(verts[prev]!, verts[i]!, verts[next]!, angles[i]!, trim);
  };
  return { verts, closed, filleted, filletAt };
}

// Bound the extra rings across the entire mesh, even for many long, thin arcs.
// Sharing a split limit also makes refinement independent of path order.
function arcSplitLimit(stations: number): number {
  return Math.min(64, 1 + Math.floor(8192 / Math.max(1, stations)));
}

/**
 * Sample a 3D swept-disk centerline with safely clamped circular fillets at bends.
 * Guarantees finite, deduplicated vertices with zero NaN output even for degenerate
 * or oversized-fillet inputs.
 */
export function sampleSweptDiskCenterline(path: SweptDiskPath, arcSegmentsPerQuarter = 4): readonly RunPoint[] {
  return sampleCenterline(path, arcSegmentsPerQuarter, arcSplitLimit(path.pointsMm.length));
}

function sampleCenterline(path: SweptDiskPath, arcSegmentsPerQuarter: number, splitLimit: number, tangents?: RunPoint[]): readonly RunPoint[] {
  const arcs = sweptDiskArcs(path);
  if (arcs.length) {
    // Refine only annotated circles. Preserve the original stations (including very
    // short trims) and all straight leads without changing the analytic path.
    const points = path.pointsMm;
    const samples: RunPoint[] = [];
    const append = (p: RunPoint) => {
      const last = samples.at(-1);
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
        && (!last || dist(last, p) > EPS)) samples.push(p);
    };
    let i = 0;
    for (const arc of arcs) {
      while (i < arc.start) append(points[i++]!);
      const step = arc.sweepRad / (arc.end - arc.start);
      // Target a sagitta below 5% of the tube radius or 0.5 mm, subject to budget.
      // Invert h = 2R sin²(theta/4) to avoid cancellation on shallow arcs.
      const h = Math.min(0.5, path.radiusMm * 0.05);
      const angle = 4 * Math.asin(Math.sqrt(Math.min(1, h / (2 * arc.radiusMm))));
      const splits = Math.min(splitLimit, Math.ceil(step / angle));
      for (; i < arc.end; i++) {
        append(points[i]!);
        for (let j = 1; j < splits; j++) append(arc.at((i - arc.start + j / splits) * step));
      }
    }
    while (i < points.length) append(points[i++]!);
    if (path.closed && samples.length > 1) append(samples[0]!);
    return samples;
  }

  const { verts, closed, filleted, filletAt } = sweptDiskBends(path);
  if (verts.length < 2) return verts;
  if (!filleted) return closed ? [...verts, verts[0]!] : verts;
  const segPerQ = Math.max(1, Math.min(16, Math.round(arcSegmentsPerQuarter)));
  const n = verts.length;

  const out: RunPoint[] = [];
  const push = (p: RunPoint): void => {
    const last = out[out.length - 1];
    if (!last || dist(last, p) > DEDUP_MM) out.push(p);
  };

  for (let i = 0; i < n; i++) {
    const curr = verts[i]!;
    const fillet = filletAt(i);
    if (!fillet) {
      push(curr);
      continue;
    }
    const steps = Math.max(2, Math.ceil((fillet.sweepRad / (Math.PI / 2)) * segPerQ));
    for (let s = 0; s <= steps; s++) {
      const a = (fillet.sweepRad * s) / steps;
      const pt = add(fillet.center, add(scale(fillet.uVec, Math.cos(a) * fillet.effRadius), scale(fillet.vVec, Math.sin(a) * fillet.effRadius)));
      push(pt);
      // When a bend uses the full lead or tail, the tangent of the end cap
      // is still the original straight direction, not the last sampled chord.
      if (tangents && (s === 0 || s === steps)) {
        tangents[out.length - 1] = s === 0 ? fillet.vVec
          : add(scale(fillet.uVec, -Math.sin(a)), scale(fillet.vVec, Math.cos(a)));
      }
    }
  }
  if (closed && out.length >= 2) {
    const first = out[0]!;
    const last = out[out.length - 1]!;
    if (dist(first, last) > DEDUP_MM) out.push(first);
  }
  return out;
}

/**
 * Exact centerline arc-length of a swept-disk path in millimetres (accounting for
 * circular bend fillets analytically rather than via chord approximation).
 */
export function sweptDiskPathLengthMm(path: SweptDiskPath): number {
  const arcs = sweptDiskArcs(path);
  if (arcs.length) {
    const points = path.pointsMm;
    const edges = points.length - (path.closed ? 0 : 1);
    let length = 0;
    let index = 0;
    for (let i = 0; i < edges;) {
      const arc = arcs[index];
      if (arc && i === arc.start) {
        length += arc.radiusMm * arc.sweepRad;
        i = arc.end;
        index++;
      } else {
        length += dist(points[i]!, points[(i + 1) % points.length]!);
        i++;
      }
    }
    return length;
  }
  const { verts, closed, filleted, filletAt } = sweptDiskBends(path);
  if (verts.length < 2) return 0;

  const n = verts.length;
  const edgeCount = closed ? n : n - 1;
  let total = 0;
  for (let i = 0; i < edgeCount; i++) total += dist(verts[i]!, verts[(i + 1) % n]!);

  if (!filleted) return total;

  for (let i = 0; i < n; i++) {
    const fillet = filletAt(i);
    if (!fillet) continue;
    const trim = fillet.effRadius * Math.tan(fillet.sweepRad / 2);
    const arcLen = fillet.effRadius * fillet.sweepRad;
    total = total - 2 * trim + arcLen;
  }
  return Math.max(0, total);
}

/** Conservative world bounds in millimetres, independent of the tessellation density. */
export function sweptDiskBoundsMm(paths: readonly SweptDiskPath[]): { readonly min: RunPoint; readonly max: RunPoint } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const path of paths) {
    if (!(Number.isFinite(path.radiusMm) && path.radiusMm > 0)) continue;
    const r = path.radiusMm;
    const include = (p: RunPoint): void => {
      if (p.x - r < minX) minX = p.x - r;
      if (p.y - r < minY) minY = p.y - r;
      if (p.z - r < minZ) minZ = p.z - r;
      if (p.x + r > maxX) maxX = p.x + r;
      if (p.y + r > maxY) maxY = p.y + r;
      if (p.z + r > maxZ) maxZ = p.z + r;
    };
    const arcs = sweptDiskArcs(path);
    for (const arc of arcs) arc.extrema(include);
    if (arcs.length) {
      // Polygonal cleanup can discard an endpoint or even the entire short trim.
      for (const p of path.pointsMm) {
        if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) include(p);
      }
      continue;
    }
    const { verts, filletAt } = sweptDiskBends(path);
    if (verts.length < 2) continue;
    for (let i = 0; i < verts.length; i++) {
      const bend = filletAt(i);
      if (!bend) {
        include(verts[i]!);
        continue;
      }
      include(bend.tIn);
      include(bend.tOut);
      // Each coordinate varies as u cos(a) + v sin(a). Its extrema are π apart,
      // so at most one lies strictly inside a bend shorter than a half turn.
      const { uVec, vVec, center, effRadius, sweepRad } = bend;
      for (const axis of ["x", "y", "z"] as const) {
        const angle = Math.atan2(vVec[axis], uVec[axis]);
        const a = angle < 0 ? angle + Math.PI : angle;
        if (a > 0 && a < sweepRad) {
          include(add(center, add(scale(uVec, effRadius * Math.cos(a)), scale(vVec, effRadius * Math.sin(a)))));
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

function initialNormal(tangent: RunPoint): RunPoint {
  const ref: RunPoint = Math.abs(tangent.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  return unit(cross(tangent, ref)) ?? { x: 1, y: 0, z: 0 };
}

/** Parallel-transport (Bishop) normal from tangent `tPrev` to `tNext` to avoid frame twist. */
function transportNormal(normal: RunPoint, tPrev: RunPoint, tNext: RunPoint): RunPoint {
  const axis = cross(tPrev, tNext);
  const axisLen = len(axis);
  if (axisLen < 1e-7) return normal;
  const k = scale(axis, 1 / axisLen);
  const cosA = Math.max(-1, Math.min(1, dot(tPrev, tNext)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  // Rodrigues rotation of `normal` around unit `k` by angle A.
  const term1 = scale(normal, cosA);
  const term2 = scale(cross(k, normal), sinA);
  const term3 = scale(k, dot(k, normal) * (1 - cosA));
  const rotated = add(add(term1, term2), term3);
  // Re-orthogonalize against tNext to eliminate drift over long chains.
  const ortho = sub(rotated, scale(tNext, dot(rotated, tNext)));
  return unit(ortho) ?? initialNormal(tNext);
}

/**
 * Tessellate one or more 3D swept-disk paths into a single watertight, outward-oriented
 * triangle mesh in world millimetres.
 */
export function tessellateSweptDisk(paths: readonly SweptDiskPath[], options: SweptDiskTessellationOptions = {}): SweptDiskMesh {
  const radial = Math.max(4, Math.min(32, Math.round(options.radialSegments ?? 10)));
  const splitLimit = arcSplitLimit(paths.reduce((n, p) => n + (p.arcs?.length ? p.pointsMm.length : 0), 0));
  const arcPerQ = Math.max(1, Math.min(16, Math.round(options.arcSegmentsPerQuarter ?? 4)));
  const pos: number[] = [];
  const idx: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const pushVertex = (p: RunPoint): number => {
    const vIdx = pos.length / 3;
    pos.push(p.x, p.y, p.z);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
    return vIdx;
  };

  for (const path of paths) {
    if (!(Number.isFinite(path.radiusMm) && path.radiusMm > EPS)) continue;
    const tangents: RunPoint[] = [];
    const pts = sampleCenterline(path, arcPerQ, splitLimit, tangents);
    if (pts.length < 2) continue;

    const r = path.radiusMm;
    const closed = Boolean(path.closed) && pts.length >= 4 && dist(pts[0]!, pts[pts.length - 1]!) <= DEDUP_MM * 2;
    const ringCount = closed ? pts.length - 1 : pts.length;
    if (ringCount < 2) continue;

    // Compute per-station unit tangents (averaged at interior corners for miter-free smooth rings).
    for (let i = 0; i < ringCount; i++) {
      if (tangents[i]) continue;
      let t: RunPoint | null = null;
      if (closed) {
        const prev = pts[(i - 1 + ringCount) % ringCount]!;
        const curr = pts[i]!;
        const next = pts[(i + 1) % ringCount]!;
        const t1 = unit(sub(curr, prev));
        const t2 = unit(sub(next, curr));
        t = t1 && t2 ? (unit(add(t1, t2)) ?? t2) : (t2 ?? t1);
      } else if (i === 0) {
        t = unit(sub(pts[1]!, pts[0]!));
      } else if (i === ringCount - 1) {
        t = unit(sub(pts[ringCount - 1]!, pts[ringCount - 2]!));
      } else {
        const t1 = unit(sub(pts[i]!, pts[i - 1]!));
        const t2 = unit(sub(pts[i + 1]!, pts[i]!));
        t = t1 && t2 ? (unit(add(t1, t2)) ?? t2) : (t2 ?? t1);
      }
      tangents[i] = t ?? { x: 1, y: 0, z: 0 };
    }

    const ringBaseIndices: number[] = [];
    let normal = initialNormal(tangents[0]!);
    for (let i = 0; i < ringCount; i++) {
      const t = tangents[i]!;
      if (i > 0) normal = transportNormal(normal, tangents[i - 1]!, t);
      const binormal = unit(cross(t, normal)) ?? { x: 0, y: 1, z: 0 };
      const center = pts[i]!;
      const baseV = pos.length / 3;
      ringBaseIndices.push(baseV);
      for (let k = 0; k < radial; k++) {
        const a = (2 * Math.PI * k) / radial;
        const offset = add(scale(normal, Math.cos(a) * r), scale(binormal, Math.sin(a) * r));
        pushVertex(add(center, offset));
      }
    }

    const tubeSegments = closed ? ringCount : ringCount - 1;
    for (let i = 0; i < tubeSegments; i++) {
      const aBase = ringBaseIndices[i]!;
      const bBase = ringBaseIndices[(i + 1) % ringCount]!;
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        const a0 = aBase + k;
        const a1 = aBase + kNext;
        const b0 = bBase + k;
        const b1 = bBase + kNext;
        // Outward CCW winding when ring advances along +t and (normal, binormal, t) is right-handed:
        // cross(normal, binormal) = +t, so stepping k -> kNext goes +theta around +t.
        // Wait: cross(t, normal) = binormal => (t, normal, binormal) is right-handed =>
        // (normal, binormal, t) is right-handed! Outward face normal points along +normal:
        // (b0 - a0) is +t, (a1 - a0) is +binormal; cross(+t, +binormal) = -normal, so
        // cross(+binormal, +t) = +normal => (a0, a1, b1) and (a0, b1, b0)!
        idx.push(a0, a1, b1, a0, b1, b0);
      }
    }

    if (!closed) {
      // Start cap: normal points along -t[0] => reverse winding (center, a1, a0).
      const startCenter = pushVertex(pts[0]!);
      const firstBase = ringBaseIndices[0]!;
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        idx.push(startCenter, firstBase + kNext, firstBase + k);
      }
      // End cap: normal points along +t[last] => forward winding (center, b0, b1).
      const endCenter = pushVertex(pts[ringCount - 1]!);
      const lastBase = ringBaseIndices[ringCount - 1]!;
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        idx.push(endCenter, lastBase + k, lastBase + kNext);
      }
    }
  }

  return {
    positionsMm: Float64Array.from(pos),
    indices: Uint32Array.from(idx),
    boundsMm: Number.isFinite(minX) ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null,
  };
}
