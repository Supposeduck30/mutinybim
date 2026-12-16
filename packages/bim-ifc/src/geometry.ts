import { sweptDiskArcs, sweptDiskBends, tiltedZ, type ClassSolidPart, type SweptDiskPath, type Tilt, type Vec2 } from "@permitzip/bim-kernel";
import { $, bool, en, int, list, raw, real, stepReal, str, typed, type StepGraph, type StepRef, type StepValue } from "./step";

/**
 * Placements and simple bodies. Coordinates are millimetres (the project
 * length unit), plan x east, y north, z up, so kernel numbers cross as they
 * are. Bodies are extrusions (a box, a plan outline pushed up, a profile
 * swept along a run) or, for a modeled part or a library fitting, its real
 * shape as a triangulated face set. Anything without a size the kernel states gets a
 * placement and no body.
 */

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A swept profile's section: a rectangle (width, height) or a circle (diameter), mm. */
export type Section = { readonly width: number; readonly height: number } | { readonly diameter: number };

/**
 * One upright block of a body, as the kernel's solids state it: a plan outline from `z0` to `z1`.
 * A tilted end is a sloped plane through that height (a pitched roof); absent: level.
 */
export interface Block {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt0?: Tilt;
  readonly tilt1?: Tilt;
}

interface LinearFrame {
  readonly origin: Vec3;
  readonly tangent: Vec3;
  readonly lateral: Vec3;
  readonly up: Vec3;
}

function linearVector(frame: LinearFrame, v: Vec3): Vec3 {
  const along = (axis: Vec3) => v.x * axis.x + v.y * axis.y + v.z * axis.z;
  return { x: along(frame.tangent), y: along(frame.lateral), z: along(frame.up) };
}

/** Project a world point into a product's orthonormal linear placement. */
export function linearPoint(frame: LinearFrame, p: Vec3): Vec3 {
  const o = frame.origin;
  return linearVector(frame, { x: p.x - o.x, y: p.y - o.y, z: p.z - o.z });
}

const EPS = 1e-9;

function unit(v: Vec3): Vec3 | null {
  const n = Math.hypot(v.x, v.y, v.z);
  return n < EPS ? null : { x: v.x / n, y: v.y / n, z: v.z / n };
}

/** The part of `v` square to the unit vector `z`, as a unit vector. Null when `v` lies along `z`. */
function squareTo(v: Vec3, z: Vec3): Vec3 | null {
  const k = v.x * z.x + v.y * z.y + v.z * z.z;
  const s = { x: v.x - k * z.x, y: v.y - k * z.y, z: v.z - k * z.z };
  return Math.hypot(s.x, s.y, s.z) < 1e-6 ? null : unit(s);
}

/** A ring's signed plan area: positive when it runs counter-clockwise. */
function signedArea(ring: readonly Vec2[]): number {
  let s = 0;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length] ?? a;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/**
 * A counter-clockwise ring's face as triangles, index triples into `ring`, each counter-clockwise. Ear clipping,
 * so a concave outline works; every corner of the ring is kept. Empty when the ring can't be clipped (it crosses itself).
 */
function earClip(ring: readonly Vec2[]): number[] {
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const at = (i: number): Vec2 => ring[i] ?? { x: 0, y: 0 };
  const left = ring.map((_, i) => i);
  const out: number[] = [];
  while (left.length > 3) {
    let clipped = false;
    for (let k = 0; k < left.length && !clipped; k++) {
      const ia = left[(k + left.length - 1) % left.length] ?? 0;
      const ib = left[k] ?? 0;
      const ic = left[(k + 1) % left.length] ?? 0;
      const [a, b, c] = [at(ia), at(ib), at(ic)];
      if (cross(a, b, c) <= EPS) continue;
      const inside = left.some((j) => j !== ia && j !== ib && j !== ic && cross(a, b, at(j)) >= 0 && cross(b, c, at(j)) >= 0 && cross(c, a, at(j)) >= 0);
      if (inside) continue;
      out.push(ia, ib, ic);
      left.splice(k, 1);
      clipped = true;
    }
    if (!clipped) return [];
  }
  const [ia, ib, ic] = [left[0] ?? 0, left[1] ?? 0, left[2] ?? 0];
  if (cross(at(ia), at(ib), at(ic)) > EPS) out.push(ia, ib, ic);
  return out;
}

