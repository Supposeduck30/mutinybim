/**
 * @jest-environment node
 *
 * Tests for the trade-neutral 3D swept-disk geometry engine and translucent solid look:
 * analytical arc lengths, watertight manifoldness, signed volume accuracy, Bishop frame
 * stability on 3D non-planar paths, rigid-body invariance, and 250-case fuzzing including
 * oversized fillets and degenerate inputs.
 */
import {
  sampleSweptDiskCenterline,
  SOLID_LOOKS,
  sweptDiskBoundsMm,
  sweptDiskPathLengthMm,
  tessellateSweptDisk,
  type SweptDiskPath,
  CLASS_SOLIDS_POINT,
  ELEMENT_KIND_POINT,
  CLASS_POINT,
  DEFAULT_SETTINGS,
  asElementId,
  type BimElement,
  type ModelState,
  type Revision,
} from "../index";
import { planPointsOf } from "../drawing/solids";
import { exportGlb } from "../export/mesh-targets";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, bindModelPacks, unbindModelPacks, withPackSet } from "../packs";

function signedMeshVolume(positions: Float64Array, indices: Uint32Array): number {
  let vol6 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = (indices[i] ?? 0) * 3;
    const i1 = (indices[i + 1] ?? 0) * 3;
    const i2 = (indices[i + 2] ?? 0) * 3;
    const x0 = positions[i0] ?? 0;
    const y0 = positions[i0 + 1] ?? 0;
    const z0 = positions[i0 + 2] ?? 0;
    const x1 = positions[i1] ?? 0;
    const y1 = positions[i1 + 1] ?? 0;
    const z1 = positions[i1 + 2] ?? 0;
    const x2 = positions[i2] ?? 0;
    const y2 = positions[i2 + 1] ?? 0;
    const z2 = positions[i2 + 2] ?? 0;
    vol6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
  }
  return vol6 / 6;
}

