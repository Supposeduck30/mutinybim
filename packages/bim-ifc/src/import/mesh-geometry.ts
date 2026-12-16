import { triangulateProfileLoops, type ImportMesh, type ImportPoint } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import type { Frame } from "./frame";

/**
 * Exact triangle-mesh import for IFC 4 / IFC 4.3 tessellated and faceted BRep
 * representations (`IfcTriangulatedFaceSet`, `IfcTriangulatedIrregularNetwork`,
 * `IfcPolygonalFaceSet`, `IfcFacetedBrep`).
 *
 * Uses per-`StepFile` local-space template caching (`WeakMap`) so `IfcMappedItem`
 * instances (e.g. 9,238 sleepers or 4,020 bolts sharing one representation map)
 * parse & triangulate once in compact typed arrays, share index buffers, push only
 * 2 AABB corners to `outPoints`. Reuse never changes topology.
 */
type CachedLocalMesh = Pick<ImportMesh, "indices" | "closed"> & { readonly positionsMm: Float64Array };

const localMeshCache = new WeakMap<StepFile, Map<number, CachedLocalMesh | null>>();

function getFileCache(file: StepFile): Map<number, CachedLocalMesh | null> {
  let map = localMeshCache.get(file);
  if (!map) {
    map = new Map();
    localMeshCache.set(file, map);
  }
  return map;
}

function refEntity(file: StepFile, t: StepToken | undefined): ReadEntity | null {
  return t?.kind === "ref" ? (file.entities.get(t.id) ?? null) : null;
}

function numVal(t: StepToken | undefined): number | null {
  if (!t) return null;
  if (t.kind === "number") return t.value;
  if (t.kind === "typed") return numVal(t.value);
  return null;
}

function boolVal(t: StepToken | undefined): boolean | undefined {
  if (!t) return undefined;
  if (t.kind === "enum") {
    const u = t.value.toUpperCase();
    if (u === "T" || u === "TRUE") return true;
    if (u === "F" || u === "FALSE") return false;
  }
  return undefined;
}

function buildCachedLocalMesh(
  positionsMm: Float64Array,
  indices: Uint32Array,
  closed: boolean | undefined,
): CachedLocalMesh | null {
  if (positionsMm.length < 9 || indices.length < 3) return null;

  // A point list can serve several face sets. Keep only this mesh's vertices
  // after resolving PnIndex, so bounds and viewer origins agree with its faces.
  // Remap once per cached template, preserving vertex order and triangle winding.
  const remap = new Uint32Array(positionsMm.length / 3);
  let used = 0;
  for (const index of indices) {
    if (index >= remap.length) return null;
    if (!remap[index]) {
      remap[index] = 1;
      used++;
    }
  }
  if (used < 3) return null;
  const vertices = used === remap.length ? positionsMm : new Float64Array(used * 3);
  if (vertices !== positionsMm) {
    let next = 0;
    for (let i = 0; i < remap.length; i++) {
      if (!remap[i]) continue;
      remap[i] = next;
      for (let axis = 0; axis < 3; axis++) vertices[3 * next + axis] = positionsMm[3 * i + axis]!;
      next++;
    }
    for (let i = 0; i < indices.length; i++) indices[i] = remap[indices[i]!]!;
  }
  if (!vertices.every(Number.isFinite)) return null;
  return { positionsMm: vertices, indices, ...(closed !== undefined ? { closed } : {}) };
}

