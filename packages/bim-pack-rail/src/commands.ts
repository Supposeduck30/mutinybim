import {
  asElementId,
  draftElements,
  evaluateAlignmentFrame,
  finish,
  guard,
  lengthText,
  refuse,
  TrackedReader,
  unitSystemOf,
  type BimElement,
  type ExecuteResult,
  type ModelState,
  type PackCommand,
  type Vec2,
  type Vec3Mm,
} from "@permitzip/bim-kernel";
import {
  alignment3dLengthMm,
  sweepSectionAlongAlignment,
  type PackCommandDef,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  buildKinematicGaugePolygon,
  decodeRailSignalingAsset,
  findAlignmentSpec,
  DROPPER_RADIUS_MM,
  oleWireLengthM,
  RAIL_MASS_KG_PER_M,
  type RailClearanceEnvelopeRecord,
  type RailOleStructureRecord,
  type RailOleWireRecord,
  type RailSignalingAssetRecord,
  type RailTrackCorridorRecord,
  type RailTurnoutRecord,
} from "./elements";
import { RAIL_CLASS, RAIL_COMMAND, RAIL_KIND, RAIL_PARAM } from "./ids";

const metaSchema = z
  .object({
    assetId: z.string().trim().min(1).max(120).optional(),
    uniclassCode: z.string().trim().min(1).max(60).optional(),
    elrCode: z.string().trim().min(1).max(32).optional(),
    trackId: z.string().trim().min(1).max(40).optional(),
    designLifeYears: z.number().finite().positive().optional(),
    requireAssetData: z.boolean().optional(),
  })
  .strict()
  .optional();

const createTrackCorridorSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createTrackCorridor),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    gaugeMm: z.number().finite().min(600).max(2000).default(1435),
    railProfile: z.enum(["UIC60", "54E1", "115RE", "136RE", "BS113A", "60E2"]).default("UIC60"),
    trackForm: z.enum(["ballasted", "slab", "embedded"]).default("ballasted"),
    designSpeedKmh: z.number().finite().min(10).max(500).default(250),
    maxCantDeficiencyMm: z.number().finite().min(20).max(250).default(110),
    sleeperSpacingMm: z.number().finite().min(400).max(1000).default(600),
    ballastDepthMm: z.number().finite().min(150).max(800).default(350),
    ballastTopWidthMm: z.number().finite().min(2500).max(6000).default(3600),
    ballastSlopeRatio: z.number().finite().min(1).max(3).default(1.5),
    stepMm: z.number().finite().min(1000).max(20_000).default(5000),
    meta: metaSchema,
  })
  .strict();

const placeTurnoutSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeTurnout),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    turnoutType: z.enum(["simple", "crossover", "diamond", "slip"]).default("simple"),
    hand: z.enum(["left", "right", "symmetrical"]).default("right"),
    frogRatio: z.string().trim().min(1).max(24).default("1:18.5"),
    divergingRadiusMm: z.number().finite().min(100_000).max(10_000_000),
    lengthMm: z.number().finite().min(5000).max(200_000).default(45_000),
    switchBladeLengthMm: z.number().finite().positive().optional(),
    maxDivergingSpeedKmh: z.number().finite().positive().optional(),
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    branchAlignmentId: z.string().trim().min(1).optional(),
    meta: metaSchema,
  })
  .strict();

const placeOleStructureSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeOleStructure),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    structureType: z.enum(["single_mast", "twin_cantilever", "portal", "headspan", "bridge_mount"]).default("single_mast"),
    voltageKv: z.number().finite().positive().default(25),
    mastHeightMm: z.number().finite().min(4000).max(15_000).default(7800),
    cantileverArmMm: z.number().finite().positive().optional(),
    foundationType: z.enum(["piled", "pad", "bridge_anchor"]).default("piled"),
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    offsetLateralMm: z.number().finite().default(3100),
    offsetVerticalMm: z.number().finite().default(-400),
    mastWidthMm: z.number().finite().min(150).max(800).default(320),
    meta: metaSchema,
  })
  .strict();

const createOleWireSpanSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createOleWireSpan),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    contactHeightMm: z.number().finite().min(3500).max(7000).default(5080),
    systemHeightMm: z.number().finite().min(600).max(2400).default(1400),
    staggerMm: z.number().finite().min(0).max(600).default(200),
    maxStaggerMm: z.number().finite().min(50).max(500).default(300),
    minContactHeightMm: z.number().finite().positive().default(4700),
    maxContactHeightMm: z.number().finite().positive().default(5800),
    mastSpacingMm: z.number().finite().min(15_000).max(80_000).default(50_000),
    dropperSpacingMm: z.number().finite().min(3000).max(15_000).default(9000),
    catenarySagMm: z.number().finite().min(0).max(800).default(250),
    contactWireDiameterMm: z.number().finite().min(8).max(25).default(14),
    catenaryWireDiameterMm: z.number().finite().min(8).max(25).default(12),
    meta: metaSchema,
  })
  .strict();

const placeSignalingAssetSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeSignalingAsset),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    category: z.enum(["signal", "etcs_balise", "axle_counter", "aws_tpws", "lineside_cabinet", "telecom_mast"]),
    aspectOrModel: z.string().trim().min(1).max(80).optional(),
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    offsetLateralMm: z.number().finite().default(0),
    offsetVerticalMm: z.number().finite().default(0),
    widthMm: z.number().finite().positive().default(450),
    depthMm: z.number().finite().positive().default(450),
    heightMm: z.number().finite().positive().default(600),
    meta: metaSchema,
  })
  .strict();

const moveSignalingAssetSchema = placeSignalingAssetSchema.pick({ id: true, distanceAlongMm: true })
  .extend({ type: z.literal(RAIL_COMMAND.moveSignalingAsset) });

const createClearanceEnvelopeSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createClearanceEnvelope),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    gaugeStandard: z.enum(["UIC_GC", "UK_W12", "UK_W10", "HS_GAUGE", "CUSTOM"]).default("UIC_GC"),
    halfWidthMm: z.number().finite().min(1000).max(2500).default(1645),
    heightMm: z.number().finite().min(3000).max(6000).default(4650),
    bogieCentersMm: z.number().finite().min(8000).max(26_000).default(17_500),
    lateralMarginMm: z.number().finite().min(0).max(500).default(150),
    verticalMarginMm: z.number().finite().min(0).max(500).default(150),
    stepMm: z.number().finite().min(1000).max(15_000).default(5000),
    meta: metaSchema,
  })
  .strict();

function requireLevel(working: Record<string, BimElement>, levelId: string): void {
  const lv = working[levelId];
  if (!lv || lv.kind !== "level") refuse("invalid_value", `Level "${levelId}" does not exist.`);
}

function requireAlignment(working: Record<string, BimElement>, alignmentId: string) {
  const spec = findAlignmentSpec(working, alignmentId);
  if (!spec) refuse("invalid_value", `Alignment "${alignmentId}" does not exist or has no horizontal alignmentSpec.`);
  return spec;
}

function appendMesh(
  accPos: number[],
  accIdx: number[],
  positionsMm: readonly number[],
  indices: readonly number[],
): void {
  const base = accPos.length / 3;
  for (let i = 0; i < positionsMm.length; i++) accPos.push(positionsMm[i]!);
  for (let i = 0; i < indices.length; i++) accIdx.push(indices[i]! + base);
}

function freshId(working: Readonly<Record<string, BimElement>>, raw: string) {
  const id = asElementId(raw);
  if (working[id]) refuse("invalid_value", "Element id " + raw + " is already in use.", [id]);
  return id;
}

