// SPDX-License-Identifier: Apache-2.0
/**
 * The coil load of a rooftop unit placed from the library, with its return
 * open to the ceiling plenum.
 *
 * The library's rooftop units know their own air path: outdoor air and return
 * meet at the filters, then pass the cooling coil to the supply. The return
 * carries the supply less the outdoor air. What the library cannot know is
 * where the return air comes from on your project, so the unit gives no coil
 * load until you say it. Either duct the return to grilles, or mark the port
 * as open to the ceiling plenum, as here.
 *
 * On Showcase the room is drawn clear of the campus. Run it:
 * `npm run example -- rooftop-unit-coil-load --showcase`.
 */
import { building, defineScript, equipment, mechanical, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true, calc: ["mech.thermal_design_day_loads"] },
  notes: { publicNote: "Drew an open office on one library rooftop unit, marked its return as open to the ceiling plenum and read the unit's coil load. Check the coil's capacity at design conditions against the product data." },
  parameters: {
    supply_cfm: { type: "number", label: "Supply airflow, cfm", default: 2000 },
    outdoor_cfm: { type: "number", label: "Outdoor airflow, cfm", default: 400 },
  },
  run(ctx, { supply_cfm, outdoor_cfm }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Beside a building that is already there, not on top of it.
    const clear = ctx.model.ofKind("space").length > 0;
    const at = (xFt: number, yFt: number) => ({ x: units.mm((clear ? 600_000 : 0) + xFt * 304.8), y: units.mm((clear ? 340_000 : 0) + yFt * 304.8) });
    const office = building.space(ctx, { level, number: "R101", name: "OPEN OFFICE", use: "office_space", outline: [at(0, 0), at(60, 0), at(60, 40), at(0, 40)] });

    const type = parts.starterTypes(ctx, "rooftop").find((t) => t.id.startsWith("builtin:rtu-5-ton"));
    if (!type) throw new Error("The library has no 5-ton rooftop unit. Turn on the Mechanical add-on, then run this again.");
    const unit = equipment.place(ctx, { level, type: type.id, at: at(30, 20), height: units.ft(14), mark: "RTU-R1", values: { supply_cfm, outdoor_cfm } });
    ctx.edit({ type: "create_zone", zoneId: "zone-rooftop-unit-coil", name: "Open office", purpose: "thermal", spaceIds: [office], servedBy: unit.id });

    const read = (label: string) => {
      const loads = mechanical.designDayLoads(ctx, { spaceIds: [office] });
      const done = loads.units.find((u) => u.mark === "RTU-R1");
      const waiting = loads.incompleteUnits.find((u) => u.mark === "RTU-R1");
      ctx.report(label, done
        ? {
            roomsBtuh: Math.round(done.roomSensibleBtuh + done.roomLatentBtuh),
            outdoorAirBtuh: Math.round(done.outdoorAirSensibleBtuh + done.outdoorAirLatentBtuh),
            fanHeatBtuh: Math.round(done.fanHeatBtuh),
            coilLoadBtuh: Math.round(done.totalBtuh),
          }
        : { stillNeeded: waiting?.reason ?? loads.issues.map((i) => i.message).join(" ") });
    };
    read("As placed");
    parts.setConnectorDisposition(ctx, unit.id, "return", { status: "open_as_designed", reason: "Open to the ceiling plenum" });
    read("With the return open to the ceiling plenum");
  },
});
