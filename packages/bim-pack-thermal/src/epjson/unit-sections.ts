// SPDX-License-Identifier: Apache-2.0
import { orderedPartSections, sectionFlowTracer, type PartSection, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * What a packaged unit's sections say about it: which section does what, by
 * role and links, never by the words in a name. The EnergyPlus export reads
 * the fan position, the economizer and the section results from here.
 */

export type PartGraph = Pick<PartTypeDefinition, "sections" | "sectionLinks">;

const HEAT_RECOVERY_ROLES: ReadonlySet<string> = new Set(["heat_recovery", "energy_recovery", "enthalpy_wheel"]);

/** The unit's sections by what they do, from roles, parameters and links. */
export interface UnitSections {
  readonly all: readonly PartSection[];
  readonly intake: PartSection | undefined;
  readonly outdoorDamper: PartSection | undefined;
  readonly returnDamper: PartSection | undefined;
  readonly mixing: PartSection | undefined;
  readonly heatRecovery: PartSection | undefined;
  readonly coolingCoil: PartSection | undefined;
  readonly reheat: PartSection | undefined;
  readonly fan: PartSection | undefined;
  /** Heating sections in airflow order. */
  readonly heating: readonly PartSection[];
  /** The first section the return air meets. */
  readonly returnAir: PartSection | undefined;
}

export function unitSections(def: PartGraph): UnitSections {
  const all = orderedPartSections(def.sections);
  const byId = new Map(all.map((s) => [s.id, s]));
  const trace = sectionFlowTracer(def.sectionLinks);
  const role = (...roles: string[]) => all.find((s) => roles.includes(s.role));
  const [mixing, intake] = [role("mixing_box"), role("intake")];
  const damper = (path: readonly string[]) => path.map((id) => byId.get(id)).find((s) => s?.role === "damper");
  const outdoorPath = intake ? trace([{ kind: "section", sectionId: intake.id }], mixing?.id) : [];
  const returns = (def.sectionLinks ?? []).filter((l) => l.kind === "return" && l.from.kind === "connector").map((l) => l.from);
  const returnPath = trace(returns.length ? returns : all.filter((s) => s.role === "return").map((s) => ({ kind: "section", sectionId: s.id })), mixing?.id);
  const upstream = new Set([...returnPath, ...outdoorPath]);
  return {
    all,
    intake,
    outdoorDamper: damper(outdoorPath),
    returnDamper: damper(returnPath),
    mixing,
    heatRecovery: all.find((s) => HEAT_RECOVERY_ROLES.has(s.role)),
    coolingCoil: role("cooling_coil", "dx_coil", "evaporator"),
    reheat: role("reheat"),
    // A return or relief fan is upstream of the mixing box.
    fan: role("supply_fan") ?? all.find((s) => (s.role === "fan" || s.role === "blower") && (!mixing || !upstream.has(s.id))),
    heating: all.filter((s) => s.role === "heating_coil"),
    returnAir: role("return") ?? returnPath.map((id) => byId.get(id)).find((s) => s !== intake && s !== mixing),
  };
}

/** Fan before or after the cooling coil, from the part's section order. Undefined when the part does not show both. */
export function sectionFanPosition(s: UnitSections): "blow_through" | "draw_through" | undefined {
  if (!s.fan || !s.coolingCoil) return undefined;
  return s.all.indexOf(s.fan) < s.all.indexOf(s.coolingCoil) ? "blow_through" : "draw_through";
}

/** Modulation alone can mean demand-controlled ventilation. A fixed damper cannot economize. */
export function sectionEconomizer({ all, outdoorDamper }: UnitSections): boolean | undefined {
  if (outdoorDamper?.params?.control === "fixed") return false;
  const capability = outdoorDamper?.params?.economizer;
  if (typeof capability === "boolean") return capability;
  return all.some((s) => s.role === "economizer") ? true : undefined;
}