function execCreateTrackCorridor(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createTrackCorridorSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createTrackCorridor}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);

  const spanMm = d.endDistanceMm - d.startDistanceMm;
  const trackLengthM = Math.round((spanMm / 1000) * 100) / 100;
  const railMassPerM = RAIL_MASS_KG_PER_M[d.railProfile];
  const railSteelKg = Math.round(trackLengthM * 2 * railMassPerM * 10) / 10;
  const sleeperCount = d.trackForm === "ballasted" ? Math.ceil(spanMm / d.sleeperSpacingMm) : 0;

  // Trapezoidal ballast/slab bed cross-section below rail base (-172mm rail height - 210mm sleeper = -382mm to -382 - ballastDepth).
  const halfTop = d.ballastTopWidthMm / 2;
  const bedDepth = d.trackForm === "slab" ? 300 : d.ballastDepthMm;
  const halfBot = d.trackForm === "slab" ? halfTop : halfTop + bedDepth * d.ballastSlopeRatio;
  const bedTopY = d.trackForm === "slab" ? -180 : -220;
  const bedBotY = bedTopY - bedDepth;
  const bedOutline: Vec2[] = [
    { x: -halfBot, y: bedBotY },
    { x: halfBot, y: bedBotY },
    { x: halfTop, y: bedTopY },
    { x: -halfTop, y: bedTopY },
  ];
  const bedAreaM2 = ((halfTop + halfBot) * bedDepth) / 1e6;
  const ballastVolumeM3 = d.trackForm === "ballasted" ? Math.round(bedAreaM2 * trackLengthM * 100) / 100 : 0;

  const profileStations = [
    { distanceAlongMm: d.startDistanceMm, outer: bedOutline },
    { distanceAlongMm: d.endDistanceMm, outer: bedOutline },
  ];

  // Sweep ballast/slab prism + left & right canted rail bars in one unified corridor mesh.
  const accPos: number[] = [];
  const accIdx: number[] = [];
  const bedMesh = sweepSectionAlongAlignment(alignment, profileStations, { stepMm: d.stepMm, cantMode: "follow" });
  if (bedMesh) appendMesh(accPos, accIdx, bedMesh.positionsMm, bedMesh.indices);

  const halfGauge = d.gaugeMm / 2 + 35; // rail centerline offset from track CL
  const railW = 72;
  const railH = 172;
  for (const side of [-1, 1]) {
    const cx = side * halfGauge;
    const railProfile: Vec2[] = [
      { x: cx - railW / 2, y: -railH },
      { x: cx + railW / 2, y: -railH },
      { x: cx + railW / 2, y: 0 },
      { x: cx - railW / 2, y: 0 },
    ];
    const railMesh = sweepSectionAlongAlignment(
      alignment,
      [
        { distanceAlongMm: d.startDistanceMm, outer: railProfile },
        { distanceAlongMm: d.endDistanceMm, outer: railProfile },
      ],
      { stepMm: d.stepMm, cantMode: "follow" },
    );
    if (railMesh) appendMesh(accPos, accIdx, railMesh.positionsMm, railMesh.indices);
  }

  const rec: RailTrackCorridorRecord = {
    id,
    kind: RAIL_KIND.trackCorridor,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.trackCorridor,
    values: {
      [RAIL_PARAM.gaugeMm]: d.gaugeMm,
      [RAIL_PARAM.trackForm]: d.trackForm,
      [RAIL_PARAM.startDistanceMm]: d.startDistanceMm,
      [RAIL_PARAM.endDistanceMm]: d.endDistanceMm,
      [RAIL_PARAM.sleeperSpacingMm]: d.sleeperSpacingMm,
      [RAIL_PARAM.designSpeedKmh]: d.designSpeedKmh,
      [RAIL_PARAM.railProfile]: d.railProfile,
      [RAIL_PARAM.trackLengthM]: trackLengthM,
      [RAIL_PARAM.railSteelKg]: railSteelKg,
      [RAIL_PARAM.sleeperCount]: sleeperCount,
      [RAIL_PARAM.ballastVolumeM3]: ballastVolumeM3,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railTrack: {
      name: d.name,
      alignmentId: d.alignmentId,
      startDistanceMm: d.startDistanceMm,
      endDistanceMm: d.endDistanceMm,
      gaugeMm: d.gaugeMm,
      railProfile: d.railProfile,
      trackForm: d.trackForm,
      designSpeedKmh: d.designSpeedKmh,
      maxCantDeficiencyMm: d.maxCantDeficiencyMm,
      sleeperSpacingMm: d.sleeperSpacingMm,
      ballastDepthMm: d.ballastDepthMm,
      ballastTopWidthMm: d.ballastTopWidthMm,
      ballastSlopeRatio: d.ballastSlopeRatio,
      trackLengthM,
      railSteelKg,
      sleeperCount,
      ballastVolumeM3,
      profileStations,
      ...(accIdx.length >= 3 ? { mesh: { positionsMm: accPos, indices: accIdx } } : {}),
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created ${d.trackForm} track corridor "${d.name}" (${trackLengthM} m, ${d.railProfile}, ${railSteelKg} kg rail steel).`],
  });
}

function execPlaceTurnout(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeTurnoutSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeTurnout}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm);

  const rec: RailTurnoutRecord = {
    id,
    kind: RAIL_KIND.turnout,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.turnout,
    values: {
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railTurnout: {
      mark: d.mark,
      turnoutType: d.turnoutType,
      hand: d.hand,
      frogRatio: d.frogRatio,
      divergingRadiusMm: d.divergingRadiusMm,
      lengthMm: d.lengthMm,
      ...(d.switchBladeLengthMm !== undefined ? { switchBladeLengthMm: d.switchBladeLengthMm } : {}),
      ...(d.maxDivergingSpeedKmh !== undefined ? { maxDivergingSpeedKmh: d.maxDivergingSpeedKmh } : {}),
      ...(d.branchAlignmentId ? { branchAlignmentId: d.branchAlignmentId } : {}),
      linearPlacement: { alignmentId: d.alignmentId, distanceAlongMm: d.distanceAlongMm },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      zMm: frame.origin.z,
      headingRad: frame.directionRad,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.hand}-hand ${d.frogRatio} turnout "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m.`],
  });
}

