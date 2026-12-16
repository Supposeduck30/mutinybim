import { MESH_GEOMETRY, OUTLINE_WITH_HOLES, polygonAreaAndCentroid, sweptDiskArcs, sweptDiskBends, sweptDiskBoundsMm, type ImportExtrusion, type ImportMesh, type ImportPoint, type ImportSweptDisk, type SweptDiskArc } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { notchedPrismFromFaces, type NotchedPrismFace } from "./notched-prism";
import { cappedPrism, clipTopCut, withTopCut } from "./top-cuts";
import { readFacetedBrep, readPolygonalFaceSet, readShellBasedSurfaceModel, readTriangulatedFaceSet } from "./mesh-geometry";
import { resolveAxis2PlacementLinear, type AlignmentCurveCache } from "./alignment-reader";
import { readDirectrixSweptAreaSolid, readSectionedSolidHorizontal } from "./sectioned-solid-reader";
import { add, apply, compose, IDENTITY, mul, rotate, type Frame } from "./frame";

export { apply, compose, hostFrame, IDENTITY, rotate, type Frame } from "./frame";

/**
 * Placements and the solids the importer reads exactly (round 9 I9): local
 * placements, extruded area solids of rectangle, circle and polyline
 * profiles (and the bounding rectangle of a standard steel section), mapped
 * items, bounding boxes, the bounds of meshes, a wall's or a slab's brep
 * that is an upright prism (holes and all) and a beam's brep that is a prism
 * along its length (as that extrusion), and a space's footprint inside its
 * bounding box (as that outline pushed up the box). Everything else is
 * reported in words and kept on the linked model.
 */

/** What to read beyond the bounds of a mesh. */
export interface ReadShapeOptions {
  /** Product axes for bounding circular extrusions in placement coordinates as well as world coordinates. */
  readonly boundsFrame?: Frame;
  /**
   * Read a faceted brep that is one footprint pushed straight up as that extrusion (see `meshPrism`). For walls and
   * slabs only: a brep beam or a lying member is upright too, and reading it as a vertical prism would turn it on its end.
   */
  readonly meshPrisms?: boolean;
  /**
   * Read a faceted brep that is one section pushed straight along its longest edge as that extrusion (see
   * `meshPrismAlong`). For beams: a beam's length is its longest edge, whichever way it lies.
   */
  readonly meshPrismsAlong?: boolean;
  /**
   * When the shape is only a bounding box, read its FootPrint (one closed polyline inside that box) as the outline
   * pushed up the box's height (see `footprintPrism`). For spaces: ArchiCAD writes zones as a box and a footprint.
   */
  readonly footprints?: boolean;
  /**
   * With `meshPrisms`: a brep that isn't such a prism only because thin horizontal slots are cut into it reads as the
   * prism without them (see `slottedPrism`). For walls: ArchiCAD writes some with 3 mm slots cut into them.
   */
  readonly slottedPrisms?: boolean;
  /**
   * With `meshPrisms`: a brep that isn't such a prism only because shallow notches, slots or rebates are cut into it
   * (each within `MESH_NOTCH_DEPTH_MM` and 20% of slab thickness, together at most `MESH_NOTCH_VOLUME` of it) reads as its
   * outline pushed up (see `notchedPrism`). For slabs: ArchiCAD cuts insulated flat roofs and floor fields so.
   */
  readonly notchedPrisms?: boolean;
  /**
   * Read planes cutting an upright solid's top (a half-space clipping it, or a brep's top faces) as its top cuts
   * (`ImportTopCut`, see `top-cuts.ts`). For walls: a wall's body profile keeps a top that isn't level.
   */
  readonly topCuts?: boolean;
}

/** A footprint corner may stand this far outside its bounding box, mm. */
const FOOTPRINT_IN_BOX_MM = 1;

/** Corners at the same height, or on the same upright face, to this, mm. */
const MESH_PRISM_MM = 0.5;
/** Breps with more faces than this aren't searched for a prism (the outline search is quadratic). */
const MESH_PRISM_MAX_FACES = 256;
/** A slot `slottedPrism` leaves out is no higher than this, mm, from its floor to its ceiling. */
const MESH_SLOT_MM = 20;

/** Maximum gap between the endpoints of a closed directrix in world millimetres. */
const CURVE_CLOSE_MM = 1e-2;

const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: ImportPoint): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 0 ? mul(a, 1 / l) : a;
};

export interface ShapeReading {
  readonly extrusions: ImportExtrusion[];
  /** A partial set would understate the quantity of bars or tendons. */
  incompleteDisks?: boolean;
  /** Held apart from points so each coordinate frame can bound the analytic bends. */
  readonly sweptDisks: ImportSweptDisk[];
  readonly meshes: ImportMesh[];
  /** These diagonal endpoints are extrema only in world axes, not vertices of the mesh. */
  readonly meshWorldCorners: ImportPoint[];
  readonly points: ImportPoint[];
  unread: string | null;
  /** An outline with holes was read, holes and all. Only that: `unread` says anything else that wasn't read. */
  holed?: boolean;
  /** Planes cutting a solid's top were read as its top cuts. Only that: `unread` says anything else that wasn't read. */
  topCut?: boolean;
}

export function numberList(token: StepToken | undefined, dimensions: 2 | 3): token is { readonly kind: "list"; readonly items: readonly Extract<StepToken, { kind: "number" }>[] } {
  return token?.kind === "list" && token.items.length === dimensions && token.items.every((v) => v.kind === "number" && Number.isFinite(v.value));
}

function diskSense(token: StepToken | undefined): boolean | null {
  const value = token?.kind === "enum" ? token.value.toUpperCase() : "";
  return value === "T" ? true : value === "F" ? false : null;
}