function assertWatertightManifold(positions: Float64Array, indices: Uint32Array): void {
  const vertexCount = positions.length / 3;
  expect(vertexCount).toBeGreaterThanOrEqual(6);
  expect(indices.length % 3).toBe(0);
  // Check every entry without constructing millions of Jest matchers in the fuzz cases.
  expect(positions.every(Number.isFinite)).toBe(true);
  expect(indices.every((index) => index >= 0 && index < vertexCount)).toBe(true);
  const directed = new Map<string, number>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    if (a === b || b === c || c === a) throw new Error(`Repeated vertex in triangle ${i / 3}: ${a}, ${b}, ${c}`);
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = `${u}:${v}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    const [u, v] = key.split(":");
    if (count !== 1 || directed.get(`${v}:${u}`) !== 1) throw new Error(`Unpaired or repeated mesh edge ${key}`);
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("swept-disk kernel primitive", () => {
  it("computes exact analytical lengths for straight, 90-degree L-bend, and U-bend paths", () => {
    const straight: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 1000, y: 0, z: 0 },
      ],
      radiusMm: 8,
    };
    expect(sweptDiskPathLengthMm(straight)).toBeCloseTo(1000, 6);

    const r = 40;
    const lBend: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 500, y: 0, z: 0 },
        { x: 500, y: 300, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: r,
    };
    // Exact: (500 - 40) + (300 - 40) + (pi/2)*40 = 720 + 20*pi
    expect(sweptDiskPathLengthMm(lBend)).toBeCloseTo(720 + (Math.PI / 2) * r, 4);

    const uBend: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 400, z: 0 },
        { x: 300, y: 400, z: 0 },
        { x: 300, y: 0, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: 40,
    };
    expect(sweptDiskPathLengthMm(uBend)).toBeCloseTo(1100 - 4 * 40 + Math.PI * 40, 4);
  });

  it("produces watertight outward-oriented manifold mesh with accurate signed volume", () => {
    const path: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 800, y: 0, z: 0 },
        { x: 800, y: 400, z: 0 },
        { x: 800, y: 400, z: 500 },
      ],
      radiusMm: 10,
      filletRadiusMm: 40,
    };
    const mesh = tessellateSweptDisk([path], { radialSegments: 24, arcSegmentsPerQuarter: 8 });
    assertWatertightManifold(mesh.positionsMm, mesh.indices);

    const exactVol = Math.PI * 10 * 10 * sweptDiskPathLengthMm(path);
    const meshVol = signedMeshVolume(mesh.positionsMm, mesh.indices);
    expect(meshVol).toBeGreaterThan(0);
    // 24-gon polygon area factor is sin(2pi/24)/(2pi/24) = 0.9886 -> within 2% of exact circle.
    expect(Math.abs(meshVol - exactVol) / exactVol).toBeLessThan(0.025);
    expect(mesh.boundsMm).not.toBeNull();
    expect(sweptDiskBoundsMm([path])).not.toBeNull();
  });

  it("bounds a fillet between samples at any tessellation density", () => {
    const path: SweptDiskPath = {
      pointsMm: [{ x: -1000, y: -1000, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1000, y: -1000, z: 0 }],
      radiusMm: 10,
      filletRadiusMm: 500,
    };
    // The 45° sides put the bend centre 500√2 below the vertex. Only the arc midpoint reaches the crest.
    const bounds = sweptDiskBoundsMm([path])!;
    expect(bounds.max.y).toBeCloseTo(510 - 500 * Math.SQRT2, 8);
    for (const arcSegmentsPerQuarter of [3, 4, 16]) {
      const mesh = tessellateSweptDisk([path], { radialSegments: 8, arcSegmentsPerQuarter });
      expect(mesh.boundsMm!.max.y).toBeLessThanOrEqual(bounds.max.y + 1e-8);
    }
    const inverted = path.pointsMm.map(({ x, y }) => ({ x, y: 0, z: -y }));
    expect(sweptDiskBoundsMm([{ ...path, pointsMm: inverted }])!.min.z).toBeCloseTo(500 * Math.SQRT2 - 510, 8);
  });

  it("safely clamps oversized fillet radii and handles collinear / duplicate vertices without NaN", () => {
    const oversized: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 50, y: 0, z: 0 },
        { x: 100, y: 0, z: 0 }, // collinear interior point
        { x: 100, y: 0, z: 0 }, // duplicate vertex
        { x: 100, y: 80, z: 0 },
        { x: 200, y: 80, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: 5000, // far larger than any segment!
    };
    const pts = sampleSweptDiskCenterline(oversized, 4);
    expect(pts.length).toBeGreaterThan(4);
    for (const p of pts) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
    }
    const mesh = tessellateSweptDisk([oversized], { radialSegments: 8 });
    assertWatertightManifold(mesh.positionsMm, mesh.indices);
    expect(signedMeshVolume(mesh.positionsMm, mesh.indices)).toBeGreaterThan(0);
  });

  it("preserves length and volume under arbitrary 3D rigid-body translation and rotation", () => {
    const base: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 600, y: 0, z: 0 },
        { x: 600, y: 350, z: 200 },
        { x: 200, y: 350, z: 500 },
      ],
      radiusMm: 8,
      filletRadiusMm: 32,
    };
    const angle = 1.17;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const moved: SweptDiskPath = {
      ...base,
      pointsMm: base.pointsMm.map((p) => ({
        x: p.x * cos - p.y * sin + 14250,
        y: p.x * sin + p.y * cos - 8310,
        z: p.z + 2450,
      })),
    };
    expect(sweptDiskPathLengthMm(moved)).toBeCloseTo(sweptDiskPathLengthMm(base), 4);
    const m1 = tessellateSweptDisk([base], { radialSegments: 12 });
    const m2 = tessellateSweptDisk([moved], { radialSegments: 12 });
    const v1 = signedMeshVolume(m1.positionsMm, m1.indices);
    const v2 = signedMeshVolume(m2.positionsMm, m2.indices);
    expect(Math.abs(v1 - v2) / v1).toBeLessThan(1e-4);
  });

  it("fuzzes 250 randomized 3D paths (including closed loops and extreme fillets) with zero NaN and watertight meshes", () => {
    const rand = mulberry32(20261210);
    for (let trial = 0; trial < 250; trial++) {
      const count = 2 + Math.floor(rand() * 7);
      const pts = [{ x: (rand() - 0.5) * 1000, y: (rand() - 0.5) * 1000, z: (rand() - 0.5) * 1000 }];
      for (let i = 1; i < count; i++) {
        const prev = pts[i - 1]!;
        const step = 40 + rand() * 500;
        const theta = rand() * Math.PI * 2;
        const phi = (rand() - 0.5) * Math.PI;
        pts.push({
          x: prev.x + Math.cos(theta) * Math.cos(phi) * step,
          y: prev.y + Math.sin(theta) * Math.cos(phi) * step,
          z: prev.z + Math.sin(phi) * step,
        });
      }
      const radiusMm = 4 + rand() * 20;
      const filletRadiusMm = rand() < 0.2 ? 0 : rand() < 0.7 ? radiusMm * (2 + rand() * 4) : 10000;
      const closed = count >= 4 && rand() < 0.25;
      const path: SweptDiskPath = { pointsMm: pts, radiusMm, filletRadiusMm, closed };
      const mesh = tessellateSweptDisk([path], { radialSegments: 8, arcSegmentsPerQuarter: 3 });
      if (mesh.indices.length > 0) {
        assertWatertightManifold(mesh.positionsMm, mesh.indices);
      }
      expect(Number.isFinite(sweptDiskPathLengthMm(path))).toBe(true);
    }
  });

  it("exposes translucent in SOLID_LOOKS", () => {
    expect(SOLID_LOOKS).toContain("translucent");
  });

  it("planPointsOf uses kindRow.shape.points and exportGlb emits BLEND alpha for translucent class solids", () => {
    const pack = definePack(
      { id: "tst", name: "Test Pack", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` },
      [
        contribute(CLASS_POINT, [{ id: "tst.envelope", label: "Envelope", discipline: "structure", ifc: { entity: "IfcBuildingElementProxy" }, recognize: { elementKinds: ["tst.envelope"] }, drawsUnder: "structure" }]),
        contribute(ELEMENT_KIND_POINT, [
          {
            kind: "tst.envelope",
            label: "Envelope",
            classId: "tst.envelope",
            shape: { fields: [{ name: "box", form: "text" }], points: () => [{ x: 100, y: 200 }, { x: 900, y: 800 }] },
            anchor: () => ({ x: 500, y: 500 }),
          },
        ]),
        contribute(CLASS_SOLIDS_POINT, [
          {
            classId: "tst.envelope",
            label: "Translucent test envelope",
            solids: () => [
              {
                look: "translucent",
                shape: {
                  form: "prism",
                  outline: [{ x: 100, y: 200 }, { x: 900, y: 200 }, { x: 900, y: 800 }, { x: 100, y: 800 }],
                  z0: 0,
                  z1: 500,
                  category: "structure",
                  role: "architecture",
                },
              },
            ],
          },
        ]),
      ],
    );
    const set = PackSet.create([pack]);
    const el = { id: asElementId("env-1"), kind: "tst.envelope", version: 1, authoredRev: {}, classId: "tst.envelope", box: "ok" } as unknown as BimElement;
    const pts = withPackSet(set, () => planPointsOf(el));
    expect(pts).toEqual([{ x: 100, y: 200 }, { x: 900, y: 800 }]);

    const model: ModelState = { modelId: "glb-translucent-test", revision: 0 as Revision, elements: { [el.id]: el }, connections: [], settings: DEFAULT_SETTINGS };
    bindModelPacks(model.modelId, set);
    try {
      const glb = exportGlb(model, { kind: "model" });
      expect(glb.scene.materials.some((m) => m.alphaMode === "BLEND" && m.baseColorFactor[3] < 0.8 && m.doubleSided)).toBe(true);
    } finally {
      unbindModelPacks(model.modelId);
    }
  });
});

