import { GeometryWriter } from "../src/geometry";
import { boundsOf, GeometryReader } from "../src/import/geometry";
import { readStep } from "../src/read";
import { serializeStep, StepGraph } from "../src/step";
import { readIfcSource } from "../src";

const LINEAR_PLACEMENT_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [Alignment-basedReferenceView]'),'2;1');
FILE_NAME('linear-placement.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Bridge',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCSITE('0000000000000000000002',$,'Site',$,$,#8,$,$,.ELEMENT.,$,$,$,$,$);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#7));
#10=IFCBRIDGE('0000000000000000000004',$,'Viaduct',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#11=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#7,(#10));
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCDIRECTION((1.,0.));
#22=IFCAXIS2PLACEMENT2D(#20,#21);
#23=IFCVECTOR(#21,1.);
#24=IFCLINE(#20,#23);
#25=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#24);
#26=IFCCOMPOSITECURVE((#25),.F.);
#30=IFCCARTESIANPOINT((0.,10.));
#31=IFCDIRECTION((1.,0.05));
#32=IFCAXIS2PLACEMENT2D(#30,#31);
#33=IFCVECTOR(#31,1.);
#34=IFCLINE(#30,#33);
#35=IFCCURVESEGMENT(.CONTINUOUS.,#32,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#34);
#36=IFCGRADIENTCURVE((#35),.F.,#26,$);
#40=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(50.),2.,-1.,0.,#36);
#41=IFCAXIS2PLACEMENTLINEAR(#40,$,$);
#42=IFCLINEARPLACEMENT(#8,#41,$);
#50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#51=IFCEXTRUDEDAREASOLID(#50,$,#52,4.);
#52=IFCDIRECTION((0.,0.,1.));
#53=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#51));
#54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));
#55=IFCCOLUMN('0000000000000000000055',$,'Pier-50m',$,$,#42,#54,$,.PIERSTEM.);
#56=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000056',$,$,$,(#55),#10);
ENDSEC;
END-ISO-10303-21;`;

describe("IFC 4.3 IfcLinearPlacement & alignment curve resolution", () => {
  it("reads an unplaced alignment axis without accepting a missing column placement", () => {
    const text = LINEAR_PLACEMENT_IFC.replace("ENDSEC;\nEND-ISO", `#60=IFCSHAPEREPRESENTATION(#2,'Axis','Curve3D',(#36));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCALIGNMENT('0000000000000000000062',$,'Axis',$,$,$,#61,$,.NOTDEFINED.);
#63=IFCCOLUMN('0000000000000000000063',$,'Unplaced',$,$,$,#54,$,.PIERSTEM.);
ENDSEC;
END-ISO`);
    const src = readIfcSource(text, { sourceId: "axis", label: "Axis", disciplines: ["structural"] });
    const axis = src.products.find((p) => p.entity === "IfcAlignment");
    expect(axis?.alignment?.horizontal.reduce((sum, segment) => sum + segment.lengthMm, 0)).toBeCloseTo(100_000, -1);
    expect(src.products.filter((p) => p.entity === "IfcColumn")).toHaveLength(1);
    for (const ref of ["#999", "#6"]) {
      const broken = readIfcSource(text.replace("'Axis',$,$,$,#61", `'Axis',$,$,${ref},#61`), {
        sourceId: "broken", label: "Broken", disciplines: ["structural"],
      }).products.find((p) => p.entity === "IfcAlignment")!;
      expect(broken.placement).toBeNull();
      expect(broken.alignment).toBeUndefined();
      expect(broken.geometry.bounds).toBeNull();
      expect(broken.geometry.unread).toMatch(/placement/i);
    }
  });

  it("resolves IfcLinearPlacement with IfcGradientCurve + lateral/vertical offsets into world mm", () => {
    const src = readIfcSource(LINEAR_PLACEMENT_IFC, { sourceId: "lp1", label: "lp1", disciplines: ["structural"] });
    const pier = src.products.find((p) => p.entity === "IfcColumn");
    expect(pier).toBeDefined();
    expect(pier?.placement).not.toBeNull();
    expect(pier?.geometry.unread).toBeNull();
    // Distance 50m along +X, grade +0.05 from z=10m -> z = 12.5m; +2m lateral (+Y), -1m along curve normal -> x ≈ 50050, y = 2000, z ≈ 11500
    expect(pier!.placement!.origin.x).toBeCloseTo(50_050, -1);
    expect(pier!.placement!.origin.y).toBeCloseTo(2_000, -1);
    expect(pier!.placement!.origin.z).toBeCloseTo(11_500, -2);
    expect(pier!.geometry.extrusions).toHaveLength(1);
  });
});