function diskGap(a: ImportPoint, b: ImportPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

interface DiskCurve {
  readonly points: ImportPoint[];
  readonly closed: boolean;
  readonly arcs?: readonly SweptDiskArc[];
}

/** A circle and its swept cross-section remain circular only under a similarity transform. */
function diskScale({ x, y, z }: Frame): number | null {
  const xx = dot(x, x);
  const tolerance = xx * 1e-9;
  if (!(xx > 0 && Number.isFinite(xx)) || ![dot(y, y) - xx, dot(z, z) - xx, dot(x, y), dot(y, z), dot(z, x)].every((n) => Math.abs(n) <= tolerance)) return null;
  return Math.sqrt(xx);
}

interface DiskTrim {
  readonly point?: ImportPoint;
  readonly dimensions?: 2 | 3;
  readonly param?: number;
}

/** Reads entity graph geometry in file units times `scale` (mm per file unit). */
export class GeometryReader {
  private readonly placements = new Map<number, Frame | null>();
  private readonly measuredPlacements = new Map<number, boolean>();
  readonly curveCache: AlignmentCurveCache = new Map();

  constructor(
    readonly file: StepFile,
    readonly scale: number,
    private readonly angleScale: () => number | null = () => 1,
  ) {}

  entity(t: StepToken | undefined): ReadEntity | null {
    return t?.kind === "ref" ? (this.file.entities.get(t.id) ?? null) : null;
  }

  num(t: StepToken | undefined): number | null {
    if (!t) return null;
    if (t.kind === "number") return t.value;
    if (t.kind === "typed") return this.num(t.value);
    return null;
  }

  point(t: StepToken | undefined): ImportPoint | null {
    const e = this.entity(t);
    if (!e || e.type !== "IFCCARTESIANPOINT") return null;
    const c = e.args[0];
    if (c?.kind !== "list") return null;
    const [x, y, z] = c.items.map((i) => this.num(i) ?? 0);
    return { x: (x ?? 0) * this.scale, y: (y ?? 0) * this.scale, z: (z ?? 0) * this.scale };
  }

  direction(t: StepToken | undefined, fallback: ImportPoint): ImportPoint {
    const e = this.entity(t);
    if (!e || e.type !== "IFCDIRECTION") return fallback;
    const c = e.args[0];
    if (c?.kind !== "list") return fallback;
    const [x, y, z] = c.items.map((i) => this.num(i) ?? 0);
    return norm({ x: x ?? 0, y: y ?? 0, z: z ?? 0 });
  }

  /** IfcAxis2Placement3D / 2D / Linear as a frame (absent: identity). */
  axis2(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e) return IDENTITY;
    if (e.type === "IFCAXIS2PLACEMENTLINEAR") {
      return resolveAxis2PlacementLinear(this.file, e, this.scale, this.curveCache) ?? IDENTITY;
    }
    const o = this.point(e.args[0]) ?? { x: 0, y: 0, z: 0 };
    if (e.type === "IFCAXIS2PLACEMENT2D") {
      const x = this.direction(e.args[1], { x: 1, y: 0, z: 0 });
      return { o, x, y: { x: -x.y, y: x.x, z: 0 }, z: { x: 0, y: 0, z: 1 } };
    }
    const z = this.direction(e.args[1], { x: 0, y: 0, z: 1 });
    const ref = this.direction(e.args[2], Math.abs(z.x) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    const x = norm(add(ref, mul(z, -dot(ref, z))));
    return { o, x, y: cross(z, x), z };
  }

  /** Spatial levels may lack a placement. A product must distinguish that default from a resolved frame. */
  placement(t: StepToken | undefined): Frame {
    return this.resolvedPlacement(t) ?? IDENTITY;
  }

  /** Resolve the entire chain once. A failed relative placement must never inherit its parent's coordinates. */
  resolvedPlacement(t: StepToken | undefined, depth = 0): Frame | null {
    const e = this.entity(t);
    if (!e || (e.type !== "IFCLOCALPLACEMENT" && e.type !== "IFCLINEARPLACEMENT")) return null;
    const memo = this.placements.get(e.id);
    if (memo !== undefined) return memo;
    if (depth >= 64) return null;
    this.placements.set(e.id, null); // A cycle cannot supply a world frame.
    const parent = e.args[0]?.kind === "null" ? IDENTITY : this.resolvedPlacement(e.args[0], depth + 1);
    if (!parent) return null;
    const relative = this.entity(e.args[1]);
    let frame: Frame | null = null;
    if (e.type === "IFCLOCALPLACEMENT") {
      const dimensions = relative?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
      if (this.readsAxisPlacement(e.args[1], dimensions)) frame = this.axis2(e.args[1]);
    } else if (this.readsAxisPlacement(e.args[2], 3)) {
      // An exact Cartesian frame can accompany a sampled alignment.
      frame = this.axis2(e.args[2]);
    } else if (relative) {
      frame = resolveAxis2PlacementLinear(this.file, relative, this.scale, this.curveCache);
    }
    if (!frame) return null;
    const world = compose(parent, frame);
    if (![world.o, world.x, world.y, world.z].every(v => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z))) return null;
    this.placements.set(e.id, world);
    return world;
  }

  /** Evidence only: do not attest a centre if reading the placement could have substituted an identity or default frame. */
  readsLocalPlacement(t: StepToken | undefined): boolean {
    const local = this.entity(t);
    if (local?.type !== "IFCLOCALPLACEMENT") return false;
    const measured = this.measuredPlacements.get(local.id);
    if (measured !== undefined) return measured;
    this.measuredPlacements.set(local.id, false);
    if (!this.readsAxisPlacement(local.args[1], 3)) return false;
    const placed = local.args[0]?.kind === "null" || this.readsLocalPlacement(local.args[0]);
    this.measuredPlacements.set(local.id, placed);
    return placed;
  }

  /** Whether a product's shape has a Body with something in it (not only an axis, a footprint or a box). */
  hasBody(t: StepToken | undefined): boolean {
    const reps = this.entity(t)?.args[2];
    return reps?.kind === "list" && reps.items.some((ref) => this.isBody(ref));
  }

  isBody(ref: StepToken | undefined): boolean {
    const rep = this.entity(ref);
    const [label, items] = [rep?.args[1], rep?.args[3]];
    return label?.kind === "string" && label.value.toLowerCase() === "body" && items?.kind === "list" && items.items.length > 0;
  }

  /** Direct items of a single Body representation, in the order readShape visits them. */
  bodyItems(t: StepToken | undefined): readonly StepToken[] {
    const shape = this.entity(t);
    if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || shape.args[2]?.kind !== "list") return [];
    const bodies = shape.args[2].items.map((rep) => this.entity(rep)).filter((rep) => {
      const label = rep?.args[1];
      return label?.kind === "string" && label.value.toLowerCase() === "body";
    });
    const [rep] = bodies;
    if (bodies.length !== 1 || rep?.type !== "IFCSHAPEREPRESENTATION") return [];
    const items = rep.args[3];
    return items?.kind === "list" ? items.items : [];
  }

  /** Evidence only: check that neither body frame nor profile frame needed a reading fallback. */
  readsRectangularBody(t: StepToken | undefined): boolean {
    const items = this.bodyItems(t);
    return items.length === 1 && this.readsRectangularSolid(items[0]);
  }

  private extrusionProfile(t: StepToken | undefined): ReadEntity | null {
    const solid = this.entity(t);
    if (solid?.type !== "IFCEXTRUDEDAREASOLID" || solid.args.length !== 4) return null;
    if (solid.args[1]?.kind !== "null" && !this.readsAxisPlacement(solid.args[1], 3)) return null;
    if (!this.readsDirection(solid.args[2], 3) || !this.positive(solid.args[3])) return null;
    return this.entity(solid.args[0]);
  }

  /** Validate the straight-edged extrusions the writer emits, including triangular facets. */
  readsPolygonalExtrusion(t: StepToken | undefined): boolean {
    return this.readsStraightProfile(t, "polygon");
  }

  /** A plain rectangle or a complete straight loop. Never a profile represented only by its envelope. */
  readsBoxProfile(t: StepToken | undefined): boolean {
    return this.readsStraightProfile(t, "box");
  }

  private readsStraightProfile(t: StepToken | undefined, shape: "polygon" | "box"): boolean {
    const profile = this.extrusionProfile(t);
    if (profile?.args[0]?.kind !== "enum" || profile.args[0].value !== "AREA") return false;
    if (profile.type === "IFCRECTANGLEPROFILEDEF") return this.rectangularProfile(profile);
    if (profile.type !== "IFCARBITRARYCLOSEDPROFILEDEF" || profile.args.length !== 3) return false;
    const curve = this.entity(profile.args[2]);
    if (curve?.type === "IFCPOLYLINE") {
      const refs = curve.args[0];
      if (refs?.kind !== "list" || refs.items.length < 4 || (shape === "box" && refs.items.length !== 5)) return false;
      for (const ref of refs.items) {
        const point = this.entity(ref);
        if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], 2)) return false;
      }
      // Box evidence checks corners in the kernel. A direct export needs its own closed, non-empty outline.
      if (shape === "box") return true;
      const points = this.curvePoints(curve);
      if (!points) return false;
      const first = points[0]!;
      const last = points[points.length - 1]!;
      if (first.x !== last.x || first.y !== last.y) return false;
      const { areaMm2 } = polygonAreaAndCentroid(points);
      return Number.isFinite(areaMm2) && areaMm2 > 0;
    }
    if (shape !== "box" || curve?.type !== "IFCINDEXEDPOLYCURVE") return false;
    const points = this.entity(curve.args[0]);
    const coords = points?.args[0];
    if (points?.type !== "IFCCARTESIANPOINTLIST2D" || coords?.kind !== "list" || !coords.items.every((c) => numberList(c, 2))) return false;
    // curvePoints validates every segment and drops only a closing index. Without segments
    // the kernel must also see the repeated closing point to distinguish an open outline.
    return curve.args[1]?.kind === "null" ? coords.items.length === 5 : segmentsClose(curve);
  }

  readsRectangularSolid(t: StepToken | undefined): boolean {
    return this.rectangularProfile(this.extrusionProfile(t));
  }

  private rectangularProfile(profile: ReadEntity | null): boolean {
    return profile?.type === "IFCRECTANGLEPROFILEDEF" && profile.args.length === 5
      && (profile.args[2]?.kind === "null" || this.readsAxisPlacement(profile.args[2], 2))
      && this.positive(profile.args[3]) && this.positive(profile.args[4]);
  }

  private positive(t: StepToken | undefined): boolean {
    const value = this.num(t);
    return value !== null && Number.isFinite(value) && value > 0;
  }

  private readsDirection(t: StepToken | undefined, dimensions: 2 | 3): boolean {
    const direction = this.entity(t);
    const ratios = direction?.args[0];
    return direction?.type === "IFCDIRECTION" && numberList(ratios, dimensions)
      && Number.isFinite(Math.hypot(...ratios.items.map((v) => v.value))) && ratios.items.some((v) => v.value !== 0);
  }

  readsAxisPlacement(t: StepToken | undefined, dimensions: 2 | 3): boolean {
    const axis = this.entity(t);
    if (axis?.type !== (dimensions === 3 ? "IFCAXIS2PLACEMENT3D" : "IFCAXIS2PLACEMENT2D") || axis.args.length !== dimensions) return false;
    const point = this.entity(axis.args[0]);
    if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], dimensions)) return false;
    if (axis.args.slice(1).some((dir) => dir.kind !== "null" && !this.readsDirection(dir, dimensions))) return false;
    if (dimensions === 2) return true;
    const z = this.direction(axis.args[1], { x: 0, y: 0, z: 1 });
    const x = this.direction(axis.args[2], Math.abs(z.x) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    return Math.abs(dot(x, z)) <= 1 - 1e-12;
  }

  /** Read a product's (or a type's) representation items under `frame`. */
  readShape(representation: StepToken | undefined, frame: Frame, opts: ReadShapeOptions = {}): ShapeReading {
    const out: ShapeReading = { extrusions: [], sweptDisks: [], meshes: [], meshWorldCorners: [], points: [], unread: null };
    const shape = this.entity(representation);
    if (!shape) return out;
    const reps = shape.args[2]?.kind === "list" ? shape.args[2].items : [];
    for (const rep of this.bodyFirst(reps)) this.readRepresentation(rep, frame, out, opts);
    if (opts.footprints && out.extrusions.length === 0 && out.unread === "a box only") {
      const prism = this.footprintPrism(reps, frame);
      if (prism) {
        out.extrusions.push(prism);
        out.unread = null;
      }
    }
    return out;
  }

  /**
   * A shape written as one bounding box and a FootPrint of one closed straight-edged outline that lies inside that box
   * (within 1 mm): the outline pushed up from the box's bottom to its top. Null for anything else, so nothing is made up.
   */
  footprintPrism(reps: readonly StepToken[], frame: Frame): ImportExtrusion | null {
    const ident = (rep: StepToken) => {
      const v = this.entity(rep)?.args[1];
      return v?.kind === "string" ? v.value.toLowerCase() : "";
    };
    const itemsOf = (rep: StepToken | undefined) => {
      const r = this.entity(rep);
      return r?.args[3]?.kind === "list" ? r.args[3].items : [];
    };
    const boxes = reps.filter((r) => ident(r) === "box");
    const footprints = reps.filter((r) => ident(r) === "footprint");
    if (boxes.length !== 1 || footprints.length !== 1) return null;
    const boxItems = itemsOf(boxes[0]);
    const box = boxItems.length === 1 ? this.entity(boxItems[0]) : null;
    if (box?.type !== "IFCBOUNDINGBOX") return null;
    const corner = this.point(box.args[0]);
    const [dx = 0, dy = 0, dz = 0] = [1, 2, 3].map((i) => (this.num(box.args[i]) ?? 0) * this.scale);
    if (!corner || !(dx > 0 && dy > 0 && dz > 0)) return null;
    // One curve, alone or as the only member of a curve set.
    const footItems = itemsOf(footprints[0]);
    let curve = footItems.length === 1 ? this.entity(footItems[0]) : null;
    if (curve?.type === "IFCGEOMETRICCURVESET" || curve?.type === "IFCGEOMETRICSET") {
      const members = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
      curve = members.length === 1 ? this.entity(members[0]) : null;
    }
    const pts = this.closedCurvePoints(curve);
    if (!pts) return null;
    const inside = (v: number, lo: number, size: number) => v >= lo - FOOTPRINT_IN_BOX_MM && v <= lo + size + FOOTPRINT_IN_BOX_MM;
    if (!pts.every((p) => inside(p.x, corner.x, dx) && inside(p.y, corner.y, dy))) return null;
    return { base: pts.map((p) => apply(frame, { x: p.x, y: p.y, z: corner.z })), along: rotate(frame, { x: 0, y: 0, z: dz }) };
  }

  /** A measurable boundary must actually close, including an indexed curve's last segment. */
  closedCurvePoints(curve: ReadEntity | null): { x: number; y: number }[] | null {
    const read = this.curvePoints(curve);
    // An indexed curve's explicit segments that end where they start close it; `curvePoints` leaves that last point off.
    const pts = read && read.length > 0 && segmentsClose(curve) ? [...read, read[0] as { x: number; y: number }] : read;
    const first = pts?.[0];
    const last = pts?.[pts.length - 1];
    if (!pts || !first || !last || Math.hypot(first.x - last.x, first.y - last.y) > MESH_PRISM_MM || pts.length < 4) return null;
    return pts;
  }

  /** One IfcShapeRepresentation's items under `frame`, into `out`. */
  readRepresentation(rep: StepToken | undefined, frame: Frame, out: ShapeReading, opts: ReadShapeOptions = {}): void {
    const r = this.entity(rep);
    const items = r?.args[3]?.kind === "list" ? r.args[3].items : [];
    // A readable mesh is a fallback representation, not a reason to mask an
    // incomplete sibling. Keep a more specific refusal in either item order.
    if (out.unread === MESH_GEOMETRY) out.unread = null;
    if (!items.length) this.incompleteBody(out);
    for (const item of items) this.item(item, frame, out, 0, opts);
    if (out.incompleteDisks) out.sweptDisks.length = 0;
    if (out.meshes.length) out.unread ??= MESH_GEOMETRY;
  }

  /** Representations to read: the Body ones (else Box, else every one). */
  bodyFirst(reps: readonly StepToken[]): readonly StepToken[] {
    const id = (rep: StepToken) => {
      const r = this.entity(rep);
      const v = r?.args[1];
      return v?.kind === "string" ? v.value.toLowerCase() : "";
    };
    const body = reps.filter((r) => id(r) === "body");
    if (body.length > 0) return body;
    const box = reps.filter((r) => id(r) === "box");
    return box.length > 0 ? box : reps.filter((r) => !["axis", "footprint", "annotation", "plan"].includes(id(r)));
  }

  /** Both mapped items and type bodies need a measured source frame. axis2 alone can supply a default. */
  private mapDimensions(map: ReadEntity): 2 | 3 | null {
    if (map.type !== "IFCREPRESENTATIONMAP") return null;
    const dimensions = this.entity(map.args[0])?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
    return this.readsAxisPlacement(map.args[0], dimensions) ? dimensions : null;
  }

  readTypeMap(map: ReadEntity | undefined, frame: Frame, out: ShapeReading, opts: ReadShapeOptions): void {
    if (!map || !this.mapDimensions(map)) return this.incompleteBody(out);
    this.readRepresentation(map.args[1], compose(frame, this.axis2(map.args[0])), out, opts);
  }

  /** Omitted optional directions and scales have defaults. Unreadable explicit values do not. */
  private readsMapTarget(op: ReadEntity, dimensions: 2 | 3): boolean {
    const type = `IFCCARTESIANTRANSFORMATIONOPERATOR${dimensions}D`;
    const extraScales = op.type === type + "NONUNIFORM" ? dimensions - 1 : 0;
    if ((!extraScales && op.type !== type) || op.args.length !== dimensions + 2 + extraScales) return false;
    const point = this.entity(op.args[2]);
    if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], dimensions)) return false;
    return op.args.every((arg, i) => {
      if (i === 2 || arg.kind === "null") return true;
      return i < 2 || (dimensions === 3 && i === 4) ? this.readsDirection(arg, dimensions) : this.positive(arg);
    });
  }

  private incompleteBody(out: ShapeReading): void {
    // The omitted item may itself be a bar. A sibling disk cannot stand for the full set.
    out.incompleteDisks = true;
    out.sweptDisks.length = 0;
    out.unread ??= "an incomplete body representation";
  }

  private item(t: StepToken, frame: Frame, out: ShapeReading, depth: number, opts: ReadShapeOptions, uniformDiskMap = true): void {
    const e = this.entity(t);
    if (!e || depth > 8) return this.incompleteBody(out);
    switch (e.type) {
      case "IFCEXTRUDEDAREASOLID": {
        const local = compose(frame, this.axis2(e.args[1]));
        const dir = this.direction(e.args[2], { x: 0, y: 0, z: 1 });
        const length = (this.num(e.args[3]) ?? 0) * this.scale;
        const profile = this.profile(e.args[0]);
        if (!profile) {
          out.unread ??= "a section that couldn't be read";
          return;
        }
        if (profile.unread) out.unread ??= profile.unread;
        if (profile.holes) out.holed = true;
        const base = profile.points.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }));
        const along = rotate(local, mul(dir, length));
        const centre = profile.circle ? apply(local, { x: profile.circle.cx, y: profile.circle.cy, z: 0 }) : undefined;
        for (const p of base) out.points.push(p, add(p, along));
        // A sampled circle can miss its extrema. Project each bounds axis onto the two
        // transformed section axes to find the actual support points, including for mapped items.
        if (profile.circle && centre && opts.boundsFrame) {
          // Both axes already include the map scale. Use the original radius here.
          const radius = profile.circle.r;
          const f = opts.boundsFrame;
          for (const axis of [IDENTITY.x, IDENTITY.y, IDENTITY.z, f.x, f.y, f.z]) {
            const x = dot(axis, local.x), y = dot(axis, local.y);
            const projection = Math.hypot(x, y);
            if (!projection) continue;
            const offset = mul(add(mul(local.x, x), mul(local.y, y)), radius / projection);
            const high = add(centre, offset), low = add(centre, mul(offset, -1));
            out.points.push(high, low, add(high, along), add(low, along));
          }
        }
        let circle: ImportExtrusion["circle"];
        if (profile.circle && centre) {
          // Only the section plane must preserve circles. The extrusion depth may scale independently.
          const xx = dot(local.x, local.x);
          const tolerance = xx * 1e-9;
          if (!(xx > 0 && Number.isFinite(xx) && Math.abs(dot(local.y, local.y) - xx) <= tolerance && Math.abs(dot(local.x, local.y)) <= tolerance)) {
            out.unread ??= "a circular profile mapped to an ellipse or degenerate section";
            return;
          }
          circle = { centre, radius: profile.circle.r * Math.sqrt(xx) };
        }
        // The profile itself can be rotated within the scaled section plane.
        // Keep the polygon but only certify a rectangle if its world edges are square.
        let rectangle: ImportExtrusion["rectangle"];
        if (profile.rectangle) {
          const [a, b, c] = base;
          if (a && b && c) {
            const u = add(b, mul(a, -1)), v = add(c, mul(b, -1));
            const x = Math.hypot(u.x, u.y, u.z), y = Math.hypot(v.x, v.y, v.z);
            if (x > 0 && y > 0 && Number.isFinite(x * y) && Math.abs(dot(u, v)) <= 1e-9 * x * y) rectangle = { x, y };
          }
        }
        const extrusion: ImportExtrusion = {
          base,
          along,
          ...(circle ? { circle } : {}),
          ...(rectangle ? { rectangle } : {}),
          ...(profile.rectangle && !rectangle ? { skewedRectangle: true as const } : {}),
          ...(profile.holes ? { holes: profile.holes.map((hole) => hole.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }))) } : {}),
          ...(profile.outerBound ? { outerBound: true as const } : {}),
        };
        out.extrusions.push(extrusion);
        return;
      }
      case "IFCSWEPTDISKSOLID":
      case "IFCSWEPTDISKSOLIDPOLYGONAL": {
        const frameScale = uniformDiskMap ? diskScale(frame) : null;
        if (!frameScale) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk under a nonuniform or degenerate transform";
          return;
        }
        const rawRadius = this.num(e.args[1]);
        const radiusMm = rawRadius !== null && rawRadius > 0 ? rawRadius * this.scale * frameScale : 0;
        const rawInner = this.num(e.args[2]);
        const innerRadiusMm = rawInner !== null && rawInner > 0 ? rawInner * this.scale * frameScale : undefined;
        const fillet = e.type === "IFCSWEPTDISKSOLIDPOLYGONAL" ? e.args[5] : undefined;
        const rawFillet = this.num(fillet);
        const filletRadiusMm = rawFillet !== null && rawFillet > 0 ? rawFillet * this.scale * frameScale : undefined;
        if (fillet && fillet.kind !== "null" && !(filletRadiusMm !== undefined && filletRadiusMm > 0 && Number.isFinite(filletRadiusMm))) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose fillet radius couldn't be read";
          return;
        }
        const start = e.args[3];
        const end = e.args[4];
        const ranged = (start && start.kind !== "null") || (end && end.kind !== "null");
        const directrix = ranged ? this.entity(e.args[0]) : null;
        // Parameters refer to the original curve, never the sampled station numbers.
        const curve = !ranged ? this.readCurve3d(e.args[0], frame, 0)
          : directrix?.type === "IFCPOLYLINE" ? this.polyline3d(directrix, frame,
            start && start.kind !== "null" ? this.num(start) : 0,
            end && end.kind !== "null" ? this.num(end) : undefined)
          : null;
        // Only an omitted bore describes a solid disk. A bad bore invalidates the set.
        const statedInner = e.args[2] && e.args[2].kind !== "null";
        if (!curve || curve.points.length < 2 || !(radiusMm > 0 && Number.isFinite(radiusMm))
          || (statedInner && !(innerRadiusMm !== undefined && innerRadiusMm > 0 && innerRadiusMm < radiusMm))) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose directrix or radius couldn't be read";
          return;
        }
        const disk: ImportSweptDisk = {
          pointsMm: curve.points,
          radiusMm,
          ...(innerRadiusMm !== undefined ? { innerRadiusMm } : {}),
          ...(filletRadiusMm !== undefined ? { filletRadiusMm } : {}),
          ...(curve.closed ? { closed: true } : {}),
          ...(curve.arcs?.length ? { arcs: curve.arcs } : {}),
        };
        if (disk.arcs && (filletRadiusMm !== undefined || sweptDiskArcs(disk).length !== disk.arcs.length)) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose circular directrix couldn't be verified";
          return;
        }
        if (filletRadiusMm !== undefined) {
          // Native previews can clamp oversized bends, but importing the result
          // as the stated IFC radius would change both geometry and quantity.
          const { verts, closed, filletAt } = sweptDiskBends(disk);
          for (let i = closed ? 0 : 1; i < (closed ? verts.length : verts.length - 1); i++) {
            const bend = filletAt(i);
            if (!bend || Math.abs(bend.effRadius - filletRadiusMm) > 1e-6) {
              out.incompleteDisks = true;
              out.unread ??= "a swept disk whose fillet radius does not fit its path";
              return;
            }
          }
        }
        out.sweptDisks.push(disk);
        return;
      }
      case "IFCBOOLEANCLIPPINGRESULT":
      case "IFCBOOLEANRESULT": {
        const first: ShapeReading = { extrusions: [], sweptDisks: [], meshes: [], meshWorldCorners: [], points: [], unread: null };
        this.item(e.args[1] ?? { kind: "null" }, frame, first, depth + 1, opts, uniformDiskMap);
        // Revit often writes a cut whose plane lies on the wall's face: it removes nothing, so the wall reads as uncut.
        const cuts = !this.removesNothing(e, frame, first);
        // A plane cutting the top off one upright extrusion: kept on it, for a wall to take as its top.
        const top = cuts && opts.topCuts && !first.unread && !first.holed && first.extrusions.length === 1 && !first.extrusions[0]?.circle ? clipTopCut(this, e, frame) : null;
        out.extrusions.push(...(top ? [withTopCut(first.extrusions[0] as ImportExtrusion, top)] : first.extrusions));
        out.sweptDisks.push(...first.sweptDisks);
        out.meshes.push(...first.meshes);
        out.meshWorldCorners.push(...first.meshWorldCorners);
        out.points.push(...first.points);
        if (first.holed) out.holed = true;
        if (first.topCut || top) out.topCut = true;
        // A boolean operand is not a measured directrix of the resulting solid.
        if (first.incompleteDisks || (cuts && first.sweptDisks.length)) out.incompleteDisks = true;
        if (first.unread) out.unread ??= first.unread;
        if (cuts && !top) out.unread ??= "cut by another shape";
        return;
      }
      case "IFCMAPPEDITEM": {
        const map = this.entity(e.args[0]);
        const dimensions = map && this.mapDimensions(map);
        const op = this.entity(e.args[1]);
        if (!map || !dimensions || !op || !this.readsMapTarget(op, dimensions)) return this.incompleteBody(out);
        const rep = this.entity(map.args[1]);
        const items = rep?.args[3]?.kind === "list" ? rep.args[3].items : [];
        if (!items.length) return this.incompleteBody(out);
        const placed = compose(compose(frame, this.operator(e.args[1])), this.axis2(map.args[0]));
        // Even if a nested map cancels the distortion, each disk mapping must preserve a circular section.
        const uniform = uniformDiskMap && op.args.slice(dimensions + 2)
          .every((k) => k.kind === "null" || this.num(k) === (this.num(op.args[3]) ?? 1));
        for (const item of items) this.item(item, placed, out, depth + 1, opts, uniform);
        return;
      }
      case "IFCBOUNDINGBOX": {
        const c = this.point(e.args[0]) ?? { x: 0, y: 0, z: 0 };
        const [dx, dy, dz] = [1, 2, 3].map((i) => (this.num(e.args[i]) ?? 0) * this.scale);
        for (const sx of [0, 1]) for (const sy of [0, 1]) for (const sz of [0, 1]) out.points.push(apply(frame, { x: c.x + sx * (dx ?? 0), y: c.y + sy * (dy ?? 0), z: c.z + sz * (dz ?? 0) }));
        out.unread ??= "a box only";
        return;
      }
      case "IFCTRIANGULATEDFACESET":
      case "IFCTRIANGULATEDIRREGULARNETWORK": {
        const mesh = readTriangulatedFaceSet(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        if (!mesh) out.unread ??= "an incomplete mesh";
        return;
      }
      case "IFCPOLYGONALFACESET": {
        const mesh = readPolygonalFaceSet(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        if (!mesh) out.unread ??= "an incomplete mesh";
        return;
      }
      case "IFCFACETEDBREP": {
        // ArchiCAD writes many walls as a brep (its "elements with junctions" export): one that is a straight upright prism reads as one.
        let prism = opts.meshPrisms ? this.meshPrism(e.args[0], frame) : opts.meshPrismsAlong ? this.meshPrismAlong(e.args[0], frame) : null;
        if (typeof prism === "string" && opts.slottedPrisms) prism = this.slottedPrism(e.args[0], frame) ?? prism;
        if (typeof prism === "string" && opts.notchedPrisms) {
          const notched = this.notchedPrism(e.args[0], frame);
          if (typeof notched !== "string") prism = notched;
        }
        if (typeof prism === "string" && opts.topCuts) prism = cappedPrism(this, e.args[0], frame, MESH_PRISM_MAX_FACES) ?? prism;
        if (prism && typeof prism !== "string") {
          out.extrusions.push(prism);
          if (prism.holes) out.holed = true;
          if (prism.topCuts) out.topCut = true;
          for (const p of prism.base) out.points.push(p, add(p, prism.along));
          return;
        }
        const mesh = readFacetedBrep(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        else this.brepPoints(e.args[0], frame, out);
        if (!mesh) out.unread ??= "an incomplete mesh";
        return;
      }
      // Sets of faces, open or closed (Revit writes many door and window families this way): their corners, like a brep's.
      case "IFCFACEBASEDSURFACEMODEL":
      case "IFCSHELLBASEDSURFACEMODEL": {
        const sets = e.args[0]?.kind === "list" ? e.args[0].items : [];
        // One closed set of faces is a solid like a brep's shell (Revit writes "Compound Ceiling" coverings so): a prism reads as one.
        const prism = opts.meshPrisms && sets.length === 1 && this.closedFaces(sets[0]) ? this.meshPrism(sets[0], frame) : null;
        if (prism && typeof prism !== "string") {
          out.extrusions.push(prism);
          if (prism.holes) out.holed = true;
          for (const p of prism.base) out.points.push(p, add(p, prism.along));
          return;
        }
        const mesh = readShellBasedSurfaceModel(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        else for (const set of sets) this.brepPoints(set, frame, out);
        if (!mesh) out.unread ??= "an incomplete mesh";
        return;
      }
      case "IFCSECTIONEDSOLIDHORIZONTAL": {
        const mesh = readSectionedSolidHorizontal(this, e, frame, out.meshWorldCorners);
        if (mesh) {
          out.meshes.push(mesh);
        } else {
          out.unread ??= "a sectionedsolidhorizontal shape";
        }
        return;
      }
      case "IFCFIXEDREFERENCESWEPTAREASOLID":
      case "IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID": {
        const mesh = readDirectrixSweptAreaSolid(this, e, frame, out.meshWorldCorners);
        if (mesh) {
          out.meshes.push(mesh);
        } else {
          out.unread ??= `a ${e.type.replace(/^IFC/, "").toLowerCase()} shape`;
        }
        return;
      }
      default:
        out.unread ??= `a ${e.type.replace(/^IFC/, "").toLowerCase()} shape`;
    }
  }

  /**
   * A DIFFERENCE with a half-space that leaves every corner of the first solid on the kept side (within 1 mm).
   * Bounded half-spaces are tested as their whole plane: if the plane misses the solid, the bounded part does too.
   * Only exact corners count: extrusions of a polyline or rectangle, nothing curved or approximated.
   */
  private removesNothing(e: ReadEntity, frame: Frame, first: ShapeReading): boolean {
    if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return false;
    if (first.unread || first.sweptDisks.length > 0 || first.extrusions.length === 0 || first.extrusions.some((x) => x.circle)) return false;
    const cut = this.entity(e.args[2]);
    if (!cut || !["IFCHALFSPACESOLID", "IFCPOLYGONALBOUNDEDHALFSPACE", "IFCBOXEDHALFSPACE"].includes(cut.type)) return false;
    const plane = this.entity(cut.args[0]);
    if (plane?.type !== "IFCPLANE") return false;
    const local = compose(frame, this.axis2(plane.args[0]));
    const flag = cut.args[1];
    if (flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return false;
    // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
    const removedSide = flag.value === "T" ? -1 : 1;
    // Inside a scaled mapped item the plane's normal carries the scale: divide it out, so the tolerance stays 1 mm.
    const length = Math.hypot(local.z.x, local.z.y, local.z.z);
    if (!(length > 0)) return false;
    return first.points.every((p) => (removedSide * dot(local.z, add(p, mul(local.o, -1)))) / length <= 1);
  }

  /**
   * Whether a set of faces closes round a solid: every edge of every loop shared by exactly two faces (corners matched
   * to 0.01 mm). A surface model needn't be closed, and an open one says nothing about a solid.
   */
  private closedFaces(setRef: StepToken | undefined): boolean {
    const faceRefs = this.entity(setRef)?.args[0];
    if (faceRefs?.kind !== "list" || faceRefs.items.length === 0) return false;
    const key = (p: ImportPoint): string => `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`;
    const edges = new Map<string, number>();
    for (const f of faceRefs.items) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list") return false;
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        if (refs.length < 3) return false;
        const keys: string[] = [];
        for (const r of refs) {
          const q = this.point(r);
          if (!q) return false;
          keys.push(key(q));
        }
        keys.forEach((k, i) => {
          const next = keys[(i + 1) % keys.length] as string;
          if (k === next) return;
          const edge = k < next ? `${k}|${next}` : `${next}|${k}`;
          edges.set(edge, (edges.get(edge) ?? 0) + 1);
        });
      }
    }
    return edges.size > 0 && [...edges.values()].every((n) => n === 2);
  }

  /**
   * A closed shell that is one footprint pushed straight up, as that extrusion: every face either flat at its bottom
   * or its top (within 0.5 mm) or an upright rectangle, the upright faces on one side reaching from its bottom to its
   * top between them (ArchiCAD splits a face where a door's floor meets it), and the upright faces' feet closing round
   * one outline and any holes inside it (a hole is a loop the bottom and top have cut out of them, its sides running
   * the whole height), with every corner of the flat faces on one of those loops. Else, in words, why not (for reports
   * and research only: the shape stays "a mesh").
   */
  meshPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 5) return "fewer than five faces";
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    // Each face's corners, its outer loop's and its holes' together.
    const faces: { pts: ImportPoint[]; holed: boolean }[] = [];
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return "a face that couldn't be read";
      const pts: ImportPoint[] = [];
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        if (refs.length < 3) return "a face that couldn't be read";
        for (const r of refs) {
          const q = this.point(r);
          if (!q) return "a face that couldn't be read";
          const p = apply(frame, q);
          pts.push(p);
          zMin = Math.min(zMin, p.z);
          zMax = Math.max(zMax, p.z);
        }
      }
      faces.push({ pts, holed: bounds.items.length > 1 });
    }
    if (!(zMax - zMin > 1)) return "flat";
    const atTop = (z: number): boolean | null => (Math.abs(z - zMin) <= MESH_PRISM_MM ? false : Math.abs(z - zMax) <= MESH_PRISM_MM ? true : null);
    const parts: { a: ImportPoint; b: ImportPoint; lo: number; hi: number }[] = [];
    const capPoints: ImportPoint[] = [];
    let bottoms = 0;
    let tops = 0;
    for (const { pts, holed } of faces) {
      const up = pts.map((p) => atTop(p.z));
      if (!up.includes(null) && up.every((t) => t === up[0])) {
        if (up[0]) tops += 1;
        else bottoms += 1;
        capPoints.push(...pts);
        continue;
      }
      // Only a flat face may have holes in it: they are where holes run through the solid.
      if (holed) return "a face with a hole in it";
      // An upright face: an upright rectangle, its corners on one line in plan. ArchiCAD splits an end face where a
      // door's floor meets it, so a face may cover only part of the height; the parts must add up to the whole.
      const far = (from: ImportPoint): ImportPoint => pts.reduce((best, p) => (Math.hypot(p.x - from.x, p.y - from.y) > Math.hypot(best.x - from.x, best.y - from.y) ? p : best), from);
      const b = far(pts[0] as ImportPoint);
      const a = far(b);
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < MESH_PRISM_MM) return "a side face that isn't upright";
      const ux = (b.x - a.x) / l;
      const uy = (b.y - a.y) / l;
      const lo = Math.min(...pts.map((p) => p.z));
      const hi = Math.max(...pts.map((p) => p.z));
      if (!(hi - lo > MESH_PRISM_MM)) return "a flat face between its bottom and its top";
      const span = [[Infinity, -Infinity], [Infinity, -Infinity]] as [number, number][];
      for (const p of pts) {
        if (Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux) > MESH_PRISM_MM) return "a side face that isn't upright";
        const t = (p.x - a.x) * ux + (p.y - a.y) * uy;
        const atLo = Math.abs(p.z - lo) <= MESH_PRISM_MM;
        const atHi = Math.abs(p.z - hi) <= MESH_PRISM_MM;
        if (!atLo && !atHi && Math.abs(t) > MESH_PRISM_MM && Math.abs(t - l) > MESH_PRISM_MM) return "corners between its bottom and its top";
        if (atLo || atHi) {
          const s = span[atHi ? 1 : 0] as [number, number];
          s[0] = Math.min(s[0], t);
          s[1] = Math.max(s[1], t);
        }
      }
      const [foot, head] = span as [[number, number], [number, number]];
      if (Math.abs(foot[0] - head[0]) > MESH_PRISM_MM || Math.abs(foot[1] - head[1]) > MESH_PRISM_MM) return "a side face wider at its head than at its foot, or narrower";
      if (foot[1] - foot[0] < MESH_PRISM_MM) continue;
      const at = (t: number): ImportPoint => ({ x: a.x + ux * t, y: a.y + uy * t, z: zMin });
      parts.push({ a: at(foot[0]), b: at(foot[1]), lo, hi });
    }
    const same = (p: ImportPoint, q: ImportPoint): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= MESH_PRISM_MM;
    // Parts of one upright side, put together: they must reach from the bottom to the top with no gap.
    const sides: [ImportPoint, ImportPoint][] = [];
    while (parts.length > 0) {
      const one = parts.pop() as (typeof parts)[number];
      const group = [one];
      for (let i = parts.length - 1; i >= 0; i--) {
        const q = parts[i] as (typeof parts)[number];
        if ((same(q.a, one.a) && same(q.b, one.b)) || (same(q.a, one.b) && same(q.b, one.a))) group.push(...parts.splice(i, 1));
      }
      group.sort((x, y) => x.lo - y.lo);
      let reach = zMin;
      for (const g of group) {
        if (g.lo > reach + MESH_PRISM_MM) return "corners between its bottom and its top";
        reach = Math.max(reach, g.hi);
      }
      if (reach < zMax - MESH_PRISM_MM) return "corners between its bottom and its top";
      sides.push([one.a, one.b]);
    }
    if (bottoms === 0 || tops === 0) return "no flat bottom or top";
    // The feet of the upright faces, end to end round closed loops.
    const loops: ImportPoint[][] = [];
    for (let first = sides.pop(); first; first = sides.pop()) {
      const loop: ImportPoint[] = [first[0]];
      let cur = first[1];
      while (!same(cur, first[0])) {
        const i = sides.findIndex(([p, q]) => same(p, cur) || same(q, cur));
        const next = sides[i];
        if (!next) return "upright sides that don't close round one outline";
        sides.splice(i, 1);
        loop.push(cur);
        cur = same(next[0], cur) ? next[1] : next[0];
      }
      if (loop.length < 3) return "upright sides that don't close round one outline";
      loops.push(loop);
    }
    if (loops.length === 0) return "no upright sides";
    // The widest loop is the outline; every other one a hole inside it.
    const area = (loop: readonly ImportPoint[]): number => Math.abs(loop.reduce((sum, p, i) => {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      return sum + p.x * q.y - q.x * p.y;
    }, 0)) / 2;
    loops.sort((p, q) => area(q) - area(p));
    const [outline, ...holes] = loops as [ImportPoint[], ...ImportPoint[][]];
    const inside = (p: ImportPoint): boolean => outline.reduce((odd, s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      return (s.y > p.y) !== (e.y > p.y) && p.x < s.x + ((p.y - s.y) * (e.x - s.x)) / (e.y - s.y) ? !odd : odd;
    }, false);
    if (!holes.every((hole) => hole.every(inside))) return "more than one outline (pieces side by side)";
    // Every corner of the bottom and top on one of those loops: nothing else inside the outline, so it is the whole footprint.
    const onLoop = (p: ImportPoint, loop: readonly ImportPoint[]): boolean => loop.some((s, i) => {
      const e = loop[(i + 1) % loop.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    if (!capPoints.every((p) => loops.some((loop) => onLoop(p, loop)))) return "a bottom or top with a corner inside its outline";
    return { base: outline, along: { x: 0, y: 0, z: zMax - zMin }, ...(holes.length > 0 ? { holes } : {}) };
  }

  /**
   * A closed shell that is one footprint pushed straight up but for thin slots cut into it, as the prism without them:
   * one flat bottom and one flat top, each the same outline with no holes in it, every corner over that outline (on it
   * or inside it), and every corner between the bottom and the top in a band no higher than `MESH_SLOT_MM`. Every edge
   * is then on the outline at the bottom or the top, upright on the outline from the bottom or to the top, or inside
   * one band, so all the shell leaves out of the prism lies in those bands. A slot reaching the bottom or top, a hole or a step taller than a
   * band, or a shaft (a hole in the bottom and top) isn't read: null.
   */
  slottedPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | null {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 6 || faceRefs.length > MESH_PRISM_MAX_FACES) return null;
    // Each face's loops, its outer bound first.
    const faces: ImportPoint[][][] = [];
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return null;
      const loops: ImportPoint[][] = [];
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        const pts = refs.map((r) => this.point(r));
        if (pts.length < 3 || pts.some((p) => !p)) return null;
        loops.push(pts.map((p) => apply(frame, p as ImportPoint)));
      }
      faces.push(loops);
    }
    const all = faces.flat(2);
    const zMin = Math.min(...all.map((p) => p.z));
    const zMax = Math.max(...all.map((p) => p.z));
    if (!(zMax - zMin > MESH_SLOT_MM)) return null;
    const at = (z: number, level: number): boolean => Math.abs(z - level) <= MESH_PRISM_MM;
    const caps = (level: number) => faces.filter((loops) => loops.every((loop) => loop.every((p) => at(p.z, level))));
    const bottom = caps(zMin);
    const top = caps(zMax);
    if (bottom.length !== 1 || top.length !== 1 || bottom[0]?.length !== 1 || top[0]?.length !== 1) return null;
    const outline = bottom[0][0] as ImportPoint[];
    const roof = top[0][0] as ImportPoint[];
    const same = (p: ImportPoint, q: ImportPoint): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= MESH_PRISM_MM;
    const onOutline = (p: ImportPoint): boolean => outline.some((s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    const inside = (p: ImportPoint): boolean => onOutline(p) || outline.reduce((odd, s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      return (s.y > p.y) !== (e.y > p.y) && p.x < s.x + ((p.y - s.y) * (e.x - s.x)) / (e.y - s.y) ? !odd : odd;
    }, false);
    // The top is the bottom's outline: each one's corners on the other's edges, and its corners at the same places.
    const onRoof = (p: ImportPoint): boolean => roof.some((s, i) => {
      const e = roof[(i + 1) % roof.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    if (!roof.every(onOutline) || !outline.every(onRoof)) return null;
    if (!all.every(inside)) return null;
    // The heights between the bottom and the top, in bands no higher than a slot.
    const mids = [...new Set(all.filter((p) => p.z > zMin + MESH_PRISM_MM && p.z < zMax - MESH_PRISM_MM).map((p) => p.z))].sort((a, b) => a - b);
    if (mids.length === 0) return null;
    const bands: [number, number][] = [];
    for (const z of mids) {
      const band = bands[bands.length - 1];
      if (band && z - band[0] <= MESH_SLOT_MM) band[1] = z;
      else bands.push([z, z]);
    }
    if (bands.some(([lo, hi]) => lo - zMin <= MESH_PRISM_MM || zMax - hi <= MESH_PRISM_MM)) return null;
    const band = (z: number): number => bands.findIndex(([lo, hi]) => z >= lo - MESH_PRISM_MM && z <= hi + MESH_PRISM_MM);
    const mid = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 });
    for (const loop of faces.flat()) {
      for (let i = 0; i < loop.length; i++) {
        const p = loop[i] as ImportPoint;
        const q = loop[(i + 1) % loop.length] as ImportPoint;
        const level = (at(p.z, zMin) && at(q.z, zMin)) || (at(p.z, zMax) && at(q.z, zMax));
        if (level && onOutline(p) && onOutline(q) && onOutline(mid(p, q))) continue;
        // Upright on the outline from the bottom or to the top: a side's edge, or where a slot splits a side.
        if (same(p, q) && onOutline(p) && [p.z, q.z].some((z) => at(z, zMin) || at(z, zMax))) continue;
        const b = band(p.z);
        if (b >= 0 && b === band(q.z)) continue;
        return null;
      }
    }
    return { base: outline.map((p) => ({ x: p.x, y: p.y, z: zMin })), along: { x: 0, y: 0, z: zMax - zMin } };
  }

  /**
   * A closed shell that is one flat footprint pushed straight up but for shallow notches, slots and rebates cut into
   * it, as the prism without them (see `notchedPrismFromFaces`). Else, in words, why not (for reports and research only).
   */
  notchedPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 6) return "fewer than six faces";
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    // Each face's loops, its outer bound first, and the face's area vector (Newell's, the bounds' orientation applied).
    const faces: NotchedPrismFace[] = [];
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return "a face that couldn't be read";
      const loops: ImportPoint[][] = [];
      const normal = { x: 0, y: 0, z: 0 };
      for (const bound of bounds.items) {
        const b = this.entity(bound);
        const loop = this.entity(b?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        const pts = refs.map((r) => this.point(r));
        if (pts.length < 3 || pts.some((p) => !p)) return "a face that couldn't be read";
        const placed = pts.map((p) => apply(frame, p as ImportPoint));
        const sense = b?.args[1]?.kind === "enum" && b.args[1].value === "F" ? -1 : 1;
        placed.forEach((p, i) => {
          const q = placed[(i + 1) % placed.length] as ImportPoint;
          normal.x += (sense * (p.y - q.y) * (p.z + q.z)) / 2;
          normal.y += (sense * (p.z - q.z) * (p.x + q.x)) / 2;
          normal.z += (sense * (p.x - q.x) * (p.y + q.y)) / 2;
        });
        loops.push(placed);
      }
      faces.push({ loops, normal });
    }
    return notchedPrismFromFaces(faces);
  }

  /**
   * A closed shell that is one section pushed straight along its longest edge, as that extrusion: `meshPrism` read
   * with that edge as up, and the answer turned back. Else, in words, why not.
   */
  meshPrismAlong(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    let d: ImportPoint | null = null;
    let longest = 0;
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      const loop = bounds?.kind === "list" ? this.entity(this.entity(bounds.items[0])?.args[0]) : undefined;
      const pts = (loop?.args[0]?.kind === "list" ? loop.args[0].items : []).map((r) => this.point(r));
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (!a || !b) continue;
        const v = rotate(frame, add(b, mul(a, -1)));
        const l = Math.hypot(v.x, v.y, v.z);
        if (l > longest) [longest, d] = [l, mul(v, 1 / l)];
      }
    }
    if (!d) return "a face that couldn't be read";
    // A turn that takes the longest edge to up: x level where it can be, y to make the set right-handed.
    const x = norm(Math.hypot(d.x, d.y) > 1e-6 ? cross({ x: 0, y: 0, z: 1 }, d) : { x: 1, y: 0, z: 0 });
    const turn: Frame = { o: { x: 0, y: 0, z: 0 }, x, y: cross(d, x), z: d };
    const back: Frame = { o: turn.o, x: { x: x.x, y: turn.y.x, z: d.x }, y: { x: x.y, y: turn.y.y, z: d.y }, z: { x: x.z, y: turn.y.z, z: d.z } };
    const prism = this.meshPrism(shellRef, compose(back, frame));
    if (typeof prism === "string") return prism;
    return { base: prism.base.map((p) => apply(turn, p)), along: rotate(turn, prism.along) };
  }

  private brepPoints(shellRef: StepToken | undefined, frame: Frame, out: ShapeReading): void {
    const shell = this.entity(shellRef);
    const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    for (const f of faces) {
      const face = this.entity(f);
      const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
      for (const b of bounds) {
        const loop = this.entity(this.entity(b)?.args[0]);
        const pts = loop?.args[0]?.kind === "list" ? loop.args[0].items : [];
        for (const p of pts) {
          const q = this.point(p);
          if (q) out.points.push(apply(frame, q));
        }
      }
    }
  }

  /** A 3D mapping scales the local axes before composition. Omitted factors inherit Scale. */
  operator(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e) return IDENTITY;
    const o = this.point(e.args[2]) ?? { x: 0, y: 0, z: 0 };
    const k = this.num(e.args[3]) ?? 1;
    const x = this.direction(e.args[0], { x: 1, y: 0, z: 0 });
    const zGiven = this.direction(e.args[4], { x: 0, y: 0, z: 1 });
    const y = this.direction(e.args[1], cross(zGiven, x));
    const z = e.args[4] && e.args[4].kind !== "null" ? zGiven : cross(x, y);
    const nonuniform = e.type === "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM";
    const ky = nonuniform ? this.num(e.args[5]) ?? k : k;
    const kz = nonuniform ? this.num(e.args[6]) ?? k : k;
    return { o, x: mul(x, k), y: mul(y, ky), z: mul(z, kz) };
  }

  /**
   * A profile in its own plane: points (closed, in order), and whether it is a rectangle or a circle. `holes`: the
   * outlines cut through it, when every one was read. `outerBound`: the points are only the profile's outer bound (a
   * hollow section, a rounded rectangle, a rolled shape as its box).
   */
  profile(t: StepToken | undefined): { points: { x: number; y: number }[]; rectangle?: { x: number; y: number }; circle?: { cx: number; cy: number; r: number }; holes?: { x: number; y: number }[][]; outerBound?: true; unread?: string } | null {
    const e = this.entity(t);
    if (!e) return null;
    const pos = this.axis2(e.args[2]);
    const at = (x: number, y: number) => {
      const p = apply(pos, { x, y, z: 0 });
      return { x: p.x, y: p.y };
    };
    const rect = (xd: number, yd: number) => ({ points: [at(-xd / 2, -yd / 2), at(xd / 2, -yd / 2), at(xd / 2, yd / 2), at(-xd / 2, yd / 2)], rectangle: { x: xd, y: yd } });
    switch (e.type) {
      case "IFCRECTANGLEPROFILEDEF": {
        const a = (this.num(e.args[3]) ?? 0) * this.scale;
        const b = (this.num(e.args[4]) ?? 0) * this.scale;
        return a > 0 && b > 0 ? rect(a, b) : null;
      }
      // The box around the section: its size, not its outline.
      case "IFCRECTANGLEHOLLOWPROFILEDEF":
      case "IFCROUNDEDRECTANGLEPROFILEDEF":
      case "IFCISHAPEPROFILEDEF":
      case "IFCLSHAPEPROFILEDEF":
      case "IFCTSHAPEPROFILEDEF":
      case "IFCUSHAPEPROFILEDEF":
      case "IFCCSHAPEPROFILEDEF":
      case "IFCZSHAPEPROFILEDEF": {
        const a = (this.num(e.args[3]) ?? 0) * this.scale;
        const b = (this.num(e.args[4]) ?? 0) * this.scale;
        return a > 0 && b > 0 ? { ...rect(a, b), outerBound: true } : null;
      }
      case "IFCCIRCLEPROFILEDEF":
      case "IFCCIRCLEHOLLOWPROFILEDEF": {
        const r = (this.num(e.args[3]) ?? 0) * this.scale;
        if (!(r > 0)) return null;
        const points = Array.from({ length: 16 }, (_, i) => at(r * Math.cos((i * Math.PI) / 8), r * Math.sin((i * Math.PI) / 8)));
        const c = at(0, 0);
        return { points, circle: { cx: c.x, cy: c.y, r }, ...(e.type === "IFCCIRCLEHOLLOWPROFILEDEF" ? { outerBound: true as const } : {}) };
      }
      case "IFCARBITRARYCLOSEDPROFILEDEF":
      case "IFCARBITRARYPROFILEDEFWITHVOIDS": {
        const curve = this.entity(e.args[2]);
        const points = this.curvePoints(curve);
        if (!points) return { points: [], unread: this.curveProblem(curve) };
        if (e.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") return { points };
        // Every hole read: they go with the outline. One that has arcs or isn't a closed line: the outline alone, and the reason.
        const inner = e.args[3]?.kind === "list" ? e.args[3].items.map((item) => this.curvePoints(this.entity(item))) : [];
        const holes = inner.filter((hole): hole is { x: number; y: number }[] => hole !== null);
        return holes.length === inner.length ? { points, holes } : { points, unread: OUTLINE_WITH_HOLES };
      }
      default:
        return null;
    }
  }

  /**
   * A straight-edged closed curve's points (2D), in the order the curve runs through them, or null when it has arcs
   * or isn't one this reads.
   */
  curvePoints(curve: ReadEntity | null): { x: number; y: number }[] | null {
    if (!curve) return null;
    if (curve.type === "IFCPOLYLINE") {
      const pts = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
      const out = pts.map((p) => this.point(p)).filter((p): p is ImportPoint => p !== null).map((p) => ({ x: p.x, y: p.y }));
      return out.length >= 3 ? out : null;
    }
    if (curve.type === "IFCINDEXEDPOLYCURVE") {
      const segments = curve.args[1]?.kind === "list" ? curve.args[1].items : null;
      if (hasArcs(segments)) return null;
      const list = this.entity(curve.args[0]);
      const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
      const stored = coords.flatMap((c) => {
        if (c.kind !== "list") return [];
        const [x, y] = c.items.map((i) => (this.num(i) ?? 0) * this.scale);
        return [{ x: x ?? 0, y: y ?? 0 }];
      });
      // No segments: a line through the points as stored. With segments: through them in the order the segments say.
      if (!segments) return stored.length >= 3 ? stored : null;
      const path = stored.length === coords.length ? indexedPath(segments, stored.length) : null;
      const out = path?.flatMap((i) => stored[i - 1] ?? []) ?? [];
      return path && out.length === path.length && out.length >= 3 ? out : null;
    }
    return null;
  }

  /** Why `curvePoints` read nothing of an outline, in a report's words. */
  private curveProblem(curve: ReadEntity | null): string {
    const segments = curve?.type === "IFCINDEXEDPOLYCURVE" && curve.args[1]?.kind === "list" ? curve.args[1].items : null;
    return segments && !hasArcs(segments) ? "an outline whose segments don't join up" : "a curved outline";
  }

  /** A scheduled path must not substitute zero for a missing ordinate. Only planar lists omit Z. */
  private diskStation(coords: StepToken | undefined, dimensions: 2 | 3): ImportPoint | null {
    if (!numberList(coords, dimensions)) return null;
    const x = coords.items[0]!.value * this.scale;
    const y = coords.items[1]!.value * this.scale;
    const z = dimensions === 3 ? coords.items[2]!.value * this.scale : 0;
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
  }

  private diskPoint(ref: StepToken | undefined) {
    const entity = this.entity(ref);
    if (entity?.type !== "IFCCARTESIANPOINT" || entity.args.length !== 1) return null;
    const dimensions: 2 | 3 = numberList(entity.args[0], 2) ? 2 : 3;
    const point = this.diskStation(entity.args[0], dimensions);
    return point ? { point, dimensions } : null;
  }

  /** Trim sets can identify an endpoint by point, parameter, or one of each. Never ignore a bad member. */
  private diskTrim(arg: StepToken | undefined): DiskTrim | null {
    if (arg?.kind !== "list" || !arg.items.length || arg.items.length > 2) return null;
    let cartesian: ReturnType<GeometryReader["diskPoint"]> = null;
    let param: number | undefined;
    for (const item of arg.items) {
      if (item.kind === "ref" && !cartesian) {
        cartesian = this.diskPoint(item);
        if (!cartesian) return null;
      } else if (item.kind === "typed" && item.type === "IFCPARAMETERVALUE" && param === undefined) {
        const n = this.num(item.value);
        if (n === null || !Number.isFinite(n)) return null;
        param = n;
      } else return null;
    }
    return { ...cartesian, ...(param !== undefined ? { param } : {}) };
  }

  private diskLine(basis: ReadEntity, frame: Frame, first: DiskTrim, last: DiskTrim, sense: boolean) {
    const origin = this.diskPoint(basis.args[0]);
    const vector = this.entity(basis.args[1]);
    if (!origin || vector?.type !== "IFCVECTOR" || !this.readsDirection(vector.args[0], origin.dimensions)) return null;
    const magnitude = this.num(vector.args[1]);
    if (magnitude === null || !(magnitude > 0 && Number.isFinite(magnitude))) return null;
    const dir = this.direction(vector.args[0], { x: 0, y: 0, z: 0 });
    const distance = (trim: DiskTrim) => {
      if (trim.dimensions && trim.dimensions !== origin.dimensions) return null;
      const t = trim.param !== undefined ? trim.param * magnitude * this.scale : dot(add(trim.point!, mul(origin.point, -1)), dir);
      if (!Number.isFinite(t)) return null;
      // A Cartesian trim must lie on the line and agree with its parameter if both are supplied.
      if (trim.point && diskGap(trim.point, add(origin.point, mul(dir, t))) > CURVE_CLOSE_MM) return null;
      return t;
    };
    const a = distance(first);
    const b = distance(last);
    if (a === null || b === null || (sense ? a >= b : a <= b)) return null;
    // Trim1 is the start even when the line runs against its basis.
    return { points: [a, b].map((t) => apply(frame, add(origin.point, mul(dir, t)))), closed: false };
  }

  /** Each IfcPolyline segment spans one parameter unit, irrespective of its length. */
  private polyline3d(curve: ReadEntity, frame: Frame, start: number | null = 0, end?: number | null): DiskCurve | null {
    const items = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
    const last = items.length - 1;
    const stop = end === undefined ? last : end;
    if (start === null || stop === null || !(0 <= start && start < stop && stop <= last)) return null;
    // Validate the whole basis, including stations outside the selected interval.
    let dimensions: 2 | 3 | undefined;
    const stations: ImportPoint[] = [];
    for (const ref of items) {
      const station = this.diskPoint(ref);
      if (!station || (dimensions && dimensions !== station.dimensions)) return null;
      dimensions = station.dimensions;
      stations.push(station.point);
    }
    const station = (u: number): ImportPoint => {
      const i = Math.floor(u);
      const a = stations[i]!;
      return u === i ? a : add(mul(a, 1 - (u - i)), mul(stations[i + 1]!, u - i));
    };
    const pts: ImportPoint[] = [];
    // Interpolate before removing duplicates so the parameters keep their original indices.
    for (let u: number = start; ; u = Math.min(stop, Math.floor(u) + 1)) {
      const q = apply(frame, station(u));
      const prev = pts.at(-1);
      if (!prev || Math.hypot(q.x - prev.x, q.y - prev.y, q.z - prev.z) > 1e-3) pts.push(q);
      if (u === stop) break;
    }
    if (pts.length < 2) return null;
    const closed = start === 0 && stop === last && pts.length >= 4
      && Math.hypot(pts[0]!.x - pts.at(-1)!.x, pts[0]!.y - pts.at(-1)!.y, pts[0]!.z - pts.at(-1)!.z) <= CURVE_CLOSE_MM;
    return { points: closed ? pts.slice(0, -1) : pts, closed };
  }

  /**
   * Read a 3D curve (used as a swept-disk directrix) in world millimetres under `frame`:
   * supports `IFCPOLYLINE`, `IFCINDEXEDPOLYCURVE` (both `IFCLINEINDEX` and 3-point `IFCARCINDEX`),
   * `IFCCOMPOSITECURVE`, and `IFCTRIMMEDCURVE` on a circle, line or numerically trimmed polyline.
   */
  private readCurve3d(t: StepToken | undefined, frame: Frame, depth: number): DiskCurve | null {
    const curve = this.entity(t);
    if (!curve || depth > 8) return null;
    switch (curve.type) {
      case "IFCPOLYLINE":
        return this.polyline3d(curve, frame);
      case "IFCINDEXEDPOLYCURVE": {
        const list = this.entity(curve.args[0]);
        const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
        const dimensions = list?.type === "IFCCARTESIANPOINTLIST2D" ? 2 : list?.type === "IFCCARTESIANPOINTLIST3D" ? 3 : null;
        if (!dimensions) return null;
        const stored: ImportPoint[] = [];
        for (const c of coords) {
          const p = this.diskStation(c, dimensions);
          if (!p) return null;
          stored.push(apply(frame, p));
        }
        if (stored.length < 2) return null;
        const segments = curve.args[1];
        const pts: ImportPoint[] = [];
        const arcs: SweptDiskArc[] = [];
        if (!segments || segments.kind === "null") {
          for (const p of stored) {
            if (pts.length && diskGap(pts.at(-1)!, p) <= 1e-3) return null;
            pts.push(p);
          }
        } else {
          if (segments.kind !== "list" || segments.items.length === 0) return null;
          let previous: number | undefined;
          for (const seg of segments.items) {
            // An omitted index or disconnected run would add a chord or lose part of the bar.
            const ids = indexedRun(seg, stored.length);
            if (!ids || (previous !== undefined && ids[0] !== previous)) return null;
            // Adjacent arc controls can be closer than the straight segment tolerance on a short trim.
            const circular = seg.kind === "typed" && seg.type === "IFCARCINDEX";
            for (let i = 1; i < ids.length; i++) {
              if (diskGap(stored[ids[i - 1]! - 1]!, stored[ids[i]! - 1]!) <= (circular ? 0 : 1e-3)) return null;
            }
            previous = ids.at(-1);
            // Only the shared endpoint is repeated. Even a short arc needs all its equally spaced stations.
            if (!pts.length) pts.push(stored[ids[0]! - 1]!);
            if (circular) {
              const arc = sampleArc3Points(stored[ids[0]! - 1]!, stored[ids[1]! - 1]!, stored[ids[2]! - 1]!, 24);
              if (!arc) return null;
              const start = pts.length - 1;
              pts.push(...arc.points.slice(1));
              if (arc.sweepRad) arcs.push({ start, end: pts.length - 1, sweepRad: arc.sweepRad });
            } else {
              for (let i = 1; i < ids.length; i++) pts.push(stored[ids[i]! - 1]!);
            }
          }
        }
        if (pts.length < 2) return null;
        // A short arc's two endpoints can lie within the normal polyline seam tolerance.
        const closed = pts.length >= 4 && diskGap(pts[0]!, pts.at(-1)!) <= (arcs.length ? 0 : CURVE_CLOSE_MM);
        return { points: closed ? pts.slice(0, -1) : pts, closed, arcs };
      }
      case "IFCCOMPOSITECURVE": {
        const segRefs = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
        const pts: ImportPoint[] = [];
        const arcs: SweptDiskArc[] = [];
        let openEnd = false;
        for (const ref of segRefs) {
          const seg = this.entity(ref);
          // Omitting an unreadable segment would shorten the path or invent a straight chord.
          if (!seg || seg.type !== "IFCCOMPOSITECURVESEGMENT") return null;
          const transition = seg.args[0]?.kind === "enum" ? seg.args[0].value.toUpperCase() : "";
          const sameSense = diskSense(seg.args[1]);
          if (sameSense === null || openEnd || !["DISCONTINUOUS", "CONTINUOUS", "CONTSAMEGRADIENT", "CONTSAMEGRADIENTSAMECURVATURE"].includes(transition)) return null;
          const sub = this.readCurve3d(seg.args[2], frame, depth + 1);
          if (!sub || sub.points.length < 2) return null;
          const points = sub.closed ? [...sub.points, sub.points[0]!] : sub.points;
          const ordered = sameSense ? points : [...points].reverse();
          // Only the first station can duplicate the preceding segment's end.
          // Filtering inside a short arc can discard its actual endpoint.
          if (pts.length && diskGap(pts.at(-1)!, ordered[0]!) > CURVE_CLOSE_MM) return null;
          if (!pts.length) pts.push(ordered[0]!);
          const start = pts.length - 1;
          for (let i = 1; i < ordered.length; i++) pts.push(ordered[i]!);
          const end = pts.length - 1;
          if (sub.arcs) {
            for (const arc of sameSense ? sub.arcs : [...sub.arcs].reverse()) {
              arcs.push(sameSense
                ? { start: start + arc.start, end: start + arc.end, sweepRad: arc.sweepRad }
                : { start: end - arc.end, end: end - arc.start, sweepRad: arc.sweepRad });
            }
          }
          // IfcCompositeCurve.ClosedCurve uses the last segment's transition.
          openEnd = transition === "DISCONTINUOUS";
          // A lone open segment has no joins. Its endpoints can be closer than the
          // composite seam tolerance without forming a loop (e.g. a short circular trim).
          if (segRefs.length === 1 && !sub.closed) return { points: pts, closed: false, arcs };
        }
        if (pts.length < 2) return null;
        const closed = !openEnd && pts.length >= 4 && Math.hypot(pts[0]!.x - pts[pts.length - 1]!.x, pts[0]!.y - pts[pts.length - 1]!.y, pts[0]!.z - pts[pts.length - 1]!.z) <= CURVE_CLOSE_MM;
        return { points: closed ? pts.slice(0, -1) : pts, closed, arcs };
      }
      case "IFCTRIMMEDCURVE": {
        const basis = this.entity(curve.args[0]);
        if (!basis) return null;
        const sense = diskSense(curve.args[3]);
        const trim1 = this.diskTrim(curve.args[1]);
        const trim2 = this.diskTrim(curve.args[2]);
        if (sense === null || !trim1 || !trim2) return null;
        if (basis.type === "IFCLINE") return this.diskLine(basis, frame, trim1, trim2, sense);
        if (basis.type === "IFCCIRCLE") {
          const dimensions = this.entity(basis.args[0])?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
          if (!this.readsAxisPlacement(basis.args[0], dimensions)) return null;
          const placement = this.axis2(basis.args[0]);
          const local = compose(frame, placement);
          const r = (this.num(basis.args[1]) ?? 0) * this.scale;
          if (!(r > 0 && Number.isFinite(r))) return null;
          const angleOf = (trim: DiskTrim): number | null => {
            if (trim.dimensions && trim.dimensions !== dimensions) return null;
            const scale = trim.param !== undefined ? this.angleScale() : null;
            if (trim.param !== undefined && scale === null) return null;
            const parameter = trim.param !== undefined && scale !== null ? trim.param * scale : null;
            if (!trim.point) return parameter;
            // Validate in the circle's coordinate system, before applying the host transform.
            const d = add(trim.point, mul(placement.o, -1));
            const x = dot(d, placement.x);
            const y = dot(d, placement.y);
            if (!(Math.hypot(x, y) > 0)) return null;
            const angle = parameter ?? Math.atan2(y, x);
            const expected = apply(placement, { x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: 0 });
            return diskGap(trim.point, expected) <= CURVE_CLOSE_MM ? angle : null;
          };
          const a1 = angleOf(trim1);
          const a2 = angleOf(trim2);
          if (a1 === null || a2 === null) return null;
          const turn = 2 * Math.PI;
          const sweep = sense ? a2 - a1 : a1 - a2;
          if (!Number.isFinite(sweep)) return null;
          const remainder = sweep % turn;
          const revolutions = Math.round(sweep / turn);
          // Only widen the tolerance for an explicit whole turn in degrees. A short
          // trim across zero can also have a raw angle difference close to −2π.
          const errorRad = Math.abs(sweep - revolutions * turn);
          const degreeTurn = !trim1.point && !trim2.point && trim1.param !== undefined && trim2.param !== undefined
            && Math.abs(Math.abs(trim2.param - trim1.param) - 360 * Math.abs(revolutions)) < 1e-10;
          const radiusMm = r * Math.hypot(local.x.x, local.x.y, local.x.z);
          const rounded = degreeTurn && errorRad <= 1e-5 && errorRad * radiusMm <= CURVE_CLOSE_MM;
          const closed = sweep === 0 || (revolutions !== 0 && (errorRad < 1e-12 || rounded));
          const delta = closed ? turn : remainder < 0 ? remainder + turn : remainder;
          const dirSign = sense ? 1 : -1;
          const steps = Math.max(3, Math.ceil((delta / (Math.PI / 2)) * 6));
          const pts: ImportPoint[] = [];
          // The kernel joins a closed path itself. Repeating the seam as an open path adds two end caps.
          for (let i = 0; i < (closed ? steps : steps + 1); i++) {
            const ang = a1 + dirSign * (delta * i) / steps;
            pts.push(apply(local, { x: Math.cos(ang) * r, y: Math.sin(ang) * r, z: 0 }));
          }
          return { points: pts, closed, arcs: [{ start: 0, end: steps, sweepRad: delta }] };
        }
        if (basis.type === "IFCPOLYLINE" && !trim1.point && !trim2.point && trim1.param !== undefined && trim2.param !== undefined) {
          if (sense) return this.polyline3d(basis, frame, trim1.param, trim2.param);
          const trimmed = this.polyline3d(basis, frame, trim2.param, trim1.param);
          if (trimmed) trimmed.points.reverse();
          return trimmed;
        }
        // Unsupported trims must not import the entire underlying curve.
        return null;
      }
      default:
        return null;
    }
  }
}

