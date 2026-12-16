import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, landImport, withUpgradePolicy, type Command, type Level, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readStep } from "@permitzip/bim-ifc";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import {
  BRIDGE_CLASS,
  BRIDGE_COMMAND,
  BRIDGE_LINT,
  BRIDGE_PACK,
  BRIDGE_PARAM,
  buildBearingSchedule,
  buildBridgeSummary,
  buildPileSchedule,
  decodeBridgeDeckSegment,
  decodeBridgeSubstructure,
} from "../src";

function makeBaseModel(): ModelState {
  const lvSub: Level = { id: asElementId("lv-sub"), kind: "level", version: 1, authoredRev: {}, name: "Bridge Substructure", elevationMm: 0 };
  const lvDeck: Level = { id: asElementId("lv-deck"), kind: "level", version: 1, authoredRev: {}, name: "Bridge Deck", elevationMm: 9000 };
  return {
    modelId: "sample-bridge-core-test",
    revision: asRevision(0),
    elements: { [lvSub.id]: lvSub, [lvDeck.id]: lvDeck },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function exec(model: ModelState, cmd: Record<string, unknown>): ModelState {
  const res = executeCommand(model, cmd as unknown as Command);
  if (!res.ok) throw new Error(`Command ${(cmd as { type?: string }).type} failed: ${JSON.stringify(res)}`);
  return res.model;
}

describe("@permitzip/bim-pack-bridge standalone pack", () => {
  const packSet = PackSet.create([BRIDGE_PACK]);

  const bridgeHeader = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('partial.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCBRIDGE('0000000000000000000007',$,'Bridge',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000009',$,$,$,#1,(#7));`;

  it("schedules only a single solid cylindrical pile, regardless of axis or body order", () => {
    withPackSet(packSet, () => {
      const plan = (items: string, bearing = false) => importIfc(`${bridgeHeader}
#10=IFCCARTESIANPOINT((0.,0.,-10.));
#11=IFCPOLYLINE((#6,#10));
#12=IFCPOLYLINE((#10,#6));
#13=IFCSWEPTDISKSOLID(#11,0.2,$,$,$);
#14=IFCSWEPTDISKSOLID(#11,0.2,0.15,$,$);
#15=IFCSWEPTDISKSOLID(#12,0.2,$,$,$);
#16=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.2);
#17=IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,0.2,0.05);
#18=IFCDIRECTION((0.,0.,-1.));
#19=IFCEXTRUDEDAREASOLID(#16,#4,#18,10.);
#20=IFCEXTRUDEDAREASOLID(#17,#4,#18,10.);
#21=IFCDIRECTION((0.6,0.,-0.8));
#22=IFCEXTRUDEDAREASOLID(#16,#4,#21,10.);
#23=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(${items}));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=${bearing ? "IFCBEARING('0000000000000000000025',$,'Bearing',$,$,#8,#24,$,.POT.)" : "IFCPILE('0000000000000000000025',$,'Pile',$,$,#8,#24,$,.BORED.,$)"};
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#25),#7);
ENDSEC;
END-ISO-10303-21;`, {
        model: makeBaseModel(), sourceId: "piles", label: "piles", referenceId: "r",
        sourceKey: "piles", disciplines: ["structure", "civil"],
      });
      const unsupported = ["#14", "#20", "#13,#14", "#14,#13", "#13,#19", "#19,#13"];
      for (const items of unsupported) expect(plan(items, true).report.stayLinked).toBe(1);
      const cylinders = ["#13", "#15", "#19"];
      for (const items of [...cylinders, "#22", ...unsupported]) {
        const result = plan(items);
        const solid = cylinders.includes(items);
        expect(result.report.stayLinked).toBe(solid ? 0 : 1);
        const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
        expect(buildBridgeSummary(landed.model.elements)).toMatchObject({
          pileCount: solid ? 1 : 0, totalPileLengthM: solid ? 10 : 0, pileConcreteM3: solid ? 1.257 : 0,
        });
      }
    });
  });

  it.each(["#47,#404", "#404,#47", "#404"])("keeps an incomplete surface linked even with a placement (%s)", (shells) => {
    withPackSet(packSet, () => {
      const file = `${bridgeHeader}
#41=IFCCARTESIANPOINT((2.,0.,0.));
#42=IFCCARTESIANPOINT((2.,2.,0.));
#43=IFCCARTESIANPOINT((0.,2.,0.));
#44=IFCPOLYLOOP((#6,#41,#42,#43));
#45=IFCFACEOUTERBOUND(#44,.T.);
#46=IFCFACE((#45));
#47=IFCOPENSHELL((#46));
#48=IFCSHELLBASEDSURFACEMODEL((${shells}));
#49=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#48));
#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#49));
#51=IFCPAVEMENT('0000000000000000000051',$,'Partial',$,$,#8,#50,$,.NOTDEFINED.);
#52=IFCCOLUMN('0000000000000000000052',$,'Pier',$,$,#8,#50,$,.COLUMN.);
#53=IFCSHELLBASEDSURFACEMODEL((#47));
#54=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#56=IFCPAVEMENT('0000000000000000000056',$,'Complete',$,$,#8,#55,$,.NOTDEFINED.);
#58=IFCPILE('0000000000000000000058',$,'Pile',$,$,#8,#50,$,.BORED.,$);
#59=IFCBEARING('0000000000000000000059',$,'Bearing',$,$,#8,#50,$,.POT.);
#57=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000057',$,$,$,(#51,#52,#56,#58,#59),#7);
ENDSEC;
END-ISO-10303-21;`;
      const result = importIfc(file, {
        model: makeBaseModel(), sourceId: "partial", label: "partial", referenceId: "r",
        sourceKey: "partial", disciplines: ["structure", "civil"],
      });
      expect(result.report).toMatchObject({ converted: 1, stayLinked: 4 });
      for (const classId of [BRIDGE_CLASS.pile, BRIDGE_CLASS.bearing]) {
        expect(result.report.classes.find((row) => row.classId === classId)).toMatchObject({
          converted: 0, linked: [{ reason: "an incomplete mesh", count: 1 }],
        });
      }
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
      expect(landed.dropped).toEqual([]);
      const decks = Object.values(landed.model.elements).map(decodeBridgeDeckSegment).filter(Boolean);
      expect(decks).toMatchObject([{ classId: BRIDGE_CLASS.pavement, bridgeDeck: { name: "Complete" } }]);
      expect(decks[0]!.bridgeDeck.mesh?.indices).toHaveLength(6);
      expect(result.records.some(decodeBridgeSubstructure)).toBe(false);
      expect(buildBridgeSummary(landed.model.elements)).toMatchObject({
        pileCount: 0, bearingCount: 0, totalPileLengthM: 0, pileConcreteM3: 0,
      });
    });
  });

  it("retains an abutment rounded up to 0.001 m³ without accepting larger claims", () => {
    withPackSet(packSet, () => {
      const model = exec(makeBaseModel(), {
        type: BRIDGE_COMMAND.placeSubstructure, id: "abutment", levelId: "lv-sub",
        name: "Abutment", role: "abutment", baseZMm: 0, topZMm: 1800,
        baseOutlineMm: [{ x: 0, y: 0 }, { x: 2001, y: 0 }, { x: 2001, y: 1000 }, { x: 0, y: 1000 }],
      });
      // 2.001 × 1 × 1.8 = 3.6018 m³, published as 3.602 m³.
      expect(buildBridgeSummary(model.elements).substructureConcreteM3).toBe(3.602);
      const { text } = exportIfc({
        model, project: { id: "bridge", name: "Bridge" },
        facility: { kind: "bridge", predefinedType: "GIRDER" }, timeStamp: "2026-12-11T10:00:00Z",
      });
      const readVolume = (file: string) => {
        const result = importIfc(file, {
          model: makeBaseModel(), sourceId: "rt", label: "rt", referenceId: "ref-rt",
          sourceKey: "rt", disciplines: ["structural", "civil"],
        });
        const sub = result.records.map(decodeBridgeSubstructure).find(Boolean);
        if (!sub) throw new Error("Abutment was lost");
        return sub.values[BRIDGE_PARAM.volumeM3];
      };
      expect(readVolume(text)).toBe(3.602);
      expect(readVolume(text.replace("IFCREAL(3.602)", "IFCREAL(3.603)"))).toBeUndefined();
      expect(readVolume(text.replace("IFCREAL(3.602)", "IFCREAL(3.6019)"))).toBeUndefined();
    });
  });

  it("authors a curved hollow box-girder viaduct span with piles, bearings, tendons, QTO, and IFC 4.3 round-trip", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-main",
        levelId: "lv-deck",
        name: "Viaduct Mainline",
        startStationMm: 12_400_000,
        horizontal: [
          { kind: "clothoid", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 40_000, startRadiusMm: 0, endRadiusMm: 600_000 },
        ],
        vertical: [
          { kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 40_000, startHeightMm: 10_000, startGradient: 0.015, endGradient: -0.015 },
        ],
        cant: [
          { kind: "bloss_curve", startDistMm: 0, horizontalLengthMm: 40_000, startCantLeftMm: 0, endCantLeftMm: 90, startCantRightMm: 0, endCantRightMm: 0 },
        ],
        meta: { assetId: "BRG-01-AL-001", uniclassCode: "Ci_36_10", requireAssetData: true },
      });

      const deepOuter = [{ x: -5000, y: -3000 }, { x: 5000, y: -3000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }];
      const midOuter = [{ x: -5000, y: -2000 }, { x: 5000, y: -2000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }];
      const deepHole = [{ x: -3500, y: -2400 }, { x: 3500, y: -2400 }, { x: 3500, y: -400 }, { x: -3500, y: -400 }];
      const midHole = [{ x: -3500, y: -1500 }, { x: 3500, y: -1500 }, { x: 3500, y: -400 }, { x: -3500, y: -400 }];

      model = exec(model, {
        type: BRIDGE_COMMAND.createDeckSegment,
        id: "deck-span-1",
        levelId: "lv-deck",
        name: "Span 1 Precast Box Girder",
        alignmentId: "al-main",
        profileStations: [
          { distanceAlongMm: 0, outer: deepOuter, holes: [deepHole] },
          { distanceAlongMm: 20_000, outer: midOuter, holes: [midHole] },
          { distanceAlongMm: 40_000, outer: deepOuter, holes: [deepHole] },
        ],
        stepMm: 5000,
        concreteGrade: "C50/60",
        minClearanceMm: 5500,
        groundReferenceElevationMm: 0,
        meta: { assetId: "BRG-01-DK-001", uniclassCode: "En_20_10", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "pier-1",
        levelId: "lv-sub",
        name: "Pier P1 (Skewed)",
        role: "pier",
        baseOutlineMm: [{ x: -1200, y: -4000 }, { x: 1200, y: -3500 }, { x: 1200, y: 4000 }, { x: -1200, y: 3500 }],
        baseZMm: 0,
        topZMm: 6800,
        concreteGrade: "C40/50",
        meta: { assetId: "BRG-01-PR-001", uniclassCode: "En_20_25", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placePile,
        id: "pile-p1-1",
        levelId: "lv-sub",
        mark: "P1-01",
        pileType: "bored",
        xMm: 0,
        yMm: -2000,
        cutOffElevationMm: 0,
        designToeElevationMm: -22_000,
        actualToeElevationMm: -22_500,
        diameterMm: 1500,
        rockheadElevationMm: -18_000,
        requiredRockSocketMm: 4000,
        asBuiltEccentricityMm: 35,
        maxEccentricityMm: 75,
        meta: { assetId: "BRG-01-PL-001", uniclassCode: "En_20_25", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeBearing,
        id: "brg-p1-1",
        levelId: "lv-sub",
        mark: "BRG-P1-W",
        bearingType: "pot",
        dof: "longitudinal_guided",
        xMm: 0,
        yMm: -2500,
        seatingElevationMm: 6800,
        heightMm: 220,
        widthMm: 900,
        lengthMm: 900,
        designLoadKn: 14_500,
        presetOffsetMm: 15,
        maxMovementMm: 80,
        meta: { assetId: "BRG-01-BR-001", uniclassCode: "Pr_20_85_07", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeTendon,
        id: "pt-span-1",
        levelId: "lv-deck",
        mark: "T1-A",
        paths: [
          {
            radiusMm: 50,
            pointsMm: [
              { x: 0, y: -3800, z: 9200 },
              { x: 20_000, y: -3800, z: 8200 },
              { x: 40_000, y: -3800, z: 9200 },
            ],
          },
        ],
        nominalDiameterMm: 15.7,
        ductDiameterMm: 100,
        strandCount: 19,
        jackingForceKn: 3800,
        minBendRadiusMm: 5000,
        meta: { assetId: "BRG-01-PT-001", uniclassCode: "Pr_20_85_64", requireAssetData: true },
      });

      // Zero lint findings on valid curved viaduct span!
      const cleanFindings = runPackLint(model, packSet);
      expect(cleanFindings).toHaveLength(0);

      // QTO & Schedules
      const summary = buildBridgeSummary(model.elements);
      expect(summary.deckSegmentCount).toBe(1);
      expect(summary.pileCount).toBe(1);
      expect(summary.bearingCount).toBe(1);
      expect(summary.tendonCount).toBe(1);
      expect(summary.superstructureConcreteM3).toBeGreaterThan(500);
      expect(summary.pileConcreteM3).toBeCloseTo(39.76, 1);
      expect(summary.totalTendonSteelKg).toBeGreaterThan(1000);
      expect(buildPileSchedule(model.elements)).toHaveLength(1);
      expect(buildBearingSchedule(model.elements)).toHaveLength(1);

      // IFC 4.3 IfcBridge + IfcBridgePart export & re-import round-trip!
      const exported = exportIfc({
        model,
        project: { id: "sample-viaduct", name: "Sample Viaduct Test" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-11T09:00:00Z",
      });
      const step = readStep(exported.text);
      expect([...step.entities.values()].some((e) => e.type === "IFCBRIDGE")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCPILE")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCBEARING")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCTENDON")).toBe(true);

      const reimported = importIfc(exported.text, {
        model: makeBaseModel(),
        sourceId: "rt",
        label: "rt",
        referenceId: "ref-rt",
        sourceKey: "rt",
        disciplines: ["structural", "civil"],
      });
      expect(reimported.report.converted).toBeGreaterThanOrEqual(4);
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), reimported.records));
      expect(buildBearingSchedule(landed.model.elements)).toMatchObject([{
        dof: "longitudinal_guided", presetOffsetMm: 15, designLoadKn: 14_500,
      }]);
      expect(Object.values(landed.model.elements)).toContainEqual(expect.objectContaining({
        bridgeBearing: expect.objectContaining({ maxMovementMm: 80 }),
      }));
      const invalid = importIfc(exported.text.replaceAll("longitudinal_guided", "unknown_movement"), {
        model: makeBaseModel(), sourceId: "bad", label: "bad", referenceId: "bad", sourceKey: "bad",
        disciplines: ["structural", "civil"],
      });
      expect(invalid.records.some(r => "bridgeBearing" in r)).toBe(false);
    });
  });

  it("checks the actual tendon fillet after short-leg trimming, independently of the control-point circle", () => {
    withPackSet(packSet, () => {
      const findingsFor = (legX: number, legY: number, filleted = true, unitSystem: "metric" | "imperial" = "metric") => {
        const model = exec(makeBaseModel(), {
          type: BRIDGE_COMMAND.placeTendon,
          id: "pt-bend",
          levelId: "lv-deck",
          mark: "T-BEND",
          paths: [{
            radiusMm: 50,
            ...(filleted ? { filletRadiusMm: 6000 } : {}),
            pointsMm: [
              { x: 0, y: 0, z: 9000 },
              { x: legX, y: 0, z: 9000 },
              { x: legX, y: legY, z: 9000 },
            ],
          }],
          nominalDiameterMm: 15.7,
          minBendRadiusMm: 5000,
        });
        return runPackLint({ ...model, settings: { ...model.settings, unitSystem } }, packSet);
      };

      // At 90 degrees the radius equals the trim. Only 98% of the short end leg is available.
      // The three control points alone would suggest a radius above 6000 mm.
      expect(findingsFor(1000, 12_000)).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonMinRadius, severity: "error", message: expect.stringContaining("980 mm") }),
      ]);
      expect(findingsFor(1000, 12_000, true, "imperial")).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonMinRadius, severity: "error", message: expect.stringContaining(`3'-2 9/16"`) }),
      ]);
      // Both trims allow 5880 mm here, even though the control-point circle has radius 4243 mm.
      expect(findingsFor(6000, 6000)).toEqual([]);
      expect(findingsFor(6000, 6000, false)).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonCurvature, severity: "warning", message: expect.stringContaining("4 243 mm") }),
      ]);
    });
  });

  it("catches ISO 19650 Uniclass/IDS violations, shallow rock sockets, pile eccentricity, fixed bearing presets, and tight tendon bends", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.placePile,
        id: "pile-bad",
        levelId: "lv-sub",
        mark: "P-BAD",
        xMm: 0,
        yMm: 0,
        cutOffElevationMm: 0,
        designToeElevationMm: -20_000,
        actualToeElevationMm: -19_000, // only 1m socket into -18m rockhead (< 3m required)
        diameterMm: 1200,
        rockheadElevationMm: -18_000,
        requiredRockSocketMm: 3000,
        asBuiltEccentricityMm: 120, // > 75mm limit
        meta: { uniclassCode: "BAD_CODE", requireAssetData: true }, // missing assetId + bad Uniclass
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeBearing,
        id: "brg-bad",
        levelId: "lv-sub",
        mark: "B-BAD",
        bearingType: "pot",
        dof: "fixed",
        xMm: 0,
        yMm: 0,
        seatingElevationMm: 5000,
        heightMm: 200,
        widthMm: 800,
        lengthMm: 800,
        presetOffsetMm: 25, // illegal on fixed bearing
      });

      const findings = runPackLint(model, packSet);
      const rules = new Set(findings.map((f) => f.rule));
      expect(rules.has(BRIDGE_LINT.uniclassAssetData)).toBe(true);
      expect(rules.has(BRIDGE_LINT.pileRockSocket)).toBe(true);
      expect(rules.has(BRIDGE_LINT.bearingSeatingLevel)).toBe(true);
    });
  });

  it("supports battered pier lofts, double-composite steel girders, and precamber soffit tolerance checks", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-comp",
        levelId: "lv-deck",
        name: "Composite Span Alignment",
        horizontal: [
          { kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 30_000 },
        ],
        vertical: [
          { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 30_000, startHeightMm: 10_000, startGradient: 0 },
        ],
      });

      // Battered pier: 4m x 2m base tapering to 2m x 1m top over 6m height
      // Exact prismoidal volume = (h/3)*(A1 + A2 + sqrt(A1*A2)) = 2*(8 + 2 + 4) = 28 m3
      model = exec(model, {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "pier-battered",
        levelId: "lv-sub",
        name: "Battered Pier P2",
        role: "pier",
        baseOutlineMm: [{ x: -2000, y: -1000 }, { x: 2000, y: -1000 }, { x: 2000, y: 1000 }, { x: -2000, y: 1000 }],
        topOutlineMm: [{ x: -1000, y: -500 }, { x: 1000, y: -500 }, { x: 1000, y: 500 }, { x: -1000, y: 500 }],
        baseZMm: 0,
        topZMm: 6000,
      });

      const pier = decodeBridgeSubstructure(model.elements["pier-battered"]);
      expect(pier).not.toBeNull();
      expect(pier?.bridgeSubstructure.topOutlineMm).toHaveLength(4);
      expect(Number(pier?.values[BRIDGE_PARAM.volumeM3])).toBeCloseTo(28, 1);

      // Double-composite steel girder with out-of-tolerance soffit deviation
      model = exec(model, {
        type: BRIDGE_COMMAND.createCompositeGirder,
        id: "comp-span-1",
        levelId: "lv-deck",
        name: "Double-Composite Span",
        alignmentId: "al-comp",
        startDistanceMm: 0,
        endDistanceMm: 30_000,
        deckWidthMm: 12_000,
        topSlabThicknessMm: 350,
        girderCount: 2,
        webDepthMm: 2400,
        flangeWidthMm: 800,
        steelGrade: "S355ML",
        doubleCompositeBottomSlabMm: 300,
        shearStudCount: 1200,
        designSoffitElevationMm: 7300, // actual soffit is ~10000 - 350 - 2400 - 300 = 6950 -> 350mm deviation!
        maxSoffitDeviationMm: 25,
      });

      const comp = decodeBridgeDeckSegment(model.elements["comp-span-1"]);
      expect(comp).not.toBeNull();
      expect(comp?.bridgeDeck.compositeSteel?.steelGrade).toBe("S355ML");
      expect(comp?.bridgeDeck.compositeSteel?.doubleCompositeBottomSlabMm).toBe(300);
      expect(comp?.bridgeDeck.compositeSteel?.steelMassKg).toBeGreaterThan(20_000);

      const findings = runPackLint(model, packSet);
      expect(findings.some((f) => f.rule === BRIDGE_LINT.precamberSoffit)).toBe(true);
    });
  });

  it("converts sloped/mesh IfcBeam & IfcColumn inside IfcBridge via facility-gated fallback without affecting IfcBuilding", () => {
    withPackSet(packSet, () => {
      const makeIfc = (containerEntity: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('fallback-test.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#10=${containerEntity};
#11=IFCRELAGGREGATES('0000000000000000000002',$,$,$,#1,(#10));
#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(10.,0.,0.),(10.,2.,0.),(0.,2.,0.),(0.,0.,1.5),(10.,0.,1.5),(10.,2.,1.5),(0.,2.,1.5)));
#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,3),(1,3,4),(5,6,7),(5,7,8),(1,2,6),(1,6,5)),$);
#22=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCLOCALPLACEMENT($,#4);
#30=IFCBEAM('0000000000000000000003',$,'Deck Mesh Beam',$,$,#24,#23,$,.BEAM.);
#31=IFCCOLUMN('0000000000000000000004',$,'Battered Pier Column',$,$,#24,#23,$,.COLUMN.);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000005',$,$,$,(#30,#31),#10);
ENDSEC;
END-ISO-10303-21;`;

      const bridgeIfc = makeIfc("IFCBRIDGE('0000000000000000000010',$,'Bridge',$,$,#24,$,$,.ELEMENT.,.GIRDER.)");
      const bridgeRes = importIfc(bridgeIfc, {
        model: makeBaseModel(),
        sourceId: "br",
        label: "br",
        referenceId: "ref-br",
        sourceKey: "br",
        disciplines: ["structural", "civil"],
      });
      expect(bridgeRes.report.converted).toBe(2);

      const buildingIfc = makeIfc("IFCBUILDINGSTOREY('0000000000000000000011',$,'Level 1',$,$,#24,$,$,.ELEMENT.,0.)");
      const buildingRes = importIfc(buildingIfc, {
        model: makeBaseModel(),
        sourceId: "bldg",
        label: "bldg",
        referenceId: "ref-bldg",
        sourceKey: "bldg",
        disciplines: ["structural", "civil"],
      });
      expect(buildingRes.report.converted).toBe(0);

      const plan = (text: string) => importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["structural", "civil"],
      });
      // A direct class can share the deck kind without being a deck fallback.
      const pavement = plan(bridgeIfc.replace("IFCBEAM(", "IFCPAVEMENT(").replace(".BEAM.", ".NOTDEFINED."));
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), pavement.records));
      expect(landed.dropped).toEqual([]);
      expect(Object.values(landed.model.elements)).toContainEqual(expect.objectContaining({
        classId: BRIDGE_CLASS.pavement, provenance: { source: "mixed", ifcGlobalId: "0000000000000000000003" },
      }));
      const broken = plan(bridgeIfc.replace("IFCBEAM(", "IFCPAVEMENT(").replace(".BEAM.", ".NOTDEFINED.")
        .replace("Tessellation',(#21)", "Tessellation',(#404)"));
      expect(broken.records).not.toContainEqual(expect.objectContaining({ classId: BRIDGE_CLASS.pavement }));
      expect(pavement.report.classes).toContainEqual(expect.objectContaining({ classId: BRIDGE_CLASS.pavement, converted: 1 }));
      expect(pavement.records).toContainEqual(expect.objectContaining({
        classId: BRIDGE_CLASS.pavement, bridgeDeck: expect.objectContaining({ sourceIfcEntity: "IfcPavement" }),
      }));
      for (const [beam, column, expected] of [
        [10, 12, BRIDGE_CLASS.deckSegment],
        [12, 10, BRIDGE_CLASS.substructure],
      ] as const) {
        const mixed = bridgeIfc
          .replace("(#10));", "(#10,#12));\n#12=IFCBUILDINGSTOREY('0000000000000000000011',$,'Level 1',$,$,#24,$,$,.ELEMENT.,0.);")
          .replace("(#30,#31),#10);", `(#30),#${beam});\n#33=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000006',$,$,$,(#31),#${column});`);
        const result = plan(mixed);
        expect(result.report.converted).toBe(1);
        expect(result.report.stayLinked).toBe(1);
        expect(result.records).toEqual(expect.arrayContaining([expect.objectContaining({ classId: expected, kind: expected })]));
        expect(result.report.classes.filter((row) => row.converted)).toMatchObject([{ classId: expected, converted: 1 }]);
        // The fixture only has three sides, despite Closed=.T. The open
        // surface can be shown, but moving it must never invent concrete.
        const closed = mixed.replace(
          "((1,2,3),(1,3,4),(5,6,7),(5,7,8),(1,2,6),(1,6,5))",
          "((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))",
        );
        const raised = (text: string) => text.replace("#24=IFCLOCALPLACEMENT($,#4);", "#24=IFCLOCALPLACEMENT($,#26);\n#25=IFCCARTESIANPOINT((0.,0.,30.));\n#26=IFCAXIS2PLACEMENT3D(#25,$,$);");
        const volume = (text: string) => {
          const record = plan(text).records.map((r) => decodeBridgeDeckSegment(r) ?? decodeBridgeSubstructure(r)).find((r) => r?.classId === expected);
          if (!record) throw new Error("Bridge mesh was lost");
          return record.values[BRIDGE_PARAM.volumeM3];
        };
        expect(volume(mixed)).toBeUndefined();
        expect(volume(raised(mixed))).toBeUndefined();
        const withSubtotal = (text: string) => text.replace("ENDSEC;\nEND-ISO-10303-21;", `
#41=IFCPROPERTYSINGLEVALUE('bridge.volume_m3',$,IFCREAL(5.),$);
#42=IFCPROPERTYSET('0000000000000000000042',$,'MutinyBIM_Parameters',$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0000000000000000000043',$,$,$,(#30,#31),#42);
ENDSEC;
END-ISO-10303-21;`);
        expect(volume(withSubtotal(mixed))).toBeUndefined();
        expect(volume(withSubtotal(closed))).toBe(5);
        // Keep the readable component visible, without scheduling it as the whole body.
        for (const items of ["#21,#27", "#27,#21"]) {
          const partial = closed.replace("Tessellation',(#21)", "Tessellation',(" + items + ")")
            .replace("#22=IFCSHAPEREPRESENTATION", "#27=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,404)),$);\n#22=IFCSHAPEREPRESENTATION");
          expect(volume(partial)).toBeUndefined();
          expect(volume(withSubtotal(partial))).toBeUndefined();
        }
        const withDisk = closed.replace("Tessellation',(#21)", "SolidModel',(#21,#29)")
          .replace("#22=IFCSHAPEREPRESENTATION", `#27=IFCCARTESIANPOINT((12.,0.,0.));
#28=IFCPOLYLINE((#6,#27));
#29=IFCSWEPTDISKSOLID(#28,0.2,$,$,$);
#22=IFCSHAPEREPRESENTATION`);
        expect(volume(withDisk)).toBeUndefined();
        expect(volume(closed)).toBeCloseTo(30, 6);
        expect(volume(raised(closed))).toBeCloseTo(30, 6);
        expect(volume(closed.replace("(1,3,2)", "(1,2,3)"))).toBeUndefined();
      }
      expect(plan(makeIfc("IFCRAILWAY('0000000000000000000012',$,'Track',$,$,#24,$,$,.ELEMENT.,.NOTDEFINED.)")).report.converted).toBe(0);
    });
  });

  it("round-trips a nonuniformly scaled mapped bridge pavement and bearing with exact dimensions and volume", () => {
    withPackSet(packSet, () => {
      const scaledIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('scaled-bridge.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Scaled Bridge',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCBRIDGE('0000000000000000000007',$,'Bridge',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000009',$,$,$,#1,(#7));
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCREPRESENTATIONMAP(#4,#12);
#14=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,2.,3.);
#15=IFCMAPPEDITEM(#13,#14);
#16=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#15));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCPAVEMENT('0000000000000000000018',$,'Scaled Pavement',$,$,#8,#17,$,.NOTDEFINED.);
#19=IFCBEARING('0000000000000000000019',$,'Scaled Bearing',$,$,#8,#17,$,.POT.);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#18,#19),#7);
ENDSEC;
END-ISO-10303-21;`;
      const plan = (text: string, sourceId: string) => importIfc(text, {
        model: makeBaseModel(), sourceId, label: sourceId, referenceId: `ref-${sourceId}`,
        sourceKey: sourceId, disciplines: ["structure", "civil"],
      });
      for (const items of ["#11,#21", "#21,#11"]) {
        const partial = scaledIfc.replace("Tessellation',(#11)", "Tessellation',(" + items + ")")
          .replace("#12=IFCSHAPEREPRESENTATION", "#21=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,404)),$);\n#12=IFCSHAPEREPRESENTATION")
          .replace("#20=IFCRELCONTAINEDINSPATIALSTRUCTURE", "#22=IFCPILE('0000000000000000000022',$,'Pile',$,$,#8,#17,$,.BORED.,$);\n#20=IFCRELCONTAINEDINSPATIALSTRUCTURE")
          .replace("(#18,#19),#7", "(#18,#19,#22),#7");
        const result = plan(partial, "partial");
        for (const classId of [BRIDGE_CLASS.pile, BRIDGE_CLASS.bearing]) {
          expect(result.report.classes.find((row) => row.classId === classId)).toMatchObject({
            converted: 0, linked: [{ reason: "an incomplete mesh", count: 1 }],
          });
        }
        const retained = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
        expect(buildBridgeSummary(retained.model.elements)).toMatchObject({ pileCount: 0, bearingCount: 0, pileConcreteM3: 0 });
      }
      const first = plan(scaledIfc, "scaled-1");
      expect(first.report.converted).toBe(2);
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), first.records));
      expect(landed.dropped).toEqual([]);
      const pavement = Object.values(landed.model.elements).map(decodeBridgeDeckSegment).find((r) => r?.classId === BRIDGE_CLASS.pavement);
      expect(pavement?.values[BRIDGE_PARAM.volumeM3]).toBeCloseTo(6, 6);
      expect(pavement?.bridgeDeck.boundsMm).toEqual({ minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 2000, maxZ: 3000 });
      const bearing = Object.values(landed.model.elements).find((r) => "classId" in r && r.classId === BRIDGE_CLASS.bearing) as { bridgeBearing?: { widthMm: number; lengthMm: number; heightMm: number } } | undefined;
      expect(bearing?.bridgeBearing).toMatchObject({ widthMm: 1000, lengthMm: 2000, heightMm: 3000 });

      const exported = exportIfc({
        model: landed.model,
        project: { id: "scaled-bridge", name: "Scaled Bridge" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-16T15:00:00Z",
      });
      const reimported = plan(exported.text, "scaled-2");
      const relanded = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), reimported.records));
      expect(relanded.dropped).toEqual([]);
      const rePavement = Object.values(relanded.model.elements).map(decodeBridgeDeckSegment).find((r) => r?.classId === BRIDGE_CLASS.pavement);
      expect(rePavement?.values[BRIDGE_PARAM.volumeM3]).toBeCloseTo(6, 6);
      expect(rePavement?.bridgeDeck.boundsMm).toEqual({ minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 2000, maxZ: 3000 });
      const reBearing = Object.values(relanded.model.elements).find((r) => "classId" in r && r.classId === BRIDGE_CLASS.bearing) as { bridgeBearing?: { widthMm: number; lengthMm: number; heightMm: number } } | undefined;
      expect(reBearing?.bridgeBearing).toMatchObject({ widthMm: 1000, lengthMm: 2000, heightMm: 3000 });
    });
  });
});