function execPlaceOleStructure(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeOleStructureSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeOleStructure}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm, {
    lateralOffsetMm: d.offsetLateralMm,
    verticalOffsetMm: d.offsetVerticalMm,
  });

  const rec: RailOleStructureRecord = {
    id,
    kind: RAIL_KIND.oleStructure,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.oleStructure,
    values: {
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railOle: {
      mark: d.mark,
      structureType: d.structureType,
      voltageKv: d.voltageKv,
      mastHeightMm: d.mastHeightMm,
      ...(d.cantileverArmMm !== undefined ? { cantileverArmMm: d.cantileverArmMm } : {}),
      foundationType: d.foundationType,
      linearPlacement: {
        alignmentId: d.alignmentId,
        distanceAlongMm: d.distanceAlongMm,
        offsetLateralMm: d.offsetLateralMm,
        offsetVerticalMm: d.offsetVerticalMm,
      },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      baseZMm: frame.origin.z,
      mastWidthMm: d.mastWidthMm,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.voltageKv} kV OLE ${d.structureType} "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m (offset ${lengthText(d.offsetLateralMm, unitSystemOf(model))}).`],
  });
}

function execCreateOleWireSpan(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createOleWireSpanSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createOleWireSpan}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);

  const spanMm = d.endDistanceMm - d.startDistanceMm;
  const mastCount = Math.max(1, Math.ceil(spanMm / d.mastSpacingMm));
  const actualSpanMm = spanMm / mastCount;

  const contactPts: Vec3Mm[] = [];
  const catenaryPts: Vec3Mm[] = [];
  const dropperPaths: SweptDiskPath[] = [];

  for (let m = 0; m < mastCount; m++) {
    const s0 = d.startDistanceMm + m * actualSpanMm;
    const stag0 = (m % 2 === 0 ? 1 : -1) * d.staggerMm;
    const stag1 = -stag0;
    const subSteps = Math.max(2, Math.round(actualSpanMm / d.dropperSpacingMm));

    for (let k = 0; k <= subSteps; k++) {
      if (m > 0 && k === 0) continue;
      const u = k / subSteps;
      const s = s0 + u * actualSpanMm;
      const lat = stag0 + (stag1 - stag0) * u;
      // Parabolic catenary sag: 4 * sag * u * (1 - u)
      const sag = 4 * d.catenarySagMm * u * (1 - u);
      const cwFrame = evaluateAlignmentFrame(alignment, s, {
        lateralOffsetMm: lat,
        verticalOffsetMm: d.contactHeightMm,
        cantMode: "follow",
      });
      const catFrame = evaluateAlignmentFrame(alignment, s, {
        lateralOffsetMm: lat,
        verticalOffsetMm: d.contactHeightMm + d.systemHeightMm - sag,
        cantMode: "follow",
      });
      contactPts.push(cwFrame.origin);
      catenaryPts.push(catFrame.origin);
      if (k > 0 && k < subSteps) {
        dropperPaths.push({
          radiusMm: DROPPER_RADIUS_MM,
          pointsMm: [cwFrame.origin, catFrame.origin],
        });
      }
    }
  }

  const paths: SweptDiskPath[] = [
    { radiusMm: d.contactWireDiameterMm / 2, pointsMm: contactPts },
    { radiusMm: d.catenaryWireDiameterMm / 2, pointsMm: catenaryPts },
    ...dropperPaths,
  ];
  const wireLengthM = oleWireLengthM(paths.slice(0, 2));

  const rec: RailOleWireRecord = {
    id,
    kind: RAIL_KIND.oleWire,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.oleContactWire,
    values: {
      [RAIL_PARAM.wireLengthM]: wireLengthM,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railWire: {
      name: d.name,
      alignmentId: d.alignmentId,
      startDistanceMm: d.startDistanceMm,
      endDistanceMm: d.endDistanceMm,
      contactHeightMm: d.contactHeightMm,
      systemHeightMm: d.systemHeightMm,
      staggerMm: d.staggerMm,
      maxStaggerMm: d.maxStaggerMm,
      minContactHeightMm: d.minContactHeightMm,
      maxContactHeightMm: d.maxContactHeightMm,
      mastSpacingMm: d.mastSpacingMm,
      dropperSpacingMm: d.dropperSpacingMm,
      catenarySagMm: d.catenarySagMm,
      contactWireDiameterMm: d.contactWireDiameterMm,
      catenaryWireDiameterMm: d.catenaryWireDiameterMm,
      wireLengthM,
      paths,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created OLE contact + catenary wire span "${d.name}" (${wireLengthM} m total wire, stagger ±${lengthText(d.staggerMm, unitSystemOf(model))}, ${dropperPaths.length} droppers).`],
  });
}

function execPlaceSignalingAsset(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeSignalingAssetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeSignalingAsset}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm, {
    lateralOffsetMm: d.offsetLateralMm,
    verticalOffsetMm: d.offsetVerticalMm,
  });

  const classId =
    d.category === "signal"
      ? RAIL_CLASS.signal
      : d.category === "lineside_cabinet" || d.category === "telecom_mast"
        ? RAIL_CLASS.commsAppliance
        : RAIL_CLASS.sensor;

  const rec: RailSignalingAssetRecord = {
    id,
    kind: RAIL_KIND.signalingAsset,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId,
    values: {
      [RAIL_PARAM.signalingCategory]: d.category,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railSignal: {
      mark: d.mark,
      category: d.category,
      ...(d.aspectOrModel ? { aspectOrModel: d.aspectOrModel } : {}),
      linearPlacement: {
        alignmentId: d.alignmentId,
        distanceAlongMm: d.distanceAlongMm,
        offsetLateralMm: d.offsetLateralMm,
        offsetVerticalMm: d.offsetVerticalMm,
      },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      zMm: frame.origin.z,
      widthMm: d.widthMm,
      depthMm: d.depthMm,
      heightMm: d.heightMm,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.category} "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m.`],
  });
}