/** Sample a 3-point circular arc in 3D from `a` through `mid` to `b`. Falls back to `[a, mid, b]` if collinear. */
function sampleArc3Points(a: ImportPoint, mid: ImportPoint, b: ImportPoint, segments: number): { points: ImportPoint[]; sweepRad?: number } | null {
  const u = { x: mid.x - a.x, y: mid.y - a.y, z: mid.z - a.z };
  const v = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const n = cross(u, v);
  const n2 = dot(n, n);
  const u2 = dot(u, u);
  const v2 = dot(v, v);
  if (!v2) return null;
  if (n2 <= Number.EPSILON * u2 * v2) return { points: [a, mid, b] };
  // Circumcenter of triangle (a, mid, b) in 3D: a + (u2*(v×n) + v2*(n×u)) / (2*n2)
  const term1 = mul(cross(v, n), u2);
  const term2 = mul(cross(n, u), v2);
  const center = add(a, mul(add(term1, term2), 1 / (2 * n2)));
  const rVec = { x: a.x - center.x, y: a.y - center.y, z: a.z - center.z };
  const r = Math.hypot(rVec.x, rVec.y, rVec.z);
  if (!(r > 0 && Number.isFinite(r))) return null;
  const e1 = mul(rVec, 1 / r);
  const normal = norm(n);
  const e2 = norm(cross(normal, e1));
  const angOf = (p: ImportPoint): number => {
    const d = { x: p.x - center.x, y: p.y - center.y, z: p.z - center.z };
    let ang = Math.atan2(dot(d, e2), dot(d, e1));
    if (ang < 0) ang += Math.PI * 2;
    return ang;
  };
  const aMid = angOf(mid);
  const aEnd = angOf(b);
  // Choose arc direction from 0 to aEnd that passes through aMid.
  const ccwSweep = aMid <= aEnd ? aEnd : -(Math.PI * 2 - aEnd);
  if (!ccwSweep) return null;
  const steps = Math.max(3, segments);
  const out: ImportPoint[] = [a];
  for (let i = 1; i < steps; i++) {
    const ang = (ccwSweep * i) / steps;
    out.push(add(center, add(mul(e1, Math.cos(ang) * r), mul(e2, Math.sin(ang) * r))));
  }
  out.push(b);
  return { points: out, sweepRad: Math.abs(ccwSweep) };
}