it("lets unequal adjacent turns share their straight piece in either direction", () => {
  const points = [
    { x: 0, y: 0, z: 0 },
    { x: 1000, y: 0, z: 0 },
    { x: 1000, y: 120, z: 0 },
    { x: 1500, y: 120 + 500 * Math.sqrt(3), z: 0 },
  ];
  // A 90° turn trims 80 mm, a 30° turn trims 21.44 mm. Both fit the same 120 mm piece.
  const length = 2120 + 80 * (Math.PI * 2 / 3 - 2 * (1 + Math.tan(Math.PI / 12)));
  for (const pointsMm of [points, [...points].reverse()]) {
    const path = { pointsMm, radiusMm: 8, filletRadiusMm: 80 };
    expect(sweptDiskPathLengthMm(path)).toBeCloseTo(length, 8);
    expect(sampleSweptDiskCenterline(path)).toContainEqual({ x: expect.closeTo(920, 8), y: expect.closeTo(0, 8), z: expect.closeTo(0, 8) });
    const mesh = tessellateSweptDisk([path]);
    assertWatertightManifold(mesh.positionsMm, mesh.indices);
  }
});

it("keeps the cap perpendicular to the straight direction when a bend reaches the endpoint", () => {
  const points = [{ x: 0, y: 0, z: 0 }, { x: 200, y: 0, z: 0 }, { x: 200, y: 100, z: 0 }];
  for (const pointsMm of [points, [...points].reverse()]) {
    const mesh = tessellateSweptDisk([{ pointsMm, radiusMm: 8, filletRadiusMm: 100 }]);
    expect(mesh.boundsMm!.max.y).toBeCloseTo(100, 8);
  }
});