function instantiateCachedMesh(
  cached: CachedLocalMesh,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportMesh {
  const fx = frame.x;
  const fy = frame.y;
  const fz = frame.z;
  const fo = frame.o;
  const src = cached.positionsMm;
  const worldPos = new Float64Array(src.length);
  let wMinX = Infinity;
  let wMinY = Infinity;
  let wMinZ = Infinity;
  let wMaxX = -Infinity;
  let wMaxY = -Infinity;
  let wMaxZ = -Infinity;
  for (let i = 0; i < src.length; i += 3) {
    const lx = src[i]!;
    const ly = src[i + 1]!;
    const lz = src[i + 2]!;
    const wx = fo.x + fx.x * lx + fy.x * ly + fz.x * lz;
    const wy = fo.y + fx.y * lx + fy.y * ly + fz.y * lz;
    const wz = fo.z + fx.z * lx + fy.z * ly + fz.z * lz;
    worldPos[i] = wx;
    worldPos[i + 1] = wy;
    worldPos[i + 2] = wz;
    if (wx < wMinX) wMinX = wx;
    if (wx > wMaxX) wMaxX = wx;
    if (wy < wMinY) wMinY = wy;
    if (wy > wMaxY) wMaxY = wy;
    if (wz < wMinZ) wMinZ = wz;
    if (wz > wMaxZ) wMaxZ = wz;
  }
  if (Number.isFinite(wMinX)) {
    outPoints.push({ x: wMinX, y: wMinY, z: wMinZ }, { x: wMaxX, y: wMaxY, z: wMaxZ });
  }
  return {
    positionsMm: worldPos,
    indices: cached.indices,
    ...(cached.closed !== undefined ? { closed: cached.closed } : {}),
  };
}

function readLocalPointList3d(
  file: StepFile,
  token: StepToken | undefined,
  scale: number,
): Float64Array {
  const list = refEntity(file, token);
  const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
  const positionsMm = new Float64Array(coords.length * 3);
  // A point list can serve several products. Keep invalid slots in place so
  // they neither shift valid indices nor create a vertex at the origin.
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    const xyz = c?.kind === "list" && c.items.length === 3 ? c.items : undefined;
    for (let j = 0; j < 3; j++) positionsMm[3 * i + j] = (numVal(xyz?.[j]) ?? NaN) * scale;
  }
  return positionsMm;
}

/** Resolve a one-based face index through the optional PnIndex before
 * narrowing to a typed array. A malformed face invalidates its whole mesh. */
function pointIndex(positionsMm: Float64Array, map: StepToken | undefined) {
  return (item: StepToken | undefined): number => {
    const raw = numVal(item);
    if (raw === null || !Number.isInteger(raw) || raw < 1) return -1;
    const point = !map || map.kind === "null" ? raw : map.kind === "list" ? numVal(map.items[raw - 1]) : null;
    if (point === null || !Number.isInteger(point) || point < 1 || point > positionsMm.length / 3) return -1;
    const offset = 3 * (point - 1);
    return Number.isFinite(positionsMm[offset]) && Number.isFinite(positionsMm[offset + 1]) && Number.isFinite(positionsMm[offset + 2]) ? point - 1 : -1;
  };
}

/**
 * Triangulates a planar 3D polygon ring (indices into flat `positionsMm`) into
 * `outIndices`. Uses a constant-time split for triangles/quads and Newell-plane ear clipping
 * for arbitrary concave N-gons.
 */