function hasArcs(segments: readonly StepToken[] | null): boolean {
  return segments?.some((s) => s.kind === "typed" && s.type === "IFCARCINDEX") ?? false;
}

/** An IfcIndexedPolyCurve whose explicit segments end at the point the first one starts from. */
function segmentsClose(curve: ReadEntity | null): boolean {
  if (curve?.type !== "IFCINDEXEDPOLYCURVE" || curve.args[1]?.kind !== "list") return false;
  const segments = curve.args[1].items;
  const indices = (t: StepToken | undefined) => (t?.kind === "typed" && t.value.kind === "list" ? t.value.items : []);
  const start = indices(segments[0])[0];
  const end = indices(segments[segments.length - 1]).at(-1);
  return start?.kind === "number" && end?.kind === "number" && start.value === end.value;
}

/** One complete, 1-based segment. Never skip an unreadable index and join its neighbours. */
function indexedRun(segment: StepToken, count: number): number[] | null {
  if (segment.kind !== "typed" || segment.value.kind !== "list") return null;
  const items = segment.value.items;
  if (segment.type === "IFCLINEINDEX") {
    if (items.length < 2) return null;
  } else if (segment.type !== "IFCARCINDEX" || items.length !== 3) return null;
  const run: number[] = [];
  for (const item of items) {
    if (item.kind !== "number" || !Number.isInteger(item.value) || item.value < 1 || item.value > count) return null;
    run.push(item.value);
  }
  return run;
}

