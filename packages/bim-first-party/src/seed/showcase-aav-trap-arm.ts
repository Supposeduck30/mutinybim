// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const IN = 25.4;
const FT = 304.8;
// Far outside the campus, beside the P-001 short takeoff and clear of the G-439 proof crop.
const X0 = 270_000;
const Y = 256_000;

export const AAV_SANITARY_SYSTEM = "sys-p001-aav-sanitary";
export const AAV_VENT_SYSTEM = "sys-p001-aav-vent";
export const AAV_SINK = "p001-aav-sink";
export const AAV_VALVE = "p001-aav-valve";
export const AAV_TRAP_ARM = "p001-aav-arm";
export const AAV_RISER = "p001-aav-vent";
/** A lavatory's 2" drain riser, open at its top, and the 1½" valve straight above it. */
export const AAV_LAV_RISER = "p001-aav-lav";
export const AAV_TOP_VALVE = "p001-aav-valve-top";
export const AAV_TOP_VENT = "p001-aav-top-vent";
/** The lavatory riser's open top above the floor: 2'-4 9/16". */
const LAV_TOP = 725.424;
export const AAV_VIEW = "view-p001-aav";
export const AAV_VIEWPORT = "vp-p001-aav";
export const AAV_RISER_VIEW = "view-p001-aav-riser";
export const AAV_RISER_VIEWPORT = "vp-p001-aav-riser";
/** The lavatory riser and the valve on its top: their own pair, so the trap arm's vent riser diagram shows AAV-1 alone. */
export const AAV_TOP_SANITARY_SYSTEM = "sys-p001-aav-top-sanitary";
export const AAV_TOP_VENT_SYSTEM = "sys-p001-aav-top-vent";
/** The demo systems: hide them on the building's own risers. */
export const AAV_SYSTEMS: readonly string[] = [AAV_SANITARY_SYSTEM, AAV_VENT_SYSTEM, AAV_TOP_SANITARY_SYSTEM, AAV_TOP_VENT_SYSTEM];

const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

/** An island sink: a 2 in. waste outlet and no vent port of its own. */
const ISLAND_SINK: PartTypeDefinition = {
  familyName: "Kitchen sink",
  typeName: "Island, drain rough-in",
  category: "plumbing_fixture",
  description: "Showcase island sink for the air admittance valve detail: waste outlet only, 2 DFU.",
  typeParams: [{ name: "dfu", label: "DFU", kind: "number", unit: "none" }],
  typeValues: { dfu: 2 },
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 2 * IN, flow: 2, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 100], size: [760, 460, 200] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [760, 460] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/** An air admittance valve: one vent inlet, facing down. */
const AIR_ADMITTANCE_VALVE: PartTypeDefinition = {
  familyName: "Air admittance valve",
  typeName: '2"',
  category: "pipe_accessory",
  description: "Showcase air admittance valve: opens to admit air to the drain it vents, closed otherwise.",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 2 * IN, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, 45], size: [80, 80, 90] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 60 }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/** The same valve in 1½": its inlet is smaller than the 2" riser it sits on. */
const AIR_ADMITTANCE_VALVE_15: PartTypeDefinition = {
  ...AIR_ADMITTANCE_VALVE,
  typeName: '1-1/2"',
  connectors: AIR_ADMITTANCE_VALVE.connectors.map((c) => ({ ...c, diameter: 1.5 * IN })),
};

export const SHOWCASE_AAV_PART_TYPES = [
  { id: "showcase:aav-island-sink@1", definition: ISLAND_SINK },
  { id: "showcase:air-admittance-valve@1", definition: AIR_ADMITTANCE_VALVE },
  { id: "showcase:air-admittance-valve-15@1", definition: AIR_ADMITTANCE_VALVE_15 },
] as const;

/**
 * P-001: an island sink vented by an air admittance valve (#1112). The 2" vent riser is a
 * `route_run` on the vent system that branches off the top of the sanitary trap arm and ends on
 * the valve's vent inlet (what `routes.branch` sends). Synthetic, on its own two systems, far
 * outside the campus and hidden in every other view.
 */