function triangulatePolygonRing(
  ring: readonly number[],
  positionsMm: ArrayLike<number>,
  outIndices: number[],
  holes: readonly number[][] = [],
): boolean {
  const n = ring.length;
  if (n < 3) return false;
  if (n === 3 && !holes.length) {
    outIndices.push(ring[0]!, ring[1]!, ring[2]!);
    return true;
  }
  if (n === 4 && !holes.length) {
    // A planar quad's diagonal lies outside the polygon if the two triangle
    // normals oppose. Check AB × AC against AC × AD without allocating a projection.
    const a = ring[0]!, b = ring[1]!, c = ring[2]!, d = ring[3]!;
    const p = positionsMm;
    const x = p[3 * a]!, y = p[3 * a + 1]!, z = p[3 * a + 2]!;
    const bx = p[3 * b]! - x, by = p[3 * b + 1]! - y, bz = p[3 * b + 2]! - z;
    const cx = p[3 * c]! - x, cy = p[3 * c + 1]! - y, cz = p[3 * c + 2]! - z;
    const dx = p[3 * d]! - x, dy = p[3 * d + 1]! - y, dz = p[3 * d + 2]! - z;
    const alignment = (by * cz - bz * cy) * (cy * dz - cz * dy)
      + (bz * cx - bx * cz) * (cz * dx - cx * dz)
      + (bx * cy - by * cx) * (cx * dy - cy * dx);
    if (alignment < 0) outIndices.push(a, b, d, b, c, d);
    else outIndices.push(a, b, c, a, c, d);
    return true;
  }

  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const ia = ring[i]! * 3;
    const ib = ring[(i + 1) % n]! * 3;
    const ax = positionsMm[ia] ?? 0;
    const ay = positionsMm[ia + 1] ?? 0;
    const az = positionsMm[ia + 2] ?? 0;
    const bx = positionsMm[ib] ?? 0;
    const by = positionsMm[ib + 1] ?? 0;
    const bz = positionsMm[ib + 2] ?? 0;
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const anx = Math.abs(nx);
  const any = Math.abs(ny);
  const anz = Math.abs(nz);
  const dropAxis = anz >= anx && anz >= any ? 2 : any >= anx ? 1 : 0;
  const uOff = dropAxis === 0 ? 1 : 0;
  const vOff = dropAxis === 2 ? 1 : 2;
  if (holes.length) {
    const project = (loop: readonly number[]) => loop.map((id) => ({
      x: positionsMm[3 * id + uOff]!, y: positionsMm[3 * id + vOff]!, id,
    }));
    const triangles = triangulateProfileLoops(project(ring), holes.map(project));
    if (!triangles) return false;
    for (const id of triangles) outIndices.push(id);
    return true;
  }
  const u = new Float64Array(n);
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const base = ring[i]! * 3;
    u[i] = positionsMm[base + uOff] ?? 0;
    v[i] = positionsMm[base + vOff] ?? 0;
  }
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area2 += u[i]! * v[j]! - u[j]! * v[i]!;
  }
  const sign = area2 >= 0 ? 1 : -1;
  const cross2 = (ia: number, ib: number, ic: number): number =>
    sign * ((u[ib]! - u[ia]!) * (v[ic]! - v[ia]!) - (v[ib]! - v[ia]!) * (u[ic]! - u[ia]!));

  const left: number[] = [];
  for (let i = 0; i < n; i++) left.push(i);

  let guard = n * n;
  while (left.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < left.length; k++) {
      const ia = left[(k + left.length - 1) % left.length]!;
      const ib = left[k]!;
      const ic = left[(k + 1) % left.length]!;
      if (cross2(ia, ib, ic) <= 1e-9) continue;
      let contains = false;
      for (let m = 0; m < left.length; m++) {
        const ip = left[m]!;
        if (ip === ia || ip === ib || ip === ic) continue;
        if (cross2(ia, ib, ip) >= -1e-9 && cross2(ib, ic, ip) >= -1e-9 && cross2(ic, ia, ip) >= -1e-9) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      outIndices.push(ring[ia]!, ring[ib]!, ring[ic]!);
      left.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }

  if (left.length === 3) {
    outIndices.push(ring[left[0]!]!, ring[left[1]!]!, ring[left[2]!]!);
  } else if (left.length > 3) {
    for (let k = 1; k < left.length - 1; k++) {
      outIndices.push(ring[left[0]!]!, ring[left[k]!]!, ring[left[k + 1]!]!);
    }
  }
  return true;
}