function execMoveSignalingAsset(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = moveSignalingAssetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", "Supply the asset id and a nonnegative distance along the alignment.");
  const { id: raw, distanceAlongMm } = parsed.data;
  const id = asElementId(raw);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const existing = decodeRailSignalingAsset(working[id]);
  const placement = existing?.railSignal.linearPlacement;
  if (!existing || !placement || existing.railSignal.mesh) {
    refuse("invalid_value", "Only an alignment-based signaling asset can move along the track.", [id]);
  }
  const alignment = requireAlignment(working, placement.alignmentId);
  if (distanceAlongMm > alignment3dLengthMm(alignment)) refuse("invalid_value", "The distance exceeds the alignment length.", [id]);
  const { origin } = evaluateAlignmentFrame(alignment, distanceAlongMm, {
    lateralOffsetMm: placement.offsetLateralMm, verticalOffsetMm: placement.offsetVerticalMm,
  });
  const next: RailSignalingAssetRecord = {
    ...existing, version: existing.version + 1,
    railSignal: {
      ...existing.railSignal, linearPlacement: { ...placement, distanceAlongMm },
      xMm: origin.x, yMm: origin.y, zMm: origin.z,
    },
  };
  working[id] = next as unknown as BimElement;
  return finish(reader, working, [id], [{ elementId: id, field: "railSignal.distanceAlongMm", value: distanceAlongMm }], () => [], {
    summary: [`Moved ${existing.railSignal.mark} to ${lengthText(distanceAlongMm, unitSystemOf(model))} along its alignment.`],
  });
}

