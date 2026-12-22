import type { Dim, PartSection, PartSectionLink } from "@permitzip/bim-kernel";

/** The return of a unit that mixes in outdoor air: what the supply takes beyond it. */
export const MIXED_RETURN_FLOW: Dim = { formula: "supply_cfm - outdoor_cfm" };

/**
 * A packaged rooftop unit's sections in the order the air meets them, and the
 * links that say so. Outdoor air and return mix ahead of the filters. The unit
 * cooling load reads this path to know what reaches the coil.
 */
export function rooftopAirPath(unit: { readonly outdoor: string; readonly gasHeat: boolean }): { readonly sections: PartSection[]; readonly sectionLinks: PartSectionLink[] } {
  const sections: PartSection[] = [
    { id: "filter", name: "Filters", role: "filter", order: 0 },
    { id: "cooling_coil", name: "DX cooling coil", role: "cooling_coil", order: 1 },
    { id: "supply_fan", name: "Supply fan", role: "fan", order: 2 },
    ...(unit.gasHeat ? [{ id: "heating_coil", name: "Gas heat", role: "heating_coil", order: 3 } satisfies PartSection] : []),
  ];
  const connector = (connectorId: string) => ({ kind: "connector" as const, connectorId });
  const section = (sectionId: string) => ({ kind: "section" as const, sectionId });
  const inOrder = sections.map((s) => s.id);
  const last = inOrder[inOrder.length - 1] ?? "supply_fan";
  return {
    sections,
    sectionLinks: [
      { id: "outdoor_to_filter", kind: "flow", from: connector(unit.outdoor), to: section("filter") },
      { id: "return_to_filter", kind: "return", from: connector("return"), to: section("filter") },
      ...inOrder.slice(1).map((id, i): PartSectionLink => ({ id: `air_to_${id}`, kind: "flow", from: section(inOrder[i] ?? "filter"), to: section(id) })),
      { id: "air_to_supply", kind: "flow", from: section(last), to: connector("supply") },
    ],
  };
}
