import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, landImport, withUpgradePolicy, type Command, type Level, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource, readStep } from "@permitzip/bim-ifc";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { BRIDGE_COMMAND, BRIDGE_PACK } from "@permitzip/bim-pack-bridge";
import {
  buildRailOleSchedule,
  buildRailSummary,
  decodeRailTrackCorridor,
  buildRailTrackSchedule,
  RAIL_CLASS,
  RAIL_COMMAND,
  RAIL_LINT,
  RAIL_PARAM,
  RAIL_PACK,
  type RailOleWireRecord,
} from "../src";

function makeBaseModel(): ModelState {
  const lv: Level = { id: asElementId("lv-rail"), kind: "level", version: 1, authoredRev: {}, name: "Trackbed", elevationMm: 0 };
  return {
    modelId: "rail-core-test",
    revision: asRevision(0),
    elements: { [lv.id]: lv },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function exec(model: ModelState, cmd: Record<string, unknown>): ModelState {
  const res = executeCommand(model, cmd as unknown as Command);
  if (!res.ok) throw new Error(`Command ${(cmd as { type?: string }).type} failed: ${JSON.stringify(res)}`);
  return res.model;
}

function mixedWiresIfc(facility: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('mixed.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Mixed',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCLOCALPLACEMENT($,#4);
#10=${facility}('0000000000000000000010',$,'Rail',$,$,#7,$,$,.ELEMENT.,${facility === "IFCRAILWAYPART" ? ".LATERAL.," : ""}.NOTDEFINED.);
#11=IFCBUILDINGSTOREY('0000000000000000000011',$,'Building',$,$,#7,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#1,(#10,#11));
#20=IFCCARTESIANPOINT((10.,0.,0.));
#21=IFCPOLYLINE((#6,#20));
#22=IFCSWEPTDISKSOLID(#21,0.005,$,$,$);
#23=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#30=IFCCABLECARRIERSEGMENT('0000000000000000000030',$,'Rail path',$,$,#7,#24,$,.NOTDEFINED.);
#31=IFCCABLECARRIERSEGMENT('0000000000000000000031',$,'Building path',$,$,#7,#24,$,.NOTDEFINED.);
#32=IFCCABLECARRIERSEGMENT('0000000000000000000032',$,'Rail conduit',$,$,#7,#24,$,.CONDUITSEGMENT.);
#33=IFCCABLESEGMENT('0000000000000000000033',$,'Building cable',$,$,#7,#24,$,$);
#34=IFCCABLECARRIERSEGMENT('0000000000000000000034',$,'Messenger',$,$,#7,#24,$,.CATENARYWIRE.);
#35=IFCCABLESEGMENT('0000000000000000000035',$,'Contact',$,$,#7,#24,$,.CONTACTWIRESEGMENT.);
#40=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000040',$,$,$,(#30,#32,#34,#35),#10);
#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000041',$,$,$,(#31,#33),#11);
ENDSEC;
END-ISO-10303-21;`;
}

describe("@permitzip/bim-pack-rail standalone pack", () => {
  const packSet = PackSet.create([BRIDGE_PACK, RAIL_PACK]);

  it("uses circular length for a vertical wire and its horizontal extent for the station span", () => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc("IFCRAILWAY")
        .replace("#20=IFCCARTESIANPOINT((10.,0.,0.));", "#20=IFCCARTESIANPOINTLIST3D(((10.,0.,0.),(0.,0.,10.),(-10.,0.,0.)));")
        .replace("#21=IFCPOLYLINE((#6,#20));", "#21=IFCINDEXEDPOLYCURVE(#20,(IFCARCINDEX((1,2,3))),.F.);");
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "arc", label: "circular", referenceId: "ref-arc",
        sourceKey: "arc", disciplines: ["civil", "electrical", "structural"],
      });
      const wires = result.records.filter(r => "railWire" in r);
      expect(wires).toHaveLength(2);
      for (const wire of wires) {
        expect(wire).toMatchObject({ railWire: { wireLengthM: 31.42, endDistanceMm: 20000 } });
      }
    });
  });

  it.each(["IFCRAILWAY", "IFCRAILWAYPART"])("counts only proven wires in a building mixed with a %s level", (facility) => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc(facility);
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["civil", "electrical", "structural"],
      });
      expect(result.report).toMatchObject({ converted: 2, stayLinked: 4 });
      const wires = result.records.filter((r) => "railWire" in r);
      expect(wires).toHaveLength(2);
      const summary = buildRailSummary(Object.fromEntries(result.records.map((r) => [r.id, r])));
      expect(summary).toMatchObject({ oleWireSpanCount: 2, totalOleWireLengthM: 20 });
      for (const [name, classId] of [
        ["Messenger", RAIL_CLASS.oleCatenaryWire],
        ["Contact", RAIL_CLASS.oleContactWire],
      ]) {
        expect(wires).toContainEqual(expect.objectContaining({ classId, railWire: expect.objectContaining({ name, wireLengthM: 10 }) }));
      }
      expect(result.report.classes.filter((row) => row.converted)).toEqual(expect.arrayContaining([
        expect.objectContaining({ classId: RAIL_CLASS.oleContactWire, converted: 1 }),
        expect.objectContaining({ classId: RAIL_CLASS.oleCatenaryWire, converted: 1 }),
      ]));
    });
  });

  it.each([
    ["CONTACTWIRESEGMENT", "CABLESEGMENT", 0],
    ["CABLESEGMENT", "CONTACTWIRESEGMENT", 0],
    ["USERDEFINED", "CONTACTWIRESEGMENT", 0],
    ["NOTDEFINED", "CONTACTWIRESEGMENT", 10],
    ["CONTACTWIRESEGMENT", "CONTACTWIRESEGMENT", 10],
  ] as const)("checks cable occurrence %s against type %s before counting wire", (occurrence, assigned, length) => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc("IFCRAILWAY")
        .replace(".CONTACTWIRESEGMENT.", `.${occurrence}.`)
        .replace("ENDSEC;\nEND-ISO", `#50=IFCCABLESEGMENTTYPE('0000000000000000000050',$,'Cable',$,$,$,$,$,$,.${assigned}.);
#51=IFCRELDEFINESBYTYPE('0000000000000000000051',$,$,$,(#35),#50);
ENDSEC;\nEND-ISO`);
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["civil", "electrical", "structural"],
      });
      const summary = buildRailSummary(Object.fromEntries(result.records.map((r) => [r.id, r])));
      // The explicitly typed messenger always accounts for 10 m.
      expect(summary.totalOleWireLengthM).toBe(10 + length);
    });
  });

  it.each([true, false])("tests dropper contact on the actual circular runs (on curve %s)", (onCurve) => {
    withPackSet(packSet, () => {
      // The midpoint of the first of 24 chords is over 21 mm inside a 10 m semicircle.
      const angle = Math.PI / 48;
      const r = onCurve ? 10 : 10 * Math.cos(angle);
      const xy = [r * Math.cos(angle), r * Math.sin(angle)].join(",");
      const text = mixedWiresIfc("IFCRAILWAY")
        .replace("'Contact',$,$,#7,#24", "'Contact',$,$,#7,#61")
        .replace("ENDSEC;\nEND-ISO", `#50=IFCCARTESIANPOINTLIST3D(((10.,0.,0.),(0.,10.,0.),(-10.,0.,0.)),$);
#51=IFCCARTESIANPOINTLIST3D(((10.,0.,1.),(0.,10.,1.),(-10.,0.,1.)),$);
#52=IFCINDEXEDPOLYCURVE(#50,(IFCARCINDEX((1,2,3))),.F.);
#53=IFCINDEXEDPOLYCURVE(#51,(IFCARCINDEX((1,2,3))),.F.);
#54=IFCSWEPTDISKSOLID(#52,0.005,$,$,$);
#55=IFCSWEPTDISKSOLID(#53,0.005,$,$,$);
#56=IFCCARTESIANPOINT((${xy},1.));
#57=IFCCARTESIANPOINT((${xy},0.));
#58=IFCPOLYLINE((#56,#57));
#59=IFCSWEPTDISKSOLID(#58,0.003,$,$,$);
#60=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#54,#59,#55));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
ENDSEC;\nEND-ISO`);
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "arc", label: "arc", referenceId: "ref-arc",
        sourceKey: "arc", disciplines: ["civil", "electrical", "structural"],
      });
      expect(result.records).toContainEqual(expect.objectContaining({
        classId: RAIL_CLASS.oleContactWire,
        railWire: expect.objectContaining({ name: "Contact", wireLengthM: onCurve ? 62.83 : 63.83 }),
      }));
    });
  });

  it("counts a parallel 6 mm wire while excluding a reversed dropper between the two main runs", () => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc("IFCRAILWAY")
        .replace("'Contact',$,$,#7,#24", "'Contact',$,$,#7,#61")
        .replace("ENDSEC;\nEND-ISO", `#50=IFCCARTESIANPOINT((0.,0.,1.));
#51=IFCCARTESIANPOINT((10.,0.,1.));
#52=IFCPOLYLINE((#50,#51));
#53=IFCSWEPTDISKSOLID(#52,0.005,$,$,$);
#54=IFCCARTESIANPOINT((0.,1.,0.));
#55=IFCCARTESIANPOINT((10.,1.,0.));
#56=IFCPOLYLINE((#54,#55));
#57=IFCSWEPTDISKSOLID(#56,0.003,$,$,$);
#58=IFCCARTESIANPOINT((5.,0.,1.));
#59=IFCCARTESIANPOINT((5.,0.,0.));
#60=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#57,#22,#63,#53));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCPOLYLINE((#58,#59));
#63=IFCSWEPTDISKSOLID(#62,0.003,$,$,$);
ENDSEC;\nEND-ISO`);
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["civil", "electrical", "structural"],
      });
      expect(result.records).toContainEqual(expect.objectContaining({
        classId: RAIL_CLASS.oleContactWire,
        railWire: expect.objectContaining({ name: "Contact", wireLengthM: 30 }),
      }));
      const summary = buildRailSummary(Object.fromEntries(result.records.map((r) => [r.id, r])));
      expect(summary.totalOleWireLengthM).toBe(40); // Plus the separate 10 m messenger.
    });
  });

  it.each(["#50", "#50,#22", "#22,#50"])("keeps a wire linked when a swept path has a bore (%s)", (items) => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc("IFCRAILWAYPART")
        .replace("#23=IFCSHAPEREPRESENTATION", "#50=IFCSWEPTDISKSOLID(#21,0.005,0.002,$,$);\n#23=IFCSHAPEREPRESENTATION")
        .replace("AdvancedSweptSolid',(#22)", `AdvancedSweptSolid',(${items})`);
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["civil", "electrical", "structural"],
      });
      expect(result.records.some((r) => "railWire" in r)).toBe(false);
    });
  });

  it("keeps a bounding box linked instead of measuring it as wire", () => {
    withPackSet(packSet, () => {
      const text = mixedWiresIfc("IFCRAILWAYPART")
        .replace("IFCSWEPTDISKSOLID(#21,0.005,$,$,$)", "IFCBOUNDINGBOX(#6,10.,1.,1.)")
        .replace("'Body','AdvancedSweptSolid'", "'Box','BoundingBox'");
      const result = importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["civil", "electrical", "structural"],
      });
      expect(result.records.some((r) => "railWire" in r)).toBe(false);
    });
  });

  it.each([0, Math.PI / 4])("keeps both wire lengths across IFC at heading %f", (angle) => {
    withPackSet(packSet, () => {
      const base = exec(makeBaseModel(), {
        type: BRIDGE_COMMAND.createAlignment, id: "axis", levelId: "lv-rail", name: "Straight",
        horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: angle, lengthMm: 10_000 }],
        vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 10_000, startHeightMm: 0, startGradient: 0 }],
      });
      for (const sag of [0, 500]) {
        const model = exec(base, {
          type: RAIL_COMMAND.createOleWireSpan, id: "wire", levelId: "lv-rail", name: "Wire",
          alignmentId: "axis", startDistanceMm: 0, endDistanceMm: 10_000,
          staggerMm: 0, catenarySagMm: sag, dropperSpacingMm: 5000,
        });
        // One 10 m contact wire, two 5 m horizontal half-spans on the messenger. Exclude the dropper.
        const expected = Math.round((10 + 2 * Math.hypot(5, sag / 1000)) * 100) / 100;
        const authored = buildRailSummary(model.elements);
        const file = exportIfc({ model, timeStamp: "2026-12-11T10:30:00Z", project: { id: "w", name: "Wire" }, facility: { kind: "railway", predefinedType: "TRACKSTRUCTURE" } });
        const imported = importIfc(file.text, {
          model: makeBaseModel(), sourceId: "wire-rt", label: "wire", referenceId: "wire-ref", sourceKey: "wire",
          disciplines: ["civil", "electrical", "structural"],
        });
        const restored = buildRailSummary(Object.fromEntries(imported.records.map((record) => [record.id, record])));
        const wire = imported.records.find((r) => "railWire" in r) as unknown as RailOleWireRecord;
        expect(wire.railWire.endDistanceMm).toBeCloseTo(10_000, 2);
        expect([authored.totalOleWireLengthM, restored.totalOleWireLengthM]).toEqual([expected, expected]);
      }
    });
  });

  it("authors an electrified curved railway corridor with track, turnout, OLE masts/wires, ETCS balise, clearance envelope, QTO, and IfcRailway round-trip", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-rail-1",
        levelId: "lv-rail",
        name: "Up Main High-Speed Line",
        startStationMm: 5_000_000,
        railHeadDistanceMm: 1500,
        horizontal: [
          { kind: "circular_arc", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 200_000, startRadiusMm: 2_500_000, endRadiusMm: 2_500_000 },
        ],
        vertical: [
          { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 200_000, startHeightMm: 0, startGradient: 0.005 },
        ],
        cant: [
          // Equilibrium cant at V=250 km/h, R=2500m is 11.8 * 62500 / 2500 = 295mm; with R=4000m? Wait: let's use V=160 km/h -> Deq=121mm, applied=90mm -> deficiency=31mm <= 110mm!
          { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 200_000, startCantLeftMm: 90, endCantLeftMm: 90, startCantRightMm: 0, endCantRightMm: 0 },
        ],
      });

      model = exec(model, {
        type: RAIL_COMMAND.createTrackCorridor,
        id: "trk-1",
        levelId: "lv-rail",
        name: "Up Main Ballasted Track",
        alignmentId: "al-rail-1",
        startDistanceMm: 0,
        endDistanceMm: 200_000,
        gaugeMm: 1435,
        railProfile: "UIC60",
        trackForm: "ballasted",
        designSpeedKmh: 160,
        maxCantDeficiencyMm: 110,
        meta: { assetId: "RL-UM-TRK-001", uniclassCode: "En_80_30", requireAssetData: true },
      });

      model = exec(model, {
        type: RAIL_COMMAND.placeTurnout,
        id: "to-1",
        levelId: "lv-rail",
        mark: "PTS-101A",
        turnoutType: "simple",
        hand: "right",
        frogRatio: "1:18.5",
        divergingRadiusMm: 1_200_000,
        lengthMm: 45_000,
        alignmentId: "al-rail-1",
        distanceAlongMm: 15_000,
        meta: { assetId: "RL-UM-TO-101", uniclassCode: "Pr_20_85_92", requireAssetData: true },
      });

      // OLE mast cleanly outside kinematic gauge (3200mm lateral offset)
      model = exec(model, {
        type: RAIL_COMMAND.placeOleStructure,
        id: "ole-m1",
        levelId: "lv-rail",
        mark: "OLE-05/01",
        structureType: "single_mast",
        voltageKv: 25,
        mastHeightMm: 7800,
        alignmentId: "al-rail-1",
        distanceAlongMm: 50_000,
        offsetLateralMm: 3200,
        meta: { assetId: "RL-UM-OLE-001", uniclassCode: "Ss_70_30_60", requireAssetData: true },
      });

      model = exec(model, {
        type: RAIL_COMMAND.createOleWireSpan,
        id: "ole-w1",
        levelId: "lv-rail",
        name: "25kV Wire Run 05",
        alignmentId: "al-rail-1",
        startDistanceMm: 0,
        endDistanceMm: 200_000,
        contactHeightMm: 5080,
        systemHeightMm: 1400,
        staggerMm: 200,
        mastSpacingMm: 50_000,
        meta: { assetId: "RL-UM-CAT-001", uniclassCode: "Pr_65_70_58", requireAssetData: true },
      });

      model = exec(model, {
        type: RAIL_COMMAND.placeSignalingAsset,
        id: "sig-bal-1",
        levelId: "lv-rail",
        mark: "BG-5010",
        category: "etcs_balise",
        alignmentId: "al-rail-1",
        distanceAlongMm: 100_000,
        offsetLateralMm: 0,
        meta: { assetId: "RL-UM-SIG-001", uniclassCode: "Pr_75_70_78", requireAssetData: true },
      });

      model = exec(model, {
        type: RAIL_COMMAND.createClearanceEnvelope,
        id: "env-gc",
        levelId: "lv-rail",
        name: "UIC GC Kinematic Gauge",
        alignmentId: "al-rail-1",
        startDistanceMm: 0,
        endDistanceMm: 200_000,
        gaugeStandard: "UIC_GC",
      });

      // Zero lint findings on valid corridor!
      const findings = runPackLint(model, packSet);
      expect(findings).toHaveLength(0);

      // QTO & Schedules
      const summary = buildRailSummary(model.elements);
      expect(summary.trackCorridorCount).toBe(1);
      expect(summary.totalTrackKm).toBeCloseTo(0.2, 3);
      expect(summary.totalRailSteelTonnes).toBeCloseTo(24.08, 1);
      expect(summary.totalSleepers).toBeGreaterThan(300);
      expect(summary.totalBallastM3).toBeGreaterThan(250);
      expect(summary.oleStructureCount).toBe(1);
      // Independently measure the two authored polylines, including stagger, grade and sag.
      const wire = model.elements[asElementId("ole-w1")] as unknown as RailOleWireRecord;
      let measuredMm = 0;
      for (const { pointsMm } of wire.railWire.paths.slice(0, 2)) {
        for (let i = 1; i < pointsMm.length; i++) {
          const a = pointsMm[i - 1]!;
          const b = pointsMm[i]!;
          measuredMm += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        }
      }
      expect(measuredMm).toBeGreaterThan(400_000);
      expect(summary.totalOleWireLengthM).toBe(Math.round(measuredMm / 10) / 100);
      expect(summary.turnoutCount).toBe(1);
      expect(summary.signalingAssetCount).toBe(1);
      expect(buildRailTrackSchedule(model.elements)).toHaveLength(1);
      expect(buildRailOleSchedule(model.elements)).toHaveLength(1);

      // IFC 4.3 IfcRailway + IfcLinearPlacement export & re-import round-trip!
      const exported = exportIfc({
        model,
        project: { id: "rail-proj", name: "High Speed Railway Corridor" },
        facility: { kind: "railway", predefinedType: "TRACKSTRUCTURE" },
        timeStamp: "2026-12-11T10:30:00Z",
      });
      const step = readStep(exported.text);
      const types = new Set([...step.entities.values()].map((e) => e.type));
      expect(types.has("IFCRAILWAY")).toBe(true);
      expect(types.has("IFCALIGNMENT")).toBe(true);
      expect(types.has("IFCRAIL")).toBe(true);
      expect(types.has("IFCELEMENTASSEMBLY")).toBe(true);
      expect(types.has("IFCLINEARPLACEMENT")).toBe(true);
      expect(types.has("IFCCABLESEGMENT")).toBe(true);
      expect(types.has("IFCSENSOR")).toBe(true);

      const reimported = importIfc(exported.text, {
        model: makeBaseModel(),
        sourceId: "rail-rt",
        label: "rail-rt",
        referenceId: "ref-rail-rt",
        sourceKey: "rail-rt",
        disciplines: ["civil", "electrical", "structural"],
      });
      expect(reimported.report.converted).toBeGreaterThanOrEqual(4);
    });
  });

  it("detects cross-discipline kinematic clearance clashes against a bridge pier, cant deficiency, OLE stagger violations, and missing Uniclass data", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-tight",
        levelId: "lv-rail",
        name: "Tight Curve Track",
        horizontal: [
          { kind: "circular_arc", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 100_000, startRadiusMm: 500_000, endRadiusMm: 500_000 },
        ],
        vertical: [
          { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 100_000, startHeightMm: 0, startGradient: 0 },
        ],
        cant: [
          { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 100_000, startCantLeftMm: 60, endCantLeftMm: 60, startCantRightMm: 0, endCantRightMm: 0 },
        ],
      });

      // V=160 km/h on R=500m -> D_eq = 604mm, applied = 60mm -> cant deficiency = 544mm >> 110mm!
      model = exec(model, {
        type: RAIL_COMMAND.createTrackCorridor,
        id: "trk-fast",
        levelId: "lv-rail",
        name: "Overspeed Curve",
        alignmentId: "al-tight",
        startDistanceMm: 0,
        endDistanceMm: 100_000,
        designSpeedKmh: 160,
        maxCantDeficiencyMm: 110,
        meta: { uniclassCode: "INVALID", requireAssetData: true },
      });

      // OLE wire with excessive stagger (+/- 420mm > 300mm) and too-low contact wire (4200mm < 4700mm)
      model = exec(model, {
        type: RAIL_COMMAND.createOleWireSpan,
        id: "ole-bad",
        levelId: "lv-rail",
        name: "Out-of-envelope OLE",
        alignmentId: "al-tight",
        startDistanceMm: 0,
        endDistanceMm: 100_000,
        contactHeightMm: 4200,
        staggerMm: 420,
      });

      // Kinematic clearance envelope along track
      model = exec(model, {
        type: RAIL_COMMAND.createClearanceEnvelope,
        id: "env-clash",
        levelId: "lv-rail",
        name: "UIC GC Gauge",
        alignmentId: "al-tight",
        startDistanceMm: 0,
        endDistanceMm: 100_000,
      });

      // Overbridge pier intruding into kinematic gauge at s ~ 20m (y ~ 400mm; gauge half-width ~ 1870mm)
      model = exec(model, {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "pier-foul",
        levelId: "lv-rail",
        name: "Fouling Overbridge Pier",
        role: "pier",
        baseOutlineMm: [
          { x: 19_000, y: 1200 },
          { x: 21_000, y: 1200 },
          { x: 21_000, y: 2400 },
          { x: 19_000, y: 2400 },
        ],
        baseZMm: -500,
        topZMm: 6500,
      });

      const findings = runPackLint(model, packSet);
      const rules = new Set(findings.map((f) => f.rule));
      expect(rules.has(RAIL_LINT.kinematicClearance)).toBe(true);
      expect(rules.has(RAIL_LINT.cantDeficiency)).toBe(true);
      expect(rules.has(RAIL_LINT.oleStaggerHeight)).toBe(true);
      const stagger = (unitSystem: "metric" | "imperial") =>
        runPackLint({ ...model, settings: { ...model.settings, unitSystem } }, packSet)
          .find((finding) => finding.rule === RAIL_LINT.oleStaggerHeight && finding.message.includes("stagger"))?.message;
      expect(stagger("metric")).toContain("stagger ±420 mm");
      expect(stagger("imperial")).toContain(`stagger ±1'-4 9/16"`);
      expect(rules.has(RAIL_LINT.uniclassAssetData)).toBe(true);
    });
  });
});