/**
 * The points (1-based) an IfcIndexedPolyCurve's straight segments run through, in order, the closing point left off.
 * Null when the segments don't run on from one another as one line through each point once, or name a point that
 * isn't there: the points as stored are then not the outline.
 */
function indexedPath(segments: readonly StepToken[], count: number): number[] | null {
  const path: number[] = [];
  for (const segment of segments) {
    if (segment.kind !== "typed" || segment.type !== "IFCLINEINDEX") return null;
    const run = indexedRun(segment, count);
    if (!run) return null;
    if (path.length === 0) path.push(...run);
    else if (run[0] === path[path.length - 1]) path.push(...run.slice(1));
    else return null;
  }
  if (path.length > 1 && path[0] === path[path.length - 1]) path.pop();
  return new Set(path).size === path.length ? path : null;
}

export function boundsOf(points: readonly ImportPoint[], disks?: readonly ImportSweptDisk[]): { min: ImportPoint; max: ImportPoint } | null {
  const box = disks?.length ? sweptDiskBoundsMm(disks) : null;
  if (points.length === 0) return box;
  const min = box ? { ...box.min } : { x: Infinity, y: Infinity, z: Infinity };
  const max = box ? { ...box.max } : { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    min.x = Math.min(min.x, p.x);
    min.y = Math.min(min.y, p.y);
    min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x);
    max.y = Math.max(max.y, p.y);
    max.z = Math.max(max.z, p.z);
  }
  return { min, max };
}