export class GeometryWriter {
  constructor(
    private readonly g: StepGraph,
    private readonly body: StepRef,
  ) {}

  point(p: Vec3): StepRef {
    return this.g.add("IFCCARTESIANPOINT", [list([real(p.x), real(p.y), real(p.z)])]);
  }

  point2(p: Vec2): StepRef {
    return this.g.add("IFCCARTESIANPOINT", [list([real(p.x), real(p.y)])]);
  }

  direction(v: Vec3): StepRef {
    return this.g.add("IFCDIRECTION", [list([real(v.x), real(v.y), real(v.z)])]);
  }

  direction2(v: Vec2): StepRef {
    return this.g.add("IFCDIRECTION", [list([real(v.x), real(v.y)])]);
  }

  /** A frame at `origin`; `axis` is local z, `ref` local x. Absent: the parent's. */
  axis(origin: Vec3, axis?: Vec3, ref?: Vec3): StepRef {
    return this.g.add("IFCAXIS2PLACEMENT3D", [this.point(origin), axis ? this.direction(axis) : $, ref ? this.direction(ref) : $]);
  }

  /** A frame turned `deg` counter-clockwise about z. */
  turned(origin: Vec3, deg: number): StepRef {
    if (Math.abs(deg % 360) < EPS) return this.axis(origin);
    const a = (deg * Math.PI) / 180;
    return this.axis(origin, { x: 0, y: 0, z: 1 }, { x: Math.cos(a), y: Math.sin(a), z: 0 });
  }

  /** One IfcDirection per distinct unit vector (to 1e-9), for the many frames that face the same few ways. */
  private readonly unitDirections = new Map<string, StepRef>();

  /** Drop cached direction handles created after a rolled-back `StepGraph.dropFrom(size)`. */
  dropFrom(size: number): void {
    for (const [key, ref] of this.unitDirections) if (ref.ref > size) this.unitDirections.delete(key);
  }

  private unitDirection(v: Vec3): StepRef {
    const r = (n: number) => Math.round(n * 1e9) / 1e9 + 0;
    const d = { x: r(v.x), y: r(v.y), z: r(v.z) };
    const key = `${d.x},${d.y},${d.z}`;
    let ref = this.unitDirections.get(key);
    if (!ref) this.unitDirections.set(key, (ref = this.direction(d)));
    return ref;
  }

  /**
   * A port's frame at `origin`: local z points along `out` (out of the element, along the connection).
   * Local x is square to it: `across` when given (a rectangular connector's width axis), else level and
   * to the left of `out` seen from above (z-up × out, the way a run's width lies), else +y for a plumb `out`.
   * No direction (`out` has no length): a frame at `origin` with the parent's axes.
   */
  facing(origin: Vec3, out: Vec3, across?: Vec3): StepRef {
    const z = unit(out);
    if (!z) return this.axis(origin);
    const square = (v: Vec3): Vec3 | null => squareTo(v, z);
    const x = (across ? square(across) : null) ?? (Math.abs(z.z) < 0.999 ? unit({ x: -z.y, y: z.x, z: 0 }) : null) ?? square({ x: 0, y: 1, z: 0 }) ?? square({ x: 1, y: 0, z: 0 });
    if (!x) return this.axis(origin);
    return this.g.add("IFCAXIS2PLACEMENT3D", [this.point(origin), this.unitDirection(z), this.unitDirection(x)]);
  }

  placement(relTo: StepRef | null, axis: StepRef): StepRef {
    return this.g.add("IFCLOCALPLACEMENT", [relTo ?? $, axis]);
  }

  private shape(...solids: StepRef[]): StepRef {
    const rep = this.g.add("IFCSHAPEREPRESENTATION", [this.body, str("Body"), str("SweptSolid"), list(solids)]);
    return this.g.add("IFCPRODUCTDEFINITIONSHAPE", [$, $, list([rep])]);
  }

  /**
   * A triangle mesh (a modeled part's solid, local millimetres) as an
   * `IfcTriangulatedFaceSet` in a Tessellation body. Corners round to 0.01 mm.
   * The schema's order is Coordinates, Normals, Closed, CoordIndex, PnIndex:
   * no normals are written, so `closed` is the third attribute.
   */
  mesh(positions: ArrayLike<number>, indices: ArrayLike<number>, closed: boolean): StepRef | null {
    if (indices.length < 3 || positions.length < 9) return null;
    return this.tessellated(this.faceSet(positions, indices, closed));
  }

