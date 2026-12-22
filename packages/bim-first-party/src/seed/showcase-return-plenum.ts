// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, SPACE_ROLE_KEY, type AnalyticalSurface, type Command, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";

/**
 * M-309: the ceiling space over rooms 102 and 103 as RTU-1's return plenum.
 *
 * The space is drawn on the L1 Ceiling level with the role "plenum", what
 * `thermal.returnPlenum` draws. The sheet prints the return path and the
 * plenum's sides from the EnergyPlus document compiled for the finished
 * model, with the same compiler as `thermal.compileEpJson`. It holds no
 * simulated temperature: a native run reports those.
 */
export const RETURN_PLENUM_SHEET = "sheet-m309";
export const RETURN_PLENUM_SPACE = "sp-pl-1";
export const RETURN_PLENUM_ROOMS = ["sp-102", "sp-103"] as const;

const FT = 304.8;
const at = (xFt: number, yFt: number): { x: number; y: number } => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

/** The plenum space, from the 9 ft ceiling to the underside of the 6 in. Level 2 floor. */
export function showcaseReturnPlenum(): readonly Command[] {
  return [
    {
      type: "create_space",
      spaces: [{
        spaceId: RETURN_PLENUM_SPACE,
        levelId: "L1_CLG",
        number: "PL-1",
        name: "RETURN PLENUM",
        ceilingHeightMm: Math.round(2.5 * FT),
        outline: [at(0, 28), at(34, 28), at(34, 0), at(18, 0), at(18, 21), at(0, 21)],
      }],
    },
    { type: "set_element_values", elementIds: [RETURN_PLENUM_SPACE], values: { [SPACE_ROLE_KEY]: "plenum" } },
  ];
}

export interface ReturnPlenumStudy {
  readonly airLoopName: string;
  readonly rooms: readonly { readonly label: string; readonly through: "plenum" | "straight to the unit" }[];
  readonly sides: readonly { readonly side: string; readonly areaFt2: number; readonly faces: string; readonly boundary: string; readonly assembly: string }[];
}

const SIDE: Readonly<Partial<Record<AnalyticalSurface["category"], string>>> = { floor_interior: "Floor", ceiling: "Top", roof: "Roof", exterior_wall: "Wall", interior_wall: "Wall" };

const BOUNDARY: Readonly<Record<string, string>> = { surface: "Surface", outside: "Outdoors", adiabatic: "Adiabatic" };

export function returnPlenumStudy(model: ModelState): ReturnPlenumStudy {
  const compiled = compileModelToEpJson(model, { hvacMode: "auto" });
  const path = compiled.hvacTopology?.returnPlenums.find((p) => p.spaceId === RETURN_PLENUM_SPACE);
  const unit = compiled.hvacTopology?.equipment.find((e) => e.airLoopName === path?.airLoopName);
  if (!path || !unit) throw new Error("M-309: the plenum is in no unit's return path.");
  const label = new Map(elementsOfKind(model.elements, "space").map((s) => [s.id as string, `${s.number} ${s.name}`]));
  const spaceOf = new Map([...compiled.spaceToZoneName].map(([spaceId, zone]) => [zone, spaceId as string]));
  const roomLabel = (zone: string): string => label.get(spaceOf.get(zone) ?? "") ?? zone;
  const plenum = compiled.boundaries.spaces.find((s) => s.spaceId === RETURN_PLENUM_SPACE);
  if (!plenum) throw new Error("M-309: the plenum is not in the energy model.");
  const facing = (adjacency: AnalyticalSurface["adjacency"]): string => {
    if (adjacency.kind === "surface") return label.get(adjacency.adjacentSpaceId) ?? adjacency.adjacentSpaceId;
    return adjacency.kind === "outside" ? "Outdoors" : "Ceiling space beyond";
  };
  const sides = plenum.surfaces.map((s) => ({
    side: SIDE[s.category] ?? s.category,
    areaFt2: convert(s.grossAreaM2, "m2", "ft2"),
    faces: facing(s.adjacency),
    boundary: BOUNDARY[s.adjacency.kind] ?? s.adjacency.kind,
    assembly: (compiled.surfaceConstructionNames.get(s.id) ?? "not known").replace(/^Const_/, "").replace(/^(LayerSet|Mass)_architecture\./, "").replace(/_/g, " "),
  }));
  return {
    airLoopName: path.airLoopName,
    rooms: unit.zoneNames.map((zone) => ({ label: roomLabel(zone), through: path.roomZoneNames.includes(zone) ? "plenum" : "straight to the unit" })),
    sides,
  };
}

/** The sheet. Run on the finished model. */
export function showcaseReturnPlenumSheet(model: ModelState): readonly Command[] {
  const study = returnPlenumStudy(model);
  const note = (key: string, x: number, y: number, width: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note",
    itemId: `note-m309-${key}`,
    ownerId: RETURN_PLENUM_SHEET,
    at: { x, y },
    width,
    textSize: 4,
    paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  });
  return [
    { type: "create_sheet", sheetId: RETURN_PLENUM_SHEET, number: "M-309", name: "CEILING RETURN PLENUM", discipline: "mechanical", group: "Mechanical", sortOrder: 409 },
    note("basis", 45, 34, 710, "THE CEILING SPACE OVER ROOMS 102 AND 103 RETURNS RTU-1'S AIR", [
      "Space PL-1 stands on the L1 Ceiling level with the role \"plenum\". In the EnergyPlus model it is a zone with no people, thermostat, ventilation or supply air. The rooms' return air passes through it before the unit, so heat from the lights, walls and floor above that reaches the ceiling space reaches the coil, not the room.",
      "A script draws one with thermal.returnPlenum(ctx, { rooms, outline, ceilingHeight, depth, number }). A room that returns in duct is named in ductedRooms.",
    ]),
    note("path", 45, 80, 280, `RETURN PATH OF ${study.airLoopName.replace(/^RTU_/, "")}`, ["Room | Return air goes", ...study.rooms.map((r) => `${r.label} | ${r.through === "plenum" ? "through PL-1" : r.through}`)]),
    note("sides", 345, 80, 410, "THE PLENUM'S SIDES", [
      "No. | Side | Area, ft² (m²) | Faces | Boundary | Assembly in the export",
      ...study.sides.map((s, i) => `${i + 1} | ${s.side} | ${s.areaFt2.toFixed(0)} (${convert(s.areaFt2, "ft2", "m2").toFixed(1)}) | ${s.faces} | ${s.boundary} | ${s.assembly}`),
      "The floor is each room's own ceiling and the top is each upper room's own floor, so heat crosses to the right room. An outside wall takes the assembly of the solid room wall it continues. Over a partition no heat is taken to cross.",
    ]),
    note("run", 45, 212, 710, "WHAT A NATIVE RUN REPORTS", [
      "thermal.runEnergyPlus with hvacMode \"auto\" returns, for each unit, hvacSystems[].returnPlenums at the cooling peak: the air in the plenum, the rooms' air, the air leaving the plenum, and heatPickupW, the heat gained between them. Give that heat to mechanical.selectUnit as plenumHeat to check the unit against its published capacity (M-308).",
      "Lighting heat carried off at the lights is a value on each room (mechanical.lighting_to_return_pct, from the light's data). Left blank, all of it stays in the room.",
      "One plenum goes to one air loop: draw one for each unit. Ideal-loads runs return no air through a plenum. Run the return-plenum example for the full path. Needs licensed review.",
    ]),
  ];
}