export function showcaseAavTrapArmRuns(): readonly Command[] {
  const sanitary = { id: AAV_SANITARY_SYSTEM, kind: "sanitary" as const, name: "Sanitary (AAV)" };
  const vent = { id: AAV_VENT_SYSTEM, kind: "vent" as const, name: "Vent (AAV)" };
  const [sink, valve, valve15] = SHOWCASE_AAV_PART_TYPES;
  const lavSanitary = { id: AAV_TOP_SANITARY_SYSTEM, kind: "sanitary" as const, name: "Sanitary (AAV on riser top)" };
  const topVent = { id: AAV_TOP_VENT_SYSTEM, kind: "vent" as const, name: "Vent (AAV on riser top)" };
  const lav = pt(X0 + Math.round(4.5 * FT), Y + 450);
  return [
    { type: "place_part", partId: AAV_SINK, typeId: sink.id, partType: sink.definition, levelId: "L1", position: pt(X0, Y), offsetMm: Math.round(3 * FT), rotationDeg: 0, mark: "KS-AAV" },
    // The tailpiece drops to the trap arm 18 in. above the floor; the arm runs 6 ft at 1/4 in per ft.
    { type: "route_run", idPrefix: AAV_TRAP_ARM, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: Math.round(1.5 * FT), slopeInPerFt: 0.25, system: sanitary, from: { kind: "part", partId: AAV_SINK, connectorId: "w" }, points: [pt(X0, Y), pt(X0 + Math.round(6 * FT), Y)] },
    // The valve over the arm, 2 ft along it and about 1 ft above it.
    { type: "place_part", partId: AAV_VALVE, typeId: valve.id, partType: valve.definition, levelId: "L1", position: pt(X0 + Math.round(2 * FT), Y), offsetMm: Math.round(2.5 * FT), rotationDeg: 0, mark: "AAV-1" },
    // The vent riser: off the top of the sanitary trap arm, on the vent system, straight up into the valve.
    { type: "route_run", idPrefix: AAV_RISER, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: Math.round(2 * FT), system: vent, points: [], from: { kind: "run_branch", segmentId: `${AAV_TRAP_ARM}-s2`, face: "top" }, to: { kind: "part", partId: AAV_VALVE, connectorId: "vent_in" } },
    // A lavatory's 2" drain riser, from 1 ft up to its open top, and a 1½" valve 4" straight above that top.
    { type: "route_run", idPrefix: AAV_LAV_RISER, levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: Math.round(FT), system: lavSanitary, points: [lav, { ...lav, elevationMm: LAV_TOP }] },
    { type: "place_part", partId: AAV_TOP_VALVE, typeId: valve15.id, partType: valve15.definition, levelId: "L1", position: lav, offsetMm: LAV_TOP + 4 * IN, rotationDeg: 0, mark: "AAV-2" },
    // Straight up from the riser's open top into the valve: no height, no points; a 2" x 1½" reducer at the top (what `routes.along` sends).
    { type: "route_run", idPrefix: AAV_TOP_VENT, levelId: "L1", domain: "pipe", size: pvc(1.5), system: topVent, points: [], from: { kind: "run_end", elementId: `${AAV_LAV_RISER}-s1`, port: "end" }, to: { kind: "part", partId: AAV_TOP_VALVE, connectorId: "vent_in" } },
  ];
}

/** The plan, the vent riser diagram and their viewports, with every element of the detail kept to those views. Run after `showcaseAavTrapArmRuns`. */
export function showcaseAavTrapArmSheet(model: ModelState, otherVentSystems: readonly string[]): readonly Command[] {
  const groupId = "group-p001-aav";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "part") && /^p001-aav-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-001 Air Admittance Valve", description: "The island sink, its trap arm and the air admittance valve joined to it, shown only on P-001.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: AAV_VIEW,
      name: "Air admittance valve on a trap arm",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 700, Y - 700), max: pt(X0 + Math.round(6 * FT) + 400, Y + 700) },
      props: { level: "Level 1", discipline: "plumbing", scale: 25, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view",
      viewId: AAV_RISER_VIEW,
      name: "Air admittance valve vent riser",
      viewType: "detail",
      props: { discipline: "plumbing", diagram: { kind: "plumbing_riser", hints: { systemKinds: ["vent"], hidden: [...otherVentSystems, AAV_TOP_VENT_SYSTEM], pipeLabels: [], maxWidthMm: 120 } } },
    },
    {
      type: "create_text_note",
      itemId: "note-p001-aav",
      ownerId: "sheet-p001",
      at: { x: 45, y: 165 },
      width: 340,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: AIR ADMITTANCE VALVE ON A TRAP ARM (VIEWS AT RIGHT)", bold: true }] },
        { runs: [{ text: "Island sink KS-AAV has no vent port. Valve AAV-1 is joined to its 2\" sanitary trap arm: a 2\" vent riser branches off the top of the arm (routes.branch on the vent system) and ends on the valve's vent inlet. The takeoff is a vent fitting hosted on the sanitary pipe." }] },
        { runs: [{ text: "The valve inlet is connected. Vent sizing reads 2 DFU. The aav-trap-arm script reproduces this detail." }] },
        { runs: [{ text: "Valve AAV-2 sits 4\" straight above the open top of a 2\" lavatory drain riser: one routes.along on the vent system from the riser's open end to the valve's inlet, with no height or points, rises straight up through a 2\" x 1-1/2\" reducer. The aav-trap-arm script reproduces both valves." }] },
        { runs: [{ text: "Connection detail only. The sanitary outlet is open and no outdoor vent is shown. Verify the required vent to open air (IPC 918.7) before issue." }] },
      ],
    },
    { type: "place_viewport", viewportId: AAV_VIEWPORT, sheetId: "sheet-p001", viewId: AAV_VIEW, center: { x: 445, y: 525 }, scale: 25 },
    { type: "place_viewport", viewportId: AAV_RISER_VIEWPORT, sheetId: "sheet-p001", viewId: AAV_RISER_VIEW, center: { x: 451, y: 265 } },
  ];
}
