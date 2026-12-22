// SPDX-License-Identifier: Apache-2.0
import { orderedPartSections, type PartGraphEndpoint, type PartSection, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * What a packaged unit's sections say about it: which section does what, by
 * role, parameters and links, and in what order the air meets them. No section
 * name is read.
 */

export type PartGraph = Pick<PartTypeDefinition, "sections" | "sectionLinks">;

const HEAT_RECOVERY_ROLES: ReadonlySet<string> = new Set(["heat_recovery", "energy_recovery", "enthalpy_wheel"]);

/** The unit's sections by what they do, from roles, parameters and links. */
export interface UnitSections {
  readonly all: readonly PartSection[];
  readonly intake?: PartSection;
  readonly outdoorDamper?: PartSection;
  readonly returnDamper?: PartSection;
  readonly mixing?: PartSection;
  readonly heatRecovery?: PartSection;
  readonly coolingCoil?: PartSection;
  readonly reheat?: PartSection;
  readonly fan?: PartSection;
  /** Heating sections in airflow order. */
  readonly heating: readonly PartSection[];
  /** The first section the return air meets. */
  readonly returnAir?: PartSection;
}

const endKey = (e: PartGraphEndpoint): string => (e.kind === "section" ? `s:${e.sectionId}` : `c:${e.connectorId}`);

export function unitSections(def: PartGraph): UnitSections {
  const all = orderedPartSections(def.sections);
  const byId = new Map(all.map((s) => [s.id, s]));
  const next = new Map<string, string[]>();
  for (const link of def.sectionLinks ?? []) {
    const kind = link.kind ?? "flow";
    if (kind !== "flow" && kind !== "return") continue;
    next.set(endKey(link.from), [...(next.get(endKey(link.from)) ?? []), endKey(link.to)]);
  }
  const role = (...roles: string[]): readonly PartSection[] => all.filter((s) => roles.includes(s.role));
  const mixing = role("mixing_box")[0];
  /** Sections the air passes from `start`, not past the mixing box. */
  const toMixing = (starts: readonly string[]): readonly PartSection[] => {
    const seen = new Set(starts);
    const queue = [...starts];
    const out: PartSection[] = [];
    for (let head = 0; head < queue.length; head++) {
      const key = queue[head] ?? "";
      const section = byId.get(key.slice(2));
      if (section && key.startsWith("s:")) out.push(section);
      if (section && section.id === mixing?.id) continue;
      for (const n of next.get(key) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    return out;
  };
  const intake = role("intake")[0];
  const outdoorPath = intake ? toMixing([`s:${intake.id}`]) : [];
  const returnStarts = (def.sectionLinks ?? []).filter((l) => l.kind === "return" && l.from.kind === "connector").map((l) => endKey(l.from));
  const returnPath = toMixing(returnStarts.length > 0 ? returnStarts : role("return").map((s) => `s:${s.id}`));
  const damper = (path: readonly PartSection[]): PartSection | undefined => path.find((s) => s.role === "damper");
  const returnAir = role("return")[0] ?? returnPath.find((p) => p.id !== intake?.id && p.id !== mixing?.id);
  const defined = {
    intake,
    outdoorDamper: damper(outdoorPath),
    returnDamper: damper(returnPath),
    mixing,
    heatRecovery: all.find((s) => HEAT_RECOVERY_ROLES.has(s.role)),
    coolingCoil: role("cooling_coil", "dx_coil", "evaporator")[0],
    reheat: role("reheat")[0],
    // A return or relief fan is upstream of the mixing box; the supply fan is not.
    fan: role("fan", "supply_fan").find((s) => !returnPath.some((p) => p.id === s.id && p.id !== mixing?.id)),
    returnAir,
  };
  return { all, heating: role("heating_coil"), ...(Object.fromEntries(Object.entries(defined).filter(([, v]) => v !== undefined)) as Omit<UnitSections, "all" | "heating">) };
}

/** Fan before or after the cooling coil, from the part's section order. Undefined when the part does not show both. */
export function sectionFanPosition(def: PartGraph): "blow_through" | "draw_through" | undefined {
  const s = unitSections(def);
  if (!s.fan || !s.coolingCoil) return undefined;
  return s.all.indexOf(s.fan) < s.all.indexOf(s.coolingCoil) ? "blow_through" : "draw_through";
}

/** Whether the outdoor air damper modulates for free cooling, from its section, or an economizer section. Undefined when the part does not say. */
export function sectionEconomizer(def: PartGraph): boolean | undefined {
  const { all, outdoorDamper } = unitSections(def);
  if (all.some((s) => s.role === "economizer")) return true;
  const control = outdoorDamper?.params?.control;
  return control === "modulating" ? true : control === "fixed" ? false : undefined;
}