function execCreateClearanceEnvelope(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createClearanceEnvelopeSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createClearanceEnvelope}: ${parsed.error.issues[0]?.message ?? "invalid fields"}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId);

  const specBase = {
    name: d.name,
    alignmentId: d.alignmentId,
    startDistanceMm: d.startDistanceMm,
    endDistanceMm: d.endDistanceMm,
    gaugeStandard: d.gaugeStandard,
    halfWidthMm: d.halfWidthMm,
    heightMm: d.heightMm,
    bogieCentersMm: d.bogieCentersMm,
    lateralMarginMm: d.lateralMarginMm,
    verticalMarginMm: d.verticalMarginMm,
    stepMm: d.stepMm,
  };

  const count = Math.max(2, Math.ceil((d.endDistanceMm - d.startDistanceMm) / d.stepMm) + 1);
  const stations: Array<{ readonly distanceAlongMm: number; readonly outer: readonly Vec2[] }> = [];
  for (let i = 0; i < count; i++) {
    const s = d.startDistanceMm + ((d.endDistanceMm - d.startDistanceMm) * i) / (count - 1);
    stations.push({ distanceAlongMm: s, outer: buildKinematicGaugePolygon(specBase, alignment, s) });
  }
  const swept = sweepSectionAlongAlignment(alignment, stations, { stepMm: d.stepMm, cantMode: "follow" });

  const rec: RailClearanceEnvelopeRecord = {
    id,
    kind: RAIL_KIND.clearanceEnvelope,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.clearanceEnvelope,
    values: {
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railEnvelope: {
      ...specBase,
      ...(swept && swept.indices.length >= 3 ? { mesh: { positionsMm: swept.positionsMm, indices: swept.indices } } : {}),
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = rec as unknown as BimElement;
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created ${d.gaugeStandard} kinematic clearance envelope "${d.name}" from s=${(d.startDistanceMm / 1000).toFixed(1)} m to ${(d.endDistanceMm / 1000).toFixed(1)} m.`],
  });
}

export const RAIL_COMMANDS: readonly PackCommandDef[] = [
  { type: RAIL_COMMAND.createTrackCorridor, schema: createTrackCorridorSchema, execute: (m, c) => guard(() => execCreateTrackCorridor(m, c)) },
  { type: RAIL_COMMAND.placeTurnout, schema: placeTurnoutSchema, execute: (m, c) => guard(() => execPlaceTurnout(m, c)) },
  { type: RAIL_COMMAND.placeOleStructure, schema: placeOleStructureSchema, execute: (m, c) => guard(() => execPlaceOleStructure(m, c)) },
  { type: RAIL_COMMAND.createOleWireSpan, schema: createOleWireSpanSchema, execute: (m, c) => guard(() => execCreateOleWireSpan(m, c)) },
  { type: RAIL_COMMAND.placeSignalingAsset, schema: placeSignalingAssetSchema, execute: (m, c) => guard(() => execPlaceSignalingAsset(m, c)) },
  { type: RAIL_COMMAND.moveSignalingAsset, schema: moveSignalingAssetSchema, execute: (m, c) => guard(() => execMoveSignalingAsset(m, c)) },
  { type: RAIL_COMMAND.createClearanceEnvelope, schema: createClearanceEnvelopeSchema, execute: (m, c) => guard(() => execCreateClearanceEnvelope(m, c)) },
];
