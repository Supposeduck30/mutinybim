// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const GROUP = "group-a1111-storefront";

/** A study beside the campus: its wall, door and window stay out of the building's schedules and takeoffs. */
export const EXCLUDE_STOREFRONT = { path: "group_id", op: "not_equals", value: GROUP } as const;

/**
 * A-1111: a storefront with a double door and a window in it. Its frame has an upright at each jamb and a bar at each
 * head and raised sill, the bays between are even, and no mullion, track or glass crosses an opening. The plan on the
 * sheet and the 3D view draw one layout.
 */
export function showcaseStorefront(): readonly Command[] {
  const wallId = "showcase-storefront-wall";
  const viewId = "view-a1111-storefront";
  const planId = "view-a1111-storefront-plan";
  const sheetId = "sheet-a1111-storefront";
  const groupId = GROUP;
  const doorId = "showcase-storefront-door";
  const windowId = "showcase-storefront-window";
  // Away from the campus plans and schedules, beside the door holes (A-1098).
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 290_000 + y });
  return [
    { type: "create_group", groupId, name: "A-1111 Storefront", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1", typeId: "type-wall-curtain",
      placement: { kind: "line", start: placed(0, 0), end: placed(9000, 0) },
      size: { heightMm: 3300, thicknessMm: 127 },
    },
    {
      type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: wallId,
      s: 3300, side: 1, mark: "SF-1", size: { widthMm: 1830, heightMm: 2134 },
      values: { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" },
    },
    {
      type: "create_hosted", elementId: windowId, kind: "opening", openingType: "window", hostId: wallId,
      s: 6900, side: 1, mark: "SF-W1", size: { widthMm: 1500, heightMm: 1200 }, values: { "opening.sill_mm": 900 },
    },
    { type: "assign_elements_to_group", groupId, ids: [wallId, doorId, windowId] },
    {
      type: "create_view", viewId, name: "Storefront with a door and a window", viewType: "three_d",
      props: { discipline: "architecture", visualStyle: "realistic", projection: "perspective", detailLevel: "fine", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "set_3d_view_camera", viewId,
      camera: {
        eye: { ...placed(2600, -8500), z: 1700 }, target: { ...placed(4500, 0), z: 1600 },
        up: { x: 0, y: 0, z: 1 }, fovDeg: 55, orthoHeightMm: 5000,
      },
    },
    {
      type: "create_view", viewId: planId, name: "Storefront with a door and a window: plan", viewType: "floor_plan",
      crop: { min: placed(-300, -1500), max: placed(9300, 1500) },
      props: { level: "Level 1", scale: 32, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_sheet", sheetId, number: "A-1111", name: "STOREFRONT OPENINGS", discipline: "architecture",
      group: "Architectural", sortOrder: 1111, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1111-storefront", ownerId: sheetId, at: { x: 22, y: 20 },
      width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "A STOREFRONT FRAMES ITS OWN OPENINGS", bold: true }] },
        { runs: [{ text: "A mullion stands at each jamb of door SF-1 and window SF-W1. No mullion, track or glass crosses either one." }] },
        { runs: [{ text: "The rest of the wall is split into even bays of 1200 mm or less." }] },
        { runs: [{ text: "Open the 3D view Storefront with a door and a window to see the bars at each head and sill." }] },
        { runs: [{ text: "Run the example storefront-door to build one with building.curtainWall(ctx, spec)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1111-storefront-plan", sheetId, viewId: planId, center: { x: 180, y: 150 }, scale: 32, title: "none" },
  ];
}