it.each([true, false])("places sloped blocks in their alignment frame once (parallel faces %s)", (parallel) => {
  const graph = new StepGraph();
  const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
  const origin = { x: 30000, y: 50000, z: 2000 };
  const tangent = { x: 0, y: 1, z: 0 }, lateral = { x: -1, y: 0, z: 0 }, up = { x: 0, y: 0, z: 1 };
  const outline = [{ x: 30000, y: 50000 }, { x: 31000, y: 50000 }, { x: 31000, y: 52000 }, { x: 30000, y: 52000 }];
  const tilt = { at: outline[0]!, rise: { x: 0, y: 0.25 } };
  const shape = writer.blocks([{
    outline, z0: 2000, z1: 3000, tilt1: tilt, ...(parallel ? { tilt0: tilt } : {}),
  }], { origin, tangent, lateral, up });
  const file = readStep(serializeStep({
    description: ["Sloped block"], implementationLevel: "2;1", fileName: "slope.ifc", timeStamp: "2026-12-11T09:00:00",
    author: [], organization: [], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4X3_ADD2"],
  }, graph));
  const body = new GeometryReader(file, 1, () => 1).readShape({ kind: "ref", id: shape!.ref }, {
    o: origin, x: tangent, y: lateral, z: up,
  });
  expect(parallel ? body.extrusions : body.meshes).toHaveLength(1);
  const bounds = boundsOf([...body.points, ...body.meshWorldCorners])!;
  for (const axis of ["x", "y", "z"] as const) {
    expect(bounds.min[axis]).toBeCloseTo(origin[axis], 3);
    expect(bounds.max[axis]).toBeCloseTo({ x: 31000, y: 52000, z: 3500 }[axis], 3);
  }
});

it.each([1, -1])("places a pier by arc station and tangent, including the grade and signed turn %s", (sign) => {
  // A 100 m quarter-circle. Station 50 m lies strictly between drawing samples.
  const text = LINEAR_PLACEMENT_IFC
    .replace("#24=IFCLINE(#20,#23);", "#24=IFCCIRCLE(#22,100.);")
    .replace("IFCLENGTHMEASURE(100.),#24", `IFCLENGTHMEASURE(${sign * 50 * Math.PI}),#24`)
    .replace("IFCLENGTHMEASURE(100.),#34", "IFCLENGTHMEASURE(200.),#34")
    .replace("2.,-1.,0.,#36", "2.,0.,0.,#36");
  const src = readIfcSource(text, { sourceId: "arc", label: "Arc", disciplines: ["structural"] });
  const pier = src.products.find((p) => p.entity === "IfcColumn")!;
  const { origin, xAxis } = pier.placement!;
  const r = 100_000 - sign * 2000;
  expect(origin.x).toBeCloseTo(r * Math.sin(0.5), 5);
  expect(origin.y).toBeCloseTo(sign * (100_000 - r * Math.cos(0.5)), 5);
  expect(origin.z).toBeCloseTo(12_500, 5);
  expect(Math.atan2(xAxis.y, xAxis.x)).toBeCloseTo(sign * 0.5, 10);
});

it("uses the true station and heading on a clothoid unwinding into a straight", () => {
  // k(s)=(100-s)/50000 in metres. The first 51 m integrate to the
  // coordinates below by independent Simpson quadrature.
  const text = LINEAR_PLACEMENT_IFC
    .replace("#24=IFCLINE(#20,#23);", "#24=IFCCLOTHOID(#22,-223.60679774997897);")
    .replace("IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#24", "IFCLENGTHMEASURE(-100.),IFCLENGTHMEASURE(100.),#24")
    .replace("IFCLENGTHMEASURE(50.),2.,-1.,0.,#36", "IFCLENGTHMEASURE(51.),0.,0.,0.,#26");
  const src = readIfcSource(text, { sourceId: "exit", label: "Exit", disciplines: ["structural"] });
  const { origin, xAxis } = src.products.find((p) => p.entity === "IfcColumn")!.placement!;
  expect(origin.x).toBeCloseTo(50941.959671655284, 4);
  expect(origin.y).toBeCloseTo(2157.6833612265705, 4);
  expect(Math.atan2(xAxis.y, xAxis.x)).toBeCloseTo(0.07599, 10);
});