  /**
   * Several triangle meshes as one Tessellation body with one
   * `IfcTriangulatedFaceSet` each, in the order given: the rigid pieces of a
   * part that moves stay separate items, so two that touch are never one
   * solid marked closed. A mesh with no triangle is left out. Null when none
   * is left.
   */
  meshes(parts: ReadonlyArray<{ readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }>, closed: boolean): StepRef | null {
    const sets = parts.filter((p) => p.indices.length >= 3 && p.positions.length >= 9).map((p) => this.faceSet(p.positions, p.indices, closed));
    return sets.length > 0 ? this.tessellated(...sets) : null;
  }

  /** One `IfcTriangulatedFaceSet`: corners (local mm, rounded to 0.01 mm) and zero-based triangle indices. */
  private faceSet(positions: ArrayLike<number>, indices: ArrayLike<number>, closed: boolean): StepRef {
    const r = (n: number) => stepReal(Math.round(n * 100) / 100);
    const coordParts: string[] = [];
    for (let i = 0; i + 2 < positions.length; i += 3) {
      coordParts.push(`(${r(positions[i] ?? 0)},${r(positions[i + 1] ?? 0)},${r(positions[i + 2] ?? 0)})`);
    }
    const triParts: string[] = [];
    for (let t = 0; t + 2 < indices.length; t += 3) {
      triParts.push(`(${(indices[t] ?? 0) + 1},${(indices[t + 1] ?? 0) + 1},${(indices[t + 2] ?? 0) + 1})`);
    }
    const pts = this.g.add("IFCCARTESIANPOINTLIST3D", [raw(`(${coordParts.join(",")})`), $]);
    return this.g.add("IFCTRIANGULATEDFACESET", [pts, $, bool(closed), raw(`(${triParts.join(",")})`), $]);
  }

  private tessellated(...faceSets: StepRef[]): StepRef {
    const rep = this.g.add("IFCSHAPEREPRESENTATION", [this.body, str("Body"), str("Tessellation"), list(faceSets)]);
    return this.g.add("IFCPRODUCTDEFINITIONSHAPE", [$, $, list([rep])]);
  }