describe("Rail geometry, quantities and placement", () => {
  const packs = PackSet.create([BRIDGE_PACK, RAIL_PACK]);
  function line(angle = 0, slope = 0) {
    return exec(makeBaseModel(), {
      type: BRIDGE_COMMAND.createAlignment, id: "align", levelId: "lv-rail", name: "Straight",
      horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: angle, lengthMm: 100000 }],
      vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 100000, startHeightMm: 0, startGradient: slope }],
    });
  }
  const span = { levelId: "lv-rail", alignmentId: "align", startDistanceMm: 0, endDistanceMm: 100000 };
  const mast = { type: RAIL_COMMAND.placeOleStructure, id: "mast", levelId: "lv-rail", alignmentId: "align",
    mark: "M", distanceAlongMm: 50000, offsetLateralMm: 3200, offsetVerticalMm: 0 };
  const track = { type: RAIL_COMMAND.createTrackCorridor, id: "track", name: "Track", ...span,
    gaugeMm: 1600, trackForm: "slab", railProfile: "54E1", designSpeedKmh: 120 };
  const file = (model: ModelState) => exportIfc({ model, project: { id: "rt", name: "Track" },
    facility: { kind: "railway" }, timeStamp: "2026-12-11T10:00:00Z" }).text;
  const opts = { sourceId: "t", label: "track", referenceId: "rt", sourceKey: "t", disciplines: ["structural", "civil", "electrical"] };

  it("refuses to overwrite a level, an alignment or a previous mast", () => {
    withPackSet(packs, () => {
      const model = exec(line(), mast);
      const before = JSON.stringify(model);
      for (const cmd of [mast, { ...mast, id: "align" }, { ...track, id: "lv-rail" }]) expect(() => exec(model, cmd)).toThrow(/already in use/);
      expect(JSON.stringify(model)).toBe(before);
    });
  });

  it.each([[0, 0], [Math.PI / 4, 0], [Math.PI / 2, 0.02]])("places an upright mast only once at heading %f and slope %f", (angle, grade) => {
    withPackSet(packs, () => {
      const text = file(exec(line(angle, grade), mast));
      const b = readIfcSource(text, opts).products.find((p) => p.entity === "IfcElementAssembly")!.geometry.bounds!;
      expect((b.min.x + b.max.x) / 2).toBeCloseTo(50000 * Math.cos(angle) - 3200 * Math.sin(angle), 3);
      expect((b.min.y + b.max.y) / 2).toBeCloseTo(50000 * Math.sin(angle) + 3200 * Math.cos(angle), 3);
      expect(b.min.z).toBeCloseTo(50000 * grade, 3);
      expect(b.max.z - b.min.z).toBeCloseTo(7800, 3);
    });
  });

  it.each([0, Math.PI / 4])("retains both rail heads, slab bed and schedule at heading %f", (angle) => {
    withPackSet(packs, () => {
      const text = file(exec(line(angle), track));
      const convert = (source: string) => importIfc(source, { ...opts, model: makeBaseModel() }).records.map(decodeRailTrackCorridor).find(Boolean)?.railTrack;
      const result = convert(text)!;
      expect(result).toMatchObject({ trackLengthM: 100, gaugeMm: 1600, railProfile: "54E1", trackForm: "slab", sleeperCount: 0, designSpeedKmh: 120, railSteelKg: 10954 });
      const v = result.mesh!.positionsMm;
      const sides = new Set<number>();
      let low = Infinity;
      for (let i = 0; i < v.length; i += 3) {
        low = Math.min(low, v[i + 2]!);
        if (Math.abs(v[i + 2]!) < 0.01) sides.add(Math.sign(v[i + 1]! * Math.cos(angle) - v[i]! * Math.sin(angle)));
      }
      expect(sides).toEqual(new Set([-1, 1]));
      expect(low).toBeCloseTo(-480, 2);
      // The surviving mesh and complete schedule cannot account for a missing sibling.
      for (const list of ["#999999,$1", "$1,#999999"]) {
        const partial = text.replace(/'Tessellation',\(([^)]+)\)/g, `'Tessellation',(${list})`);
        const body = readIfcSource(partial, opts).products.find(p => p.entity === "IfcRail")!.geometry;
        expect(body.meshes?.length).toBeGreaterThan(0);
        expect(body.unread).toMatch(/incomplete/);
        expect(convert(partial)).toBeUndefined();
        expect(convert(partial.replace("IFCRAIL(", "IFCTRACKELEMENT("))).toBeUndefined();
      }
      expect(convert(text.replace("rail.track_form", "unknown"))).toBeUndefined();
    });
  });

  it.each([
    ["signal", RAIL_CLASS.signal],
    ["etcs_balise", RAIL_CLASS.sensor],
    ["axle_counter", RAIL_CLASS.sensor],
    ["aws_tpws", RAIL_CLASS.sensor],
    ["lineside_cabinet", RAIL_CLASS.commsAppliance],
    ["telecom_mast", RAIL_CLASS.commsAppliance],
  ] as const)("retains the %s class and category across IFC", (category, classId) => {
    withPackSet(packs, () => {
      const source = file(exec(line(), {
        type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align",
        mark: "S", category, distanceAlongMm: 1000,
      }));
      const result = importIfc(source, { ...opts, model: makeBaseModel() });
      expect(result.report.classes).toContainEqual(expect.objectContaining({ classId, converted: 1 }));
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
      expect(landed.dropped).toEqual([]);
      expect(Object.values(landed.model.elements)).toContainEqual(expect.objectContaining({
        classId,
        provenance: { source: opts.sourceId, ifcGlobalId: expect.any(String) },
        railSignal: expect.objectContaining({ category }),
      }));
      expect(result.records).toContainEqual(expect.objectContaining({ classId, railSignal: expect.objectContaining({ category }) }));
      const second = importIfc(file(landed.model), { ...opts, sourceId: "rt-2", sourceKey: "rt-2", model: makeBaseModel() });
      expect(second.records).toContainEqual(expect.objectContaining({ classId, railSignal: expect.objectContaining({ category }) }));
    });
  });

  it.each(["absent", "stale"])("exports the native category when the stored parameter is %s", (state) => {
    withPackSet(packs, () => {
      const model = exec(line(), {
        type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align",
        mark: "S", category: "axle_counter", distanceAlongMm: 1000,
      });
      // Models saved before the parameter existed have only the native category.
      const values: Record<string, string> = {};
      if (state === "stale") values[RAIL_PARAM.signalingCategory] = "aws_tpws";
      const s = { ...model.elements.s!, values };
      const source = file({ ...model, elements: { ...model.elements, s } });
      const result = importIfc(source, { ...opts, model: makeBaseModel() });
      expect(result.records).toContainEqual(expect.objectContaining({
        classId: RAIL_CLASS.sensor, railSignal: expect.objectContaining({ category: "axle_counter" }),
      }));
      expect(values[RAIL_PARAM.signalingCategory]).toBe(state === "stale" ? "aws_tpws" : undefined);
    });
  });

  it("refuses a signaling asset whose stated category disagrees with its IFC class", () => {
    withPackSet(packs, () => {
      const source = file(exec(line(), {
        type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align",
        mark: "S", category: "axle_counter", distanceAlongMm: 1000,
      }));
      expect(source).toContain("'axle_counter'");
      expect(source).toContain(".TRAINSENSOR.");
      for (const altered of [
        source.replace("'axle_counter'", "'telecom_mast'"),
        source.replace("'axle_counter'", "'unknown_signal'"),
        source.replace(".TRAINSENSOR.", ".SMOKESENSOR."),
      ]) {
        const result = importIfc(altered, { ...opts, model: makeBaseModel() });
        expect(result.report.stayLinked).toBeGreaterThan(0);
        expect(result.records.some((r) => "railSignal" in r)).toBe(false);
      }
    });
  });

  it("does not claim generic or building sensors and communications appliances as railway assets", () => {
    withPackSet(packs, () => {
      const mixed = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('mixed-sensors.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Mixed',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCBUILDING('0000000000000000000007',$,'Station',$,$,#8,$,$,.ELEMENT.,$,$,$);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCBUILDINGSTOREY('0000000000000000000009',$,'Level 1',$,$,#8,$,$,.ELEMENT.,0.);
#10=IFCRAILWAY('0000000000000000000010',$,'Main Line',$,$,#8,$,$,.ELEMENT.,.NOTDEFINED.);
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#1,(#7,#10));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#7,(#9));
#13=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.4,0.4);
#14=IFCDIRECTION((0.,0.,1.));
#15=IFCEXTRUDEDAREASOLID(#13,#4,#14,0.3);
#16=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#15));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#20=IFCSENSOR('0000000000000000000020',$,'Smoke Detector',$,$,#8,#17,$,.SMOKESENSOR.);
#21=IFCSENSOR('0000000000000000000021',$,'Untyped Sensor',$,$,#8,#17,$,$);
#22=IFCCOMMUNICATIONSAPPLIANCE('0000000000000000000022',$,'Office Router',$,$,#8,#17,$,.ROUTER.);
#23=IFCCOMMUNICATIONSAPPLIANCE('0000000000000000000023',$,'Untyped Appliance',$,$,#8,#17,$,$);
#24=IFCSENSOR('0000000000000000000024',$,'ETCS Balise',$,$,#8,#17,$,.TRAINSENSOR.);
#25=IFCCOMMUNICATIONSAPPLIANCE('0000000000000000000025',$,'LEU Cabinet',$,$,#8,#17,$,.LINESIDEELECTRONICUNIT.);
#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000030',$,$,$,(#20,#21,#22,#23),#9);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000031',$,$,$,(#24,#25),#10);
ENDSEC;
END-ISO-10303-21;`;
      const conflict = mixed.replace("ENDSEC;\nEND-ISO", `#40=IFCSENSORTYPE('0000000000000000000040',$,'Smoke',$,$,$,$,$,$,.SMOKESENSOR.);
#41=IFCRELDEFINESBYTYPE('0000000000000000000041',$,$,$,(#24),#40);
ENDSEC;
END-ISO`);
      const disputed = importIfc(conflict, { ...opts, model: makeBaseModel() });
      expect(disputed.report).toMatchObject({ converted: 1, stayLinked: 5 });
      expect(disputed.records.some((r) => "classId" in r && r.classId === RAIL_CLASS.sensor)).toBe(false);
      expect(disputed.records).toContainEqual(expect.objectContaining({ classId: RAIL_CLASS.commsAppliance }));
      const result = importIfc(mixed, { ...opts, model: makeBaseModel() });
      expect(result.report.converted).toBe(2);
      expect(result.report.stayLinked).toBe(4);
      expect(result.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ railSignal: expect.objectContaining({ category: "etcs_balise" }) }),
        expect.objectContaining({ railSignal: expect.objectContaining({ category: "lineside_cabinet" }) }),
      ]));
      expect(result.records.filter((r) => "classId" in r && r.classId === RAIL_CLASS.sensor)).toHaveLength(1);
      expect(result.records.filter((r) => "classId" in r && r.classId === RAIL_CLASS.commsAppliance)).toHaveLength(1);
    });
  });

  it("keeps the track element class when importing a complete schedule and mesh", () => {
    withPackSet(packs, () => {
      const source = file(exec(line(), track)).replace("IFCRAIL(", "IFCTRACKELEMENT(");
      const result = importIfc(source, { ...opts, model: makeBaseModel() });
      expect(result.report.classes).toContainEqual(expect.objectContaining({ classId: RAIL_CLASS.trackElement, converted: 1 }));
      expect(result.records).toContainEqual(expect.objectContaining({ classId: RAIL_CLASS.trackElement }));
    });
  });

  it("moves only the selected signaling asset, preserving offsets and identity", () => {
    withPackSet(packs, () => {
      const place = { type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align", mark: "BG",
        category: "etcs_balise", distanceAlongMm: 1000, offsetLateralMm: 80, offsetVerticalMm: 25, meta: { assetId: "asset" } };
      const model = exec(line(), place);
      const move = { type: RAIL_COMMAND.moveSignalingAsset, id: "s", distanceAlongMm: 4567 };
      expect(() => exec(model, place)).toThrow(/already in use/);
      expect(() => exec(model, { ...move, id: "align" })).toThrow(/signaling asset/);
      expect(() => exec(model, { ...move, distanceAlongMm: 100001 })).toThrow(/alignment length/);
      const moved = exec(model, move);
      expect(moved.elements.s).toMatchObject({ version: 2, railSignal: {
        xMm: 4567, yMm: 80, zMm: 25, mark: "BG", meta: { assetId: "asset" }, linearPlacement: { distanceAlongMm: 4567 },
      } });
      expect(moved.elements.align).toEqual(model.elements.align);
      expect(model.elements.s).toMatchObject({ railSignal: { xMm: 1000 } });
    });
  });

  it("retains track asset identity in the schedule and stored parameters after IFC import", () => {
    withPackSet(packs, () => {
      const meta = { assetId: "TRACK-015", uniclassCode: "Ss_70_30_60" };
      const text = file(exec(line(Math.PI / 4), { ...track, meta }));
      const records = importIfc(text, { ...opts, model: makeBaseModel() }).records;
      const elements = Object.fromEntries(records.map((r) => [r.id, r]));
      expect(buildRailTrackSchedule(elements)).toMatchObject([{ assetId: meta.assetId }]);
      const imported = records.map(decodeRailTrackCorridor).find(Boolean)!;
      expect(imported.railTrack.meta).toEqual(meta);
      expect(imported.values).toMatchObject({ "rail.asset_id": meta.assetId, "rail.uniclass_code": meta.uniclassCode });
    });
  });

  it("respects the modeled roof chamfers and station limits for lineside assets", () => {
    withPackSet(packs, () => {
      const base = exec(line(), {
        ...span, type: RAIL_COMMAND.createClearanceEnvelope, id: "env", name: "Envelope",
        startDistanceMm: 40000, endDistanceMm: 41000, halfWidthMm: 2000, heightMm: 5000,
        lateralMarginMm: 0, verticalMarginMm: 0,
      });
      const clashes = (distanceAlongMm: number, offsetLateralMm: number, offsetVerticalMm: number) =>
        runPackLint(exec(base, {
          type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align", mark: "S",
          category: "lineside_cabinet", distanceAlongMm, offsetLateralMm, offsetVerticalMm,
          widthMm: 100, depthMm: 100, heightMm: 100,
        }), packs).some((f) => f.rule === RAIL_LINT.kinematicClearance);
      // Halfway from the 3900 mm shoulder to the 5000 mm roof, the half-width is (2000 + 1440) / 2.
      for (const side of [-1, 1]) {
        expect(clashes(40500, side * 1771, 4450)).toBe(false);
        expect(clashes(40500, side * 1769, 4450)).toBe(true);
      }
      // Both end caps are inside one nominal 5 m sampling interval. Probe 1 mm either side.
      expect(clashes(39949, 0, 1000)).toBe(false);
      expect(clashes(39951, 0, 1000)).toBe(true);
      expect(clashes(41051, 0, 1000)).toBe(false);
      expect(clashes(41049, 0, 1000)).toBe(true);
    });
  });

  it("flags a lineside cabinet inside the envelope and excludes track-mounted sensors", () => {
    withPackSet(packs, () => {
      const base = exec(line(), { ...span, type: RAIL_COMMAND.createClearanceEnvelope, id: "env", name: "Envelope" });
      const clashes = (category: string, offsetLateralMm: number) => runPackLint(exec(base, {
        type: RAIL_COMMAND.placeSignalingAsset, id: "s", levelId: "lv-rail", alignmentId: "align", mark: "S",
        category, distanceAlongMm: 50000, offsetLateralMm, offsetVerticalMm: 1000, widthMm: 1000, depthMm: 1000, heightMm: 1500,
      }), packs).some((f) => f.rule === RAIL_LINT.kinematicClearance);
      expect(clashes("lineside_cabinet", 0)).toBe(true);
      expect(clashes("lineside_cabinet", 4000)).toBe(false);
      expect(clashes("etcs_balise", 0)).toBe(false);
    });
  });
});