describe("alignment placement evidence", () => {
  function pier(before: string, after: string) {
    const source = readIfcSource(LINEAR_PLACEMENT_IFC.replace(before, after), {
      sourceId: "unresolved", label: "Unresolved", disciplines: ["structural"],
    });
    return source.products.find((product) => product.entity === "IfcColumn")!;
  }

  it.each([
    ["#41=IFCAXIS2PLACEMENTLINEAR(#40,$,$)", "#41=IFCAXIS2PLACEMENTLINEAR(#40,#52,#52)"],
    ["#41=IFCAXIS2PLACEMENTLINEAR(#40,$,$)", "#41=IFCAXIS2PLACEMENTLINEAR(#40)"],
    ["IFCLENGTHMEASURE(50.)", "IFCLENGTHMEASURE(1.E307)"],
    ["IFCLENGTHMEASURE(50.)", "IFCPARAMETERVALUE(50.)"],
    ["2.,-1.,0.,#36", "2.,1.E307,0.,#36"],
    ["IFCCOMPOSITECURVE((#25)", "IFCCOMPOSITECURVE((#999,#25)"],
    ["IFCGRADIENTCURVE((#35)", "IFCGRADIENTCURVE((#999)"],
    [".F.,#26,$", ".F.,#999,$"],
    [".F.,#26,$", ".F.,#36,$"],
    ["#30,#31", "#30,#999"],
    ["#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#24", "#22,IFCLENGTHMEASURE(0.),$, #24"],
    ["IFCLENGTHMEASURE(100.),#24", "IFCLENGTHMEASURE(100.),#999"],
    ["IFCLENGTHMEASURE(100.),#24", "IFCLENGTHMEASURE(0.),#24"],
    ["#8,#41,$", "#8,#999,$"],
    ["#6=IFCCARTESIANPOINT((0.,0.,0.))", "#6=IFCCARTESIANPOINT((1.E307,0.,0.))"],
    ["#8,#41,$", "#999,#41,$"],
    ["#8,#41,$", "#42,#41,$"],
    ["IFCLENGTHMEASURE(50.)", "$"],
    ["2.,-1.,0.,#36", "2.,-1.,0.,#999"],
    ["#42=IFCLINEARPLACEMENT(#8,#41,$);", "#42=IFCLOCALPLACEMENT(#43,#4);\n#43=IFCLINEARPLACEMENT(#8,#999,$);"],
  ])("does not substitute a parent frame for %s changed to %s", (before, after) => {
    const column = pier(before, after);
    expect(column.placement).toBeNull();
    expect(column.geometry.bounds).toBeNull();
    expect(column.geometry.extrusions).toEqual([]);
    expect(column.geometry.unread).toMatch(/placement/i);
  });

  it("keeps a valid local placement under a resolved linear placement", () => {
    const direct = pier("#8,#41,$", "#8,#41,$");
    const child = pier("#42=IFCLINEARPLACEMENT(#8,#41,$);", "#42=IFCLOCALPLACEMENT(#43,#4);\n#43=IFCLINEARPLACEMENT(#8,#41,$);");
    expect(child.placement?.origin).toEqual(direct.placement?.origin);
    expect(child.geometry.unread).toBeNull();
    expect(child.geometry.extrusions).toHaveLength(1);
  });

  it("uses a measured Cartesian alternative, never a dangling Cartesian reference", () => {
    expect(pier("#8,#41,$", "#8,#999,#4").placement?.origin).toEqual({ x: 0, y: 0, z: 0 });
    expect(pier("#8,#41,$", "#8,#41,#999").placement?.origin.x).toBeCloseTo(50_050, -1);
  });
});

describe("indexed alignment stationing", () => {
  function pier(segments: string) {
    const text = LINEAR_PLACEMENT_IFC
      .replace("#26=IFCCOMPOSITECURVE((#25),.F.);", `#27=IFCCARTESIANPOINTLIST2D(((0.,0.),(100.,0.),(0.,100.)),$);
#26=IFCINDEXEDPOLYCURVE(#27,${segments},.F.);`)
      .replace("2.,-1.,0.,#36", "0.,0.,0.,#26");
    return readIfcSource(text, { sourceId: "indices", label: "Indices", disciplines: ["structural"] })
      .products.find((p) => p.entity === "IfcColumn")!;
  }

  it("measures station and heading along the indexed path, using storage order only if omitted", () => {
    expect(pier("$").placement?.origin).toEqual({ x: 50_000, y: 0, z: 0 });
    const column = pier("(IFCLINEINDEX((1,3)),IFCLINEINDEX((3,2)))");
    expect(column.placement?.origin).toEqual({ x: 0, y: 50_000, z: 0 });
    expect(column.placement?.xAxis).toEqual({ x: 0, y: 1, z: 0 });
    expect(column.geometry.unread).toBeNull();
  });

  it.each(["(IFCLINEINDEX((1,4)))", "(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,1)))", "(IFCARCINDEX((1,2,3)))"])(
    "keeps unreadable or unsupported indexed paths unresolved for %s", segments => {
      const column = pier(segments);
      expect(column.placement).toBeNull();
      expect(column.geometry.bounds).toBeNull();
      expect(column.geometry.unread).toMatch(/placement/i);
    },
  );
});