  /**
   * One or more 3D circular swept paths as `IfcSweptDiskSolid` with `IfcIndexedPolyCurve`
   * (`IfcLineIndex` and 3-point `IfcArcIndex` spans or polygonal fillets) in an
   * `AdvancedSweptSolid` body representation — matching buildingSMART IFC 4.3 reinforcing
   * specifications. Preserve STEP precision for explicit arcs: rounding to 0.01 mm
   * can collapse a short trim or straighten its three defining points.
   */
  sweptDisks(paths: readonly SweptDiskPath[]): StepRef | null {
    const rounded = (n: number) => real(Math.round(n * 100) / 100);
    const solids: StepRef[] = [];
    for (const path of paths) {
      if (!(Number.isFinite(path.radiusMm) && path.radiusMm > EPS) || path.pointsMm.length < 2) continue;
      const arcs = sweptDiskArcs(path);
      // Span indices refer to the original stations, before polygonal cleanup.
      const bends = arcs.length ? null : sweptDiskBends(path);
      const clean = bends?.verts ?? path.pointsMm;
      // Millimetre coordinates rounded to hundredths distort a shallow arc
      // reconstructed from three control points. Keep its tangent positions.
      const r = arcs.length ? real : bends?.filleted ? (v: number) => real(Math.round(v * 1e7) / 1e7) : rounded;
      if (clean.length < 2) continue;
      const closed = Boolean(path.closed) && clean.length >= 3;

      const coords: Vec3[] = [];
      const addPt = (p: Vec3): number => {
        const last = coords[coords.length - 1];
        if (bends && last && Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) <= 1e-3) return coords.length;
        coords.push(p);
        return coords.length;
      };
      const segments: StepValue[] = [];

      if (!bends) {
        // A closed source may already include its first station at the end.
        const first = clean[0]!;
        const last = clean.at(-1)!;
        const repeated = arcs.at(-1)!.end < clean.length && Math.hypot(first.x - last.x, first.y - last.y, first.z - last.z) <= EPS;
        const stop = closed && !repeated ? clean.length : clean.length - 1;
        let cursor = 0;
        let index = addPt(first);
        const station = (i: number) => closed && i === stop ? 1 : addPt(clean[i]!);
        // Keep a contiguous straight run in one line index and reuse its last index at the join.
        const straightTo = (end: number) => {
          if (cursor === end) return;
          const line = [int(index)];
          while (cursor < end) {
            index = station(++cursor);
            line.push(int(index));
          }
          segments.push(typed("IFCLINEINDEX", list(line)));
        };
        const arcTo = (middle: Vec3, end: Vec3 | null) => {
          const via = addPt(middle);
          const next = end ? addPt(end) : 1;
          segments.push(typed("IFCARCINDEX", list([int(index), int(via), int(next)])));
          index = next;
        };
        for (const arc of arcs) {
          straightTo(arc.start);
          const end = closed && arc.end === stop ? null : clean[arc.end]!;
          if (arc.sweepRad === 2 * Math.PI) {
            // A single IfcArcIndex needs three distinct points. Exact quadrants
            // give two semicircles even when the original sample count is odd.
            arcTo(arc.at(Math.PI / 2), arc.at(Math.PI));
            arcTo(arc.at(3 * Math.PI / 2), end);
          } else {
            arcTo(clean[Math.floor((arc.start + arc.end) / 2)]!, end);
          }
          cursor = arc.end;
        }
        straightTo(stop);
      } else if (!bends.filleted) {
        const idxList: StepValue[] = [];
        for (const p of clean) idxList.push(int(addPt(p)));
        if (closed) idxList.push(int(1));
        segments.push(typed("IFCLINEINDEX", list(idxList)));
      } else {
        const n = clean.length;
        let prevIdx: number | null = null;
        let firstIdx: number | null = null;
        for (let i = 0; i < n; i++) {
          const bend = bends.filletAt(i);
          if (!bend) {
            const idx = addPt(clean[i]!);
            if (prevIdx !== null && prevIdx !== idx) segments.push(typed("IFCLINEINDEX", list([int(prevIdx), int(idx)])));
            if (firstIdx === null) firstIdx = idx;
            prevIdx = idx;
            continue;
          }
          const { tIn, tOut, center, uVec, vVec, effRadius, sweepRad } = bend;
          const u = effRadius * Math.cos(sweepRad / 2);
          const v = effRadius * Math.sin(sweepRad / 2);
          const mid = { x: center.x + uVec.x * u + vVec.x * v, y: center.y + uVec.y * u + vVec.y * v, z: center.z + uVec.z * u + vVec.z * v };
          const iIn = addPt(tIn);
          if (prevIdx !== null && prevIdx !== iIn) segments.push(typed("IFCLINEINDEX", list([int(prevIdx), int(iIn)])));
          if (firstIdx === null) firstIdx = iIn;
          const iMid = addPt(mid);
          // Tangent bends can consume the entire closing edge. Reuse the
          // first station rather than appending a zero-length closing line.
          const first: Vec3 | undefined = closed && i === n - 1 ? coords[firstIdx - 1] : undefined;
          const iOut: number = first && Math.hypot(tOut.x - first.x, tOut.y - first.y, tOut.z - first.z) <= 1e-3
            ? firstIdx : addPt(tOut);
          segments.push(typed("IFCARCINDEX", list([int(iIn), int(iMid), int(iOut)])));
          prevIdx = iOut;
        }
        if (closed && prevIdx !== null && firstIdx !== null && prevIdx !== firstIdx) {
          segments.push(typed("IFCLINEINDEX", list([int(prevIdx), int(firstIdx)])));
        }
      }

      if (coords.length < 2 || segments.length === 0) continue;
      const pointList = this.g.add("IFCCARTESIANPOINTLIST3D", [list(coords.map((p) => list([r(p.x), r(p.y), r(p.z)]))), $]);
      const directrix = this.g.add("IFCINDEXEDPOLYCURVE", [pointList, list(segments), bool(false)]);
      solids.push(this.g.add("IFCSWEPTDISKSOLID", [directrix, r(path.radiusMm), $, $, $]));
    }
    if (solids.length === 0) return null;
    const rep = this.g.add("IFCSHAPEREPRESENTATION", [this.body, str("Body"), str("AdvancedSweptSolid"), list(solids)]);
    return this.g.add("IFCPRODUCTDEFINITIONSHAPE", [$, $, list([rep])]);
  }

  /** `along`: the push in the profile's own frame. Absent: straight out of its plane. */
  private extrude(profile: StepRef, position: StepRef, depth: number, along: Vec3 = { x: 0, y: 0, z: 1 }): StepRef {
    return this.g.add("IFCEXTRUDEDAREASOLID", [profile, position, this.direction(along), real(depth)]);
  }

  private rectangle(w: number, h: number, centre: Vec2 = { x: 0, y: 0 }): StepRef {
    const pos = this.g.add("IFCAXIS2PLACEMENT2D", [this.point2(centre), $]);
    return this.g.add("IFCRECTANGLEPROFILEDEF", [en("AREA"), $, pos, real(w), real(h)]);
  }

  /** An axis-aligned box in the element's own frame, from its lowest corner up. Null when any side is not positive. */
  box(min: Vec3, max: Vec3): StepRef | null {
    const item = this.boxItem(min, max);
    return item && this.shape(item);
  }

  private boxItem(min: Vec3, max: Vec3): StepRef | null {
    const sx = max.x - min.x;
    const sy = max.y - min.y;
    const sz = max.z - min.z;
    if (!(sx > EPS && sy > EPS && sz > EPS)) return null;
    const profile = this.rectangle(sx, sy);
    return this.extrude(profile, this.axis({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: min.z }), sz);
  }

  /** Registered rectangular frame and glass parts in the opening's local coordinates. */
  glazedOpening(parts: readonly ClassSolidPart[], origin: Vec3, angleDeg: number): StepRef | null {
    if (!parts.some((p) => p.look === "glazing")) return null;
    const a = angleDeg * Math.PI / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const boxes = [];
    for (const { shape, look } of parts) {
      if (shape.form !== "prism" || shape.outline.length !== 4) return null;
      const xs = shape.outline.map((p) => (p.x - origin.x) * c + (p.y - origin.y) * s);
      const ys = shape.outline.map((p) => (p.y - origin.y) * c - (p.x - origin.x) * s);
      const min = { x: Math.min(...xs), y: Math.min(...ys), z: shape.z0 - origin.z };
      const max = { x: Math.max(...xs), y: Math.max(...ys), z: shape.z1 - origin.z };
      if (max.x - min.x <= EPS || max.y - min.y <= EPS || max.z - min.z <= EPS) return null;
      const between = (v: number, lo: number, hi: number) => v > lo + 1e-5 && v < hi - 1e-5;
      if (xs.some((x) => between(x, min.x, max.x)) || ys.some((y) => between(y, min.y, max.y))) return null;
      boxes.push({ min, max, glass: look === "glazing" });
    }
    // The native look distinguishes clear and opaque parts. These presentation
    // styles carry that distinction without inventing optical property values.
    const style = (rgb: number[], transparency: number) => {
      const colour = this.g.add("IFCCOLOURRGB", [$, ...rgb.map(real)]);
      const shade = this.g.add("IFCSURFACESTYLESHADING", [colour, real(transparency)]);
      return this.g.add("IFCSURFACESTYLE", [$, en("BOTH"), list([shade])]);
    };
    const glass = style([0.55, 0.8, 0.92], 0.72);
    const frame = style([0.12, 0.12, 0.12], 0);
    return this.shape(...boxes.map((box) => {
      const item = this.boxItem(box.min, box.max)!;
      this.g.add("IFCSTYLEDITEM", [item, list([box.glass ? glass : frame]), $]);
      return item;
    }));
  }

  /** A plan outline's distinct corners, without a repeated closing point. Null for fewer than three. */
  private ring(outline: readonly Vec2[]): readonly Vec2[] | null {
    const pts = outline.filter((p, i) => i === 0 || Math.hypot(p.x - (outline[i - 1]?.x ?? 0), p.y - (outline[i - 1]?.y ?? 0)) > EPS);
    const closedAlready = pts.length > 1 && Math.hypot((pts[0]?.x ?? 0) - (pts[pts.length - 1]?.x ?? 0), (pts[0]?.y ?? 0) - (pts[pts.length - 1]?.y ?? 0)) <= EPS;
    const ring = closedAlready ? pts.slice(0, -1) : pts;
    return ring.length < 3 ? null : ring;
  }

  private closedPolyline(ring: readonly Vec2[]): StepRef {
    const points: StepValue[] = [...ring, ...ring.slice(0, 1)].map((p) => this.point2(p));
    return this.g.add("IFCPOLYLINE", [list(points)]);
  }

  /**
   * A plan outline pushed up from `z` by `depth`, less any `holes` cut through it.
   * Null for fewer than three points or no depth; a hole with fewer than three points is left out.
   */
  prism(outline: readonly Vec2[], z: number, depth: number, holes: readonly (readonly Vec2[])[] = []): StepRef | null {
    const ring = this.ring(outline);
    if (!ring || !(depth > EPS)) return null;
    const curve = this.closedPolyline(ring);
    const voids = holes.flatMap((h) => {
      const inner = this.ring(h);
      return inner ? [this.closedPolyline(inner)] : [];
    });
    const profile = voids.length > 0 ? this.g.add("IFCARBITRARYPROFILEDEFWITHVOIDS", [en("AREA"), $, curve, list(voids)]) : this.g.add("IFCARBITRARYCLOSEDPROFILEDEF", [en("AREA"), $, curve]);
    return this.shape(this.extrude(profile, this.axis({ x: 0, y: 0, z }), depth));
  }

  /**
   * Several upright blocks as one body (a roof left in pieces round its openings, a stair's steps), each an extrusion.
   * A level block is its outline pushed up. A block whose bottom and top slope alike (a pitched roof) is its sloped
   * bottom face pushed straight up, so its sides stay upright. A block with fewer than three corners or no height is
   * left out. Null when none is left.
   *
   * When a block's bottom and top slope differently (a grading surface's triangle over its flat base), no extrusion
   * is that shape: the body is then a Tessellation instead, each block a closed triangulated face set of its bottom
   * and top faces and upright sides, the same corners the 3D view draws.
   */
  blocks(blocks: readonly Block[], linear?: LinearFrame): StepRef | null {
    const slopesDiffer = (b: Block) => {
      const r0 = b.tilt0?.rise ?? { x: 0, y: 0 };
      const r1 = b.tilt1?.rise ?? { x: 0, y: 0 };
      return Math.abs(r0.x - r1.x) > EPS || Math.abs(r0.y - r1.y) > EPS;
    };
    if (blocks.some(slopesDiffer)) return this.blockMeshes(blocks, linear);
    const solids: StepRef[] = [];
    for (const b of blocks) {
      const ring = this.ring(b.outline);
      const first = ring?.[0];
      if (!ring || !first) continue;
      const rise = b.tilt0?.rise ?? { x: 0, y: 0 };
      const base = tiltedZ(b.z0, b.tilt0, first);
      const depth = tiltedZ(b.z1, b.tilt1, first) - base;
      if (!(depth > EPS)) continue;
      if (Math.abs(rise.x) <= EPS && Math.abs(rise.y) <= EPS) {
        // An upright mast stays vertical even when its alignment slopes. The
        // extrusion axes are world up and east expressed in the local frame.
        const dz = base - (linear?.origin.z ?? 0);
        const position = linear ? this.axis(
          { x: dz * linear.tangent.z, y: dz * linear.lateral.z, z: dz * linear.up.z },
          { x: linear.tangent.z, y: linear.lateral.z, z: linear.up.z },
          { x: linear.tangent.x, y: linear.lateral.x, z: linear.up.x },
        ) : this.axis({ x: 0, y: 0, z: base });
        const outline = linear ? ring.map((p) => ({ x: p.x - linear.origin.x, y: p.y - linear.origin.y })) : ring;
        solids.push(this.extrude(this.g.add("IFCARBITRARYCLOSEDPROFILEDEF", [en("AREA"), $, this.closedPolyline(outline)]), position, depth));
        continue;
      }
      // The sloped face's own frame, at its first corner: z square to the slope, x up the slope over plan x.
      const z = unit({ x: -rise.x, y: -rise.y, z: 1 });
      const x = unit({ x: 1, y: 0, z: rise.x });
      if (!z || !x) continue;
      const y = { x: z.y * x.z - z.z * x.y, y: z.z * x.x - z.x * x.z, z: z.x * x.y - z.y * x.x };
      const inFace = ring.map((p) => {
        const d = { x: p.x - first.x, y: p.y - first.y, z: rise.x * (p.x - first.x) + rise.y * (p.y - first.y) };
        return { x: d.x * x.x + d.y * x.y + d.z * x.z, y: d.x * y.x + d.y * y.y + d.z * y.z };
      });
      const profile = this.g.add("IFCARBITRARYCLOSEDPROFILEDEF", [en("AREA"), $, this.closedPolyline(inFace)]);
      // Straight up, said in the face's frame.
      const corner = { x: first.x, y: first.y, z: base };
      const placement = linear
        ? this.axis(linearPoint(linear, corner), linearVector(linear, z), linearVector(linear, x))
        : this.axis(corner, z, x);
      solids.push(this.extrude(profile, placement, depth, { x: x.z, y: y.z, z: z.z }));
    }
    return solids.length > 0 ? this.shape(...solids) : null;
  }

  /**
   * Blocks as closed triangulated face sets, one per block, faces turned outward: the bottom face (its corners at
   * `z0` through `tilt0`), the top face (`z1` through `tilt1`) and one upright quad per side. A block with fewer than
   * three corners, or whose top is not above its bottom at every corner, is left out. Null when none is left.
   */
  private blockMeshes(blocks: readonly Block[], linear?: LinearFrame): StepRef | null {
    const sets: StepRef[] = [];
    for (const b of blocks) {
      const found = this.ring(b.outline);
      if (!found) continue;
      // Counter-clockwise from above, so the faces below turn outward.
      const ring = signedArea(found) < 0 ? [...found].reverse() : found;
      const n = ring.length;
      const bottom = ring.map((p) => tiltedZ(b.z0, b.tilt0, p));
      const top = ring.map((p) => tiltedZ(b.z1, b.tilt1, p));
      if (!ring.every((_, i) => (top[i] ?? 0) - (bottom[i] ?? 0) > EPS)) continue;
      const cap = earClip(ring);
      if (cap.length === 0) continue;
      // Corners 0..n-1 the bottom face, n..2n-1 the top face.
      const positions: number[] = [];
      for (const heights of [bottom, top]) {
        for (const [i, p] of ring.entries()) {
          const z = heights[i] ?? 0;
          if (linear) {
            const local = linearPoint(linear, { x: p.x, y: p.y, z });
            positions.push(local.x, local.y, local.z);
          } else positions.push(p.x, p.y, z);
        }
      }
      const indices: number[] = [];
      for (let t = 0; t + 2 < cap.length; t += 3) {
        const [a, c, d] = [cap[t] ?? 0, cap[t + 1] ?? 0, cap[t + 2] ?? 0];
        indices.push(a, d, c); // bottom, facing down
        indices.push(n + a, n + c, n + d); // top, facing up
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        indices.push(i, j, n + j, i, n + j, n + i);
      }
      sets.push(this.faceSet(positions, indices, true));
    }
    return sets.length > 0 ? this.tessellated(...sets) : null;
  }

  /** A wall-like slab of plan length `length` along local x, `thickness` across, `height` up. */
  strip(length: number, thickness: number, height: number): StepRef | null {
    if (!(length > EPS && thickness > EPS && height > EPS)) return null;
    return this.shape(this.extrude(this.rectangle(length, thickness, { x: length / 2, y: 0 }), this.axis({ x: 0, y: 0, z: 0 }), height));
  }

  /**
   * One profile swept from `start` to `end`, as a solid. Null when it has no length or its section has no size.
   * The profile's own x (a rectangle's width) is level and to the left of travel seen from above. A sweep too steep
   * for that to be trusted (within about 26 degrees of plumb) lies along `across` instead, made square to the sweep;
   * with none given it takes a fixed direction, which suits a circle and nothing that has a width of its own.
   */
  private sweptSolid(start: Vec3, end: Vec3, section: Section, across?: Vec3, wall?: number): StepRef | null {
    const d = unit({ x: end.x - start.x, y: end.y - start.y, z: end.z - start.z });
    const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    if (!d || !(length > EPS)) return null;
    const steep = Math.abs(d.z) > 0.9;
    const up = steep ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
    const ref = (steep && across ? squareTo(across, d) : null) ?? unit({ x: up.y * d.z - up.z * d.y, y: up.z * d.x - up.x * d.z, z: up.x * d.y - up.y * d.x });
    if (!ref) return null;
    let profile: StepRef;
    if ("diameter" in section) {
      if (!(section.diameter > EPS)) return null;
      // A hollow section's wall is thinner than its radius (the schema's own rule).
      if (wall !== undefined && !(wall > EPS && wall < section.diameter / 2 - EPS)) return null;
      const pos = this.g.add("IFCAXIS2PLACEMENT2D", [this.point2({ x: 0, y: 0 }), $]);
      profile = wall === undefined ? this.g.add("IFCCIRCLEPROFILEDEF", [en("AREA"), $, pos, real(section.diameter / 2)]) : this.g.add("IFCCIRCLEHOLLOWPROFILEDEF", [en("AREA"), $, pos, real(section.diameter / 2), real(wall)]);
    } else {
      if (!(section.width > EPS && section.height > EPS)) return null;
      if (wall !== undefined && !(wall > EPS && wall < section.width / 2 - EPS && wall < section.height / 2 - EPS)) return null;
      if (wall === undefined) profile = this.rectangle(section.width, section.height);
      else {
        const pos = this.g.add("IFCAXIS2PLACEMENT2D", [this.point2({ x: 0, y: 0 }), $]);
        profile = this.g.add("IFCRECTANGLEHOLLOWPROFILEDEF", [en("AREA"), $, pos, real(section.width), real(section.height), real(wall), $, $]);
      }
    }
    return this.extrude(profile, this.axis(start, d, ref), length);
  }

  /**
   * A hollow section swept from `start` to `end`, in the parent frame: a wrap or a liner along a run. `section` is its
   * outside and `wall` its thickness; `across` as for `sweep`. Null when the run has no length or the wall isn't
   * thinner than half the section.
   */
  sweepHollow(start: Vec3, end: Vec3, section: Section, wall: number, across?: Vec3): StepRef | null {
    const solid = this.sweptSolid(start, end, section, across, wall);
    return solid ? this.shape(solid) : null;
  }

  /**
   * A profile swept from `start` to `end` (a duct or pipe run), in the parent frame.
   * `section` is a rectangle (width, height) or a circle (diameter). Null when the run has no length.
   * `across`: the way a rectangle's width lies (the kernel's width axis for the run). A riser or a steep run needs
   * it: nothing else says which way a plumb duct is turned. A level or gently sloped run lies level without it.
   */
  sweep(start: Vec3, end: Vec3, section: Section, across?: Vec3): StepRef | null {
    const solid = this.sweptSolid(start, end, section, across);
    return solid ? this.shape(solid) : null;
  }

  /** One open rectangular section extruded along a level path, with no top lid. */
  sweepOpenSection(start: Vec3, end: Vec3, width: number, height: number, wall: number): StepRef | null {
    const dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy);
    if (Math.abs(end.z - start.z) > 0.01 || length <= EPS || wall <= EPS || wall >= height || 2 * wall >= width) return null;
    const x = width / 2, y = height / 2;
    const outline = [
      { x: -x, y: -y }, { x, y: -y }, { x, y }, { x: x - wall, y },
      { x: x - wall, y: -y + wall }, { x: -x + wall, y: -y + wall }, { x: -x + wall, y }, { x: -x, y },
    ];
    const profile = this.g.add("IFCARBITRARYCLOSEDPROFILEDEF", [en("AREA"), $, this.closedPolyline(outline)]);
    return this.shape(this.extrude(profile, this.axis(start, { x: dx / length, y: dy / length, z: 0 },
      { x: -dy / length, y: dx / length, z: 0 }), length));
  }

  /**
   * Several swept profiles as one body (a fitting drawn as a leg to each of its ports).
   * A leg with no length or no section is left out; null when none is left. `across`: as for `sweep`.
   */
  legs(legs: readonly { readonly start: Vec3; readonly end: Vec3; readonly section: Section; readonly across?: Vec3 }[]): StepRef | null {
    const solids = legs.flatMap((l) => this.sweptSolid(l.start, l.end, l.section, l.across) ?? []);
    return solids.length > 0 ? this.shape(...solids) : null;
  }
}
