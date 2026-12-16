import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const RAIL_PACK_ID = "rail" as const;

export const RAIL_MANIFEST: PackManifest = {
  id: RAIL_PACK_ID,
  name: "Railway & Electrification",
  version: "0.2.0",
  kernel: "^1.14.0",
  description:
    "IFC 4.3 railways: canted track corridors, sleepers, ballast, turnouts, OLE masts & staggered catenary wires, ETCS signaling/balises, and kinematic clearance checks (opt-in).",
};

export const RAIL_KIND = {
  trackCorridor: "rail.track_corridor",
  turnout: "rail.turnout",
  oleStructure: "rail.ole_structure",
  oleWire: "rail.ole_wire",
  signalingAsset: "rail.signaling_asset",
  clearanceEnvelope: "rail.clearance_envelope",
} as const;

export const RAIL_CLASS = {
  trackCorridor: "rail.track_corridor",
  trackElement: "rail.track_element",
  turnout: "rail.turnout",
  oleStructure: "rail.ole_structure",
  oleContactWire: "rail.ole_contact_wire",
  oleCatenaryWire: "rail.ole_catenary_wire",
  signal: "rail.signal",
  sensor: "rail.sensor",
  commsAppliance: "rail.comms_appliance",
  clearanceEnvelope: "rail.clearance_envelope",
} as const;

export const RAIL_COMMAND = {
  createTrackCorridor: "rail.create_track_corridor",
  placeTurnout: "rail.place_turnout",
  placeOleStructure: "rail.place_ole_structure",
  createOleWireSpan: "rail.create_ole_wire_span",
  placeSignalingAsset: "rail.place_signaling_asset",
  moveSignalingAsset: "rail.move_signaling_asset",
  createClearanceEnvelope: "rail.create_clearance_envelope",
} as const;

export const RAIL_LINT = {
  kinematicClearance: "rail.kinematic_clearance",
  cantDeficiency: "rail.cant_deficiency",
  oleStaggerHeight: "rail.ole_stagger_height",
  uniclassAssetData: "rail.uniclass_asset_data",
} as const;

export const RAIL_CALC = {
  cantEquilibrium: "rail.cant_equilibrium",
} as const;

export const RAIL_READ = {
  summary: "rail.summary",
  trackSchedule: "rail.track_schedule",
  oleSchedule: "rail.ole_schedule",
  showcaseCommands: "rail.showcase_commands",
} as const;

export const RAIL_PARAM = {
  gaugeMm: "rail.gauge_mm",
  trackForm: "rail.track_form",
  startDistanceMm: "rail.start_distance_mm",
  endDistanceMm: "rail.end_distance_mm",
  sleeperSpacingMm: "rail.sleeper_spacing_mm",
  designSpeedKmh: "rail.design_speed_kmh",
  railProfile: "rail.rail_profile",
  trackLengthM: "rail.track_length_m",
  railSteelKg: "rail.rail_steel_kg",
  sleeperCount: "rail.sleeper_count",
  ballastVolumeM3: "rail.ballast_volume_m3",
  wireLengthM: "rail.wire_length_m",
  signalingCategory: "rail.signaling_category",
  assetId: "rail.asset_id",
  uniclassCode: "rail.uniclass_code",
} as const;
