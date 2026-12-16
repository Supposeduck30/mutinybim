// SPDX-License-Identifier: Apache-2.0
/**
 * An island sink vented by an air admittance valve (AAV).
 *
 * The valve joins the trap arm it vents: a vent run branches off the top of
 * the sanitary trap arm and rises straight into the valve's inlet. The
 * takeoff is the vent system's fitting, hosted on the sanitary pipe. The trap
 * arm stays one sanitary pipe, drain sizing does not count the vent riser, and
 * vent sizing reads the fixture units the riser vents.
 *
 * A vent may leave a sanitary, grease waste or indirect waste pipe this way.
 * Other systems still branch on their own system, and a sanitary run onto
 * the valve's vent connector is still refused.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- aav-trap-arm`.
 */
import { building, checks, defineScript, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(600 + x), y: ft(600 + y) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Vent an island sink with an air admittance valve joined to its trap arm." },
  reads: { levels: true, kinds: ["mep_system", "part_type"], calc: ["plumbing.size_system"] },
  parameters: {},
  run(ctx) {
    // Saving a type by an existing id can replace it throughout the project.
    const sinkTypeId = "example.aav.island-sink";
    const valveTypeId = "example.aav.valve";
    for (const id of [sinkTypeId, valveTypeId]) {
      if (ctx.model.find(id)) throw new Error(`The project already has ${id}. Run this example on a fresh demo or choose unused type ids.`);
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pipe = routes.pipe(units.in(2), "pvc");
    const sanitary = { id: "aav-example-san", kind: "sanitary", name: "Sanitary (AAV example)" } as const;
    const vent = { id: "aav-example-vent", kind: "vent", name: "Vent (AAV example)" } as const;

    // An island sink has a waste outlet and no vent port of its own; the valve has one vent inlet, facing down.
    const sinkType = parts.part("Kitchen sink", { type: "Island, 2 DFU", category: "plumbing_fixture" });
    sinkType.box({ length: units.in(30), width: units.in(18), height: units.in(8) });
    sinkType.connector("bottom", { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: units.in(2), flow: 2, flowDirection: "out" });
    const valveType = parts.part("Air admittance valve", { type: "2 in.", category: "generic" });
    valveType.box({ length: units.in(3), width: units.in(3), height: units.in(3) });
    valveType.connector("bottom", { id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", shape: "round", diameter: units.in(2), flowDirection: "in" });
    ctx.edit({
      type: "save_part_types",
      label: "Island sink and air admittance valve",
      types: [
        { typeId: sinkTypeId, definition: sinkType.build() },
        { typeId: valveTypeId, definition: valveType.build() },
      ],
    });

    // The sink 3 ft up; its tailpiece drops to the trap arm 18 in. above the floor, which runs 6 ft at 1/4 in per ft.
    const sink = equipment.place(ctx, { level, type: sinkTypeId, at: at(0, 0), height: ft(3), mark: "KS-AAV" });
    const drain = routes.along(ctx, { level, domain: "pipe", size: pipe, system: sanitary, from: sink.connector("waste"), height: ft(1.5), slope: { rise: units.in(0.25), per: ft(1) }, points: [at(0, 0), at(6, 0)] });
    const trapArm = drain.segment(2);

    // The valve sits over the trap arm, 2 ft along it and 1 ft above it.
    const valve = equipment.place(ctx, { level, type: valveTypeId, at: at(2, 0), height: ft(2.5), mark: "AAV-1" });

    // The vent riser: off the top of the sanitary trap arm, on the vent system, straight up into the valve.
    const riser = routes.branch(ctx, { trunk: trapArm, face: "top", level, domain: "pipe", size: pipe, system: vent, height: ft(2), to: valve.connector("vent_in") });

    const open = checks.openEnds(ctx, { ids: [valve.id] });
    if (open.total > 0) throw new Error(`${open.summary}: the valve's vent inlet should be connected.`);
    // Vent sizing (2021 plumbing code) now has something to read: the 2 DFU the riser vents.
    const sized = plumbing.sizeSystem(ctx, { system: vent.id, plumbingEdition: "2021" });
    if (!sized.ok) throw new Error(sized.summary);
    ctx.report("aav", { valve: valve.id, trapArm, ventRiser: riser.segment(1), openEndsOnValve: open.total, ventedDfu: sized.totalLoad ?? null, ventRiserSizing: sized.proposals.map((p) => ({ segment: p.segmentId, drawn: p.currentLabel, least: p.proposedLabel, governs: p.governs })) });
    ctx.label("AAV-1 joined to the trap arm of KS-AAV with a vent riser");
  },
});
