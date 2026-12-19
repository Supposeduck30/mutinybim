// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { CONNECTION_SCHEDULE, CREATE_CONNECTION, CREATE_CONNECTION_TYPE, detailReference } from "@permitzip/bim-pack-structural";
import { to, qty } from "@permitzip/bim-units";
import { PRECAST_GROUP } from "./showcase-precast";
import { PRECAST_LEDGE_VIEW } from "./showcase-precast-details";

/**
 * S-506: S-501's double tees tied to the ledges that carry them, recorded as
 * structural connections (`building.connectionType` / `building.connection`)
 * rather than loose values on each tee. Connection type UT-1 (embeds with
 * headed studs, a field-welded slug plate and a bearing pad) is linked to the
 * stem-to-ledge detail on S-504, so the schedule's DETAIL column and the plan's
 * callout read its number and sheet. Two pieces (one per stem) at each of the
 * six tee ends, with an illustrative uplift and shear per joint.
 *
 * The capacities and forces are made up for the Showcase, not rated values.
 */

const FT = 304.8;
const X0 = 330_000;
const Y0 = 330_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const kip = (v: number) => Math.round(to(qty("force", v, "kip"), "N") * 1000) / 1000;

export const CONNECTION_SHEET = "sheet-s506";
export const CONNECTION_PLAN_VIEW = "view-s506-plan";
export const CONNECTION_SCHEDULE_VIEW = "view-s506-schedule";
export const CONNECTION_TYPE_ID = "s506-ut1";
const TEES = ["s501-dt1", "s501-dt2", "s501-dt3"] as const;
/** Each joint's id: one per tee end, `start` on LB-1, `end` on IT-1. */
export const CONNECTION_IDS: readonly string[] = TEES.flatMap((dt) => [`${dt}-ut-s`, `${dt}-ut-e`]);

/** UT-1 and the six joints. Run after S-501's bay and S-504's details. */
export function showcasePrecastConnections(): readonly Command[] {
  const out: Command[] = [{
    type: CREATE_CONNECTION_TYPE,
    id: CONNECTION_TYPE_ID,
    mark: "UT-1",
    name: "Uplift tie, double tee stem to ledge",
    components: [
      { role: "embed", description: "PL 3/8 with (2) 1/2 in. dia. headed studs, stem and ledge", count: 2 },
      { role: "plate", description: "1/2 in. slug plate, field placed" },
      { role: "weld", description: "1/4 in. fillet x 3 in., slug plate to each embed, field weld", sizeMm: 6.35, lengthMm: 76.2 },
      { role: "bearing_pad", description: "3-1/2 x 1/2 in. random-oriented fiber pad" },
    ],
    capacity: { tensionN: kip(6), shearN: kip(9) },
    basis: "Illustrative capacity for the Showcase, not a rated value. The precast producer's connection calculations govern.",
    detailViewId: PRECAST_LEDGE_VIEW,
  } as unknown as Command];
  for (const dt of TEES) {
    for (const [end, support] of [["start", "s501-lb1"], ["end", "s501-it1"]] as const) {
      out.push({
        type: CREATE_CONNECTION, id: `${dt}-ut-${end === "start" ? "s" : "e"}`, memberId: dt, end, supportId: support, typeId: CONNECTION_TYPE_ID, count: 2,
        demand: { tensionN: kip(7.2), shearN: kip(4.8) },
      } as unknown as Command);
    }
  }
  return out;
}

/** The connection plan with its callout to the detail, the live schedule and sheet S-506. */
export function showcasePrecastConnectionSheet(model: ModelState): readonly Command[] {
  const ref = detailReference(model, PRECAST_LEDGE_VIEW) ?? "S-504";
  return [
    {
      type: "create_view",
      viewId: CONNECTION_PLAN_VIEW,
      name: "Precast bay connection plan",
      viewType: "floor_plan",
      crop: { min: at(-6, -8), max: at(42, 70) },
      props: { level: "Level 2", scale: 64, discipline: "structure", detailLevel: "fine", groupDisplay: { [PRECAST_GROUP]: "show" } },
    },
    // A detail callout at DT-2's north end, where its stems bear on IT-1's ledge: its head reads the detail's number and sheet.
    { type: "add_drawing_item", itemId: "co-s506-ut1", ownerId: CONNECTION_PLAN_VIEW, shape: "callout", points: [at(14, 57), at(22, 65.5), at(28, 68)], callout: { viewId: PRECAST_LEDGE_VIEW } },
    { type: "create_view", viewId: CONNECTION_SCHEDULE_VIEW, name: "Structural Connection Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: CONNECTION_SCHEDULE } },
    { type: "create_sheet", sheetId: CONNECTION_SHEET, number: "S-506", name: "PRECAST CONNECTIONS", discipline: "structure", group: "Structural", sortOrder: 361.5 },
    { type: "place_viewport", viewportId: "vp-s506-plan", sheetId: CONNECTION_SHEET, viewId: CONNECTION_PLAN_VIEW, center: { x: 210, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s506-schedule", sheetId: CONNECTION_SHEET, viewId: CONNECTION_SCHEDULE_VIEW, center: { x: 590, y: 200 } },
    {
      type: "create_text_note",
      itemId: "note-s506-basis",
      ownerId: CONNECTION_SHEET,
      at: { x: 450, y: 330 },
      width: 280,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "PRECAST CONNECTIONS", bold: true }] },
        { runs: [{ text: `1. UT-1 UPLIFT TIE AT EACH DOUBLE TEE STEM: 2 PER TEE END, ON THE LEDGES OF LB-1 AND IT-1. SEE ${ref}.` }] },
        { runs: [{ text: "2. EACH JOINT IS A STRUCTURAL CONNECTION IN THE MODEL: THE SCHEDULE, PIECE COUNTS AND THE CONNECTION CHECK READ THEM. DELETING A TEE KEEPS IT WHILE IT HAS CONNECTIONS, OR TAKES THEM WITH IT." }] },
        { runs: [{ text: "3. CAPACITIES AND FORCES ARE ILLUSTRATIVE, NOT RATED VALUES. THE PRECAST PRODUCER'S CONNECTION CALCULATIONS GOVERN." }] },
      ],
    },
  ] as Command[];
}