/**
 * The box of host-frame points as `frame` sees them: from its origin, along
 * its own axes (`apply` undone; a frame's axes are unit vectors at right
 * angles). One pass and no second list of points, since a mesh has many.
 */
export function boundsIn(
  frame: Frame,
  points: readonly ImportPoint[],
  disks?: readonly ImportSweptDisk[],
  meshes?: readonly ImportMesh[],
): { min: ImportPoint; max: ImportPoint } | null {
  const { o, x: ax, y: ay, z: az } = frame;
  // Rotating opposite corners of a world box can collapse an entire local axis.
  // Rotate each path into the product frame before finding its extrema instead.
  const box = disks?.length ? sweptDiskBoundsMm(disks.map((disk) => ({
    ...disk,
    pointsMm: disk.pointsMm.map((p) => {
      const d = add(p, mul(o, -1));
      return { x: dot(ax, d), y: dot(ay, d), z: dot(az, d) };
    }),
  }))) : null;
  if (points.length === 0 && !meshes?.length) return box;
  const min = box ? { ...box.min } : { x: Infinity, y: Infinity, z: Infinity };
  const max = box ? { ...box.max } : { x: -Infinity, y: -Infinity, z: -Infinity };
  const include = (px: number, py: number, pz: number) => {
    const dx = px - o.x;
    const dy = py - o.y;
    const dz = pz - o.z;
    const x = ax.x * dx + ax.y * dy + ax.z * dz;
    const y = ay.x * dx + ay.y * dy + ay.z * dz;
    const z = az.x * dx + az.y * dy + az.z * dz;
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
    max.z = Math.max(max.z, z);
  };
  for (const p of points) include(p.x, p.y, p.z);
  if (meshes) {
    for (const { positionsMm: p } of meshes) {
      for (let i = 0; i + 2 < p.length; i += 3) include(p[i]!, p[i + 1]!, p[i + 2]!);
    }
  }
  return Number.isFinite(min.x) ? { min, max } : null;
}