/** Reads `IfcTriangulatedFaceSet` or `IfcTriangulatedIrregularNetwork` into an exact `ImportMesh`. */
export function readTriangulatedFaceSet(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportMesh | null {
  const cache = getFileCache(file);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const positionsMm = readLocalPointList3d(file, entity.args[0], scale);
    const vertexCount = positionsMm.length / 3;
    const coordIndex = entity.args[3];
    if (vertexCount < 3 || coordIndex?.kind !== "list") {
      cache.set(entity.id, null);
      return null;
    }
    const indexOf = pointIndex(positionsMm, entity.args[4]);
    const rawIndices: number[] = [];
    for (const tri of coordIndex.items) {
      if (tri.kind !== "list" || tri.items.length !== 3) {
        cache.set(entity.id, null);
        return null;
      }
      for (const item of tri.items) {
        const index = indexOf(item);
        if (index < 0) {
          cache.set(entity.id, null);
          return null;
        }
        rawIndices.push(index);
      }
    }
    cached = buildCachedLocalMesh(positionsMm, Uint32Array.from(rawIndices), boolVal(entity.args[2]));
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

/** Reads `IfcPolygonalFaceSet` into an exact triangulated `ImportMesh`. */
export function readPolygonalFaceSet(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportMesh | null {
  const cache = getFileCache(file);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const positionsMm = readLocalPointList3d(file, entity.args[0], scale);
    const vertexCount = positionsMm.length / 3;
    const facesTok = entity.args[2];
    if (vertexCount < 3 || facesTok?.kind !== "list") {
      cache.set(entity.id, null);
      return null;
    }
    const indexOf = pointIndex(positionsMm, entity.args[3]);
    const rawIndices: number[] = [];
    for (const fRef of facesTok.items) {
      const face = refEntity(file, fRef);
      const loop = (items: StepToken | undefined) => {
        const ring: number[] = [];
        if (items?.kind !== "list") return ring;
        for (const item of items.items) {
          const idx = indexOf(item);
          if (idx < 0) return [];
          ring.push(idx);
        }
        return ring;
      };
      const inner = face?.args[1];
      const holes = inner?.kind === "list" ? inner.items.map(loop) : [];
      if (face?.type === "IFCINDEXEDPOLYGONALFACEWITHVOIDS" && !holes.length) return null;
      if (!triangulatePolygonRing(loop(face?.args[0]), positionsMm, rawIndices, holes)) return null;
    }
    cached = buildCachedLocalMesh(positionsMm, Uint32Array.from(rawIndices), boolVal(entity.args[1]));
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

function appendFace(
  file: StepFile, bounds: readonly StepToken[], vertexOf: (tok: StepToken) => number | null,
  positions: number[], indices: number[],
): boolean {
  const rings: number[][] = [];
  for (const ref of bounds) {
    const bound = refEntity(file, ref);
    if (!bound) return false;
    const points = refEntity(file, bound.args[0])?.args[0];
    if (points?.kind !== "list") return false;
    const ring: number[] = [];
    for (const pt of points.items) {
      const index = vertexOf(pt);
      if (index === null) return false;
      ring.push(index);
    }
    if (boolVal(bound.args[1]) === false) ring.reverse();
    if (bound.type === "IFCFACEOUTERBOUND") rings.unshift(ring);
    else rings.push(ring);
  }
  return !!rings[0] && triangulatePolygonRing(rings[0], positions, indices, rings.slice(1));
}

/** Reads `IfcFacetedBrep` (closed shell of planar faces) into an exact triangulated `ImportMesh`. */
export function readFacetedBrep(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportMesh | null {
  const cache = getFileCache(file);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const shell = refEntity(file, entity.args[0]);
    const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faces.length === 0) {
      cache.set(entity.id, null);
      return null;
    }
    const rawPos: number[] = [];
    const rawIndices: number[] = [];
    const pointIndexByStepId = new Map<number, number>();

    const vertexOf = (ptTok: StepToken): number | null => {
      if (ptTok.kind !== "ref") return null;
      const hit = pointIndexByStepId.get(ptTok.id);
      if (hit !== undefined) return hit;
      const ptEnt = file.entities.get(ptTok.id);
      if (!ptEnt || ptEnt.type !== "IFCCARTESIANPOINT") return null;
      const c = ptEnt.args[0];
      if (c?.kind !== "list") return null;
      const idx = rawPos.length / 3;
      rawPos.push(
        (numVal(c.items[0]) ?? 0) * scale,
        (numVal(c.items[1]) ?? 0) * scale,
        (numVal(c.items[2]) ?? 0) * scale,
      );
      pointIndexByStepId.set(ptTok.id, idx);
      return idx;
    };

    for (const fRef of faces) {
      const face = refEntity(file, fRef);
      const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
      if (!appendFace(file, bounds, vertexOf, rawPos, rawIndices)) return null;
    }
    cached = buildCachedLocalMesh(Float64Array.from(rawPos), Uint32Array.from(rawIndices), true);
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

/** Reads `IfcShellBasedSurfaceModel` / `IfcFaceBasedSurfaceModel` (collection of open/closed face shells). */
export function readShellBasedSurfaceModel(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportMesh | null {
  const cache = getFileCache(file);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const shellsTok = entity.args[0];
    const shellRefs = shellsTok?.kind === "list" ? shellsTok.items : [];
    const rawPos: number[] = [];
    const rawIndices: number[] = [];
    const pointIndexByStepId = new Map<number, number>();

    const vertexOf = (ptTok: StepToken): number | null => {
      if (ptTok.kind !== "ref") return null;
      const hit = pointIndexByStepId.get(ptTok.id);
      if (hit !== undefined) return hit;
      const ptEnt = file.entities.get(ptTok.id);
      if (!ptEnt || ptEnt.type !== "IFCCARTESIANPOINT") return null;
      const c = ptEnt.args[0];
      if (c?.kind !== "list") return null;
      const idx = rawPos.length / 3;
      rawPos.push(
        (numVal(c.items[0]) ?? 0) * scale,
        (numVal(c.items[1]) ?? 0) * scale,
        (numVal(c.items[2]) ?? 0) * scale,
      );
      pointIndexByStepId.set(ptTok.id, idx);
      return idx;
    };

    for (const sRef of shellRefs) {
      const shell = refEntity(file, sRef);
      const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
      if (!faces.length) return null;
      for (const fRef of faces) {
        const face = refEntity(file, fRef);
        const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
        if (!appendFace(file, bounds, vertexOf, rawPos, rawIndices)) return null;
      }
    }
    cached = buildCachedLocalMesh(Float64Array.from(rawPos), Uint32Array.from(rawIndices), false);
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}
