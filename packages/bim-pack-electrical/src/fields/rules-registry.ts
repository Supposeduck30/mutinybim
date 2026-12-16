import { ElectricalLoadEngine, type ElectricalNodeReport } from "../connections/engine";
import { distributionOf } from "../connections/systems";
import { CONNECTED_LOAD_ONLY, type ElectricalRules } from "../connections/rules";
import { defineExtensionPoint, activePackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import type { ModelState } from "@permitzip/bim-kernel";
import { DEMAND_RULE_MAX_DEPTH, DemandProfileError, isDerivedDemandProfile } from "@permitzip/bim-calc";
import { electricalRulesForProfile, necElectricalRules } from "../calc/aggregation-rules";
import { demandProfileEntries, demandProfileEntryLabel, demandProfileEntryOf, type DemandProfileEntry } from "../catalog/demand-profiles";

/**
 * The code rules a printed schedule or tag computes demand under, by id
 * ("nec-2023"). The rules are rows of `DEMAND_RULE_SET_POINT`, contributed by
 * the pack that owns them, so a schedule stores only the id and every process
 * that draws it (the browser, the PDF printer, the agent) resolves the same
 * rules for the same model. An id the model's set lacks falls back to
 * connected loads only, and the schedule prints that label, so a missing pack
 * is visible on paper, never silently different.
 */

/**
 * Demand rule sets (v1). No `idOf`: stored ids ("nec-2023") predate registry
 * ids. The first row with an id wins, in set order (built-ins, first-party
 * packs, then the model's packs).
 */
export const DEMAND_RULE_SET_POINT = defineExtensionPoint<ElectricalRules>({ id: "kernel.demand_rule_set", version: 1, label: "Demand rule sets" });

interface RuleTable {
  readonly byId: ReadonlyMap<string, ElectricalRules>;
  readonly engines: Map<string, ElectricalLoadEngine>;
}

function ruleTable(set: PackSet = activePackSet()): RuleTable {
  return set.memo("kernel.demand_rule_set#table", () => {
    const byId = new Map<string, ElectricalRules>();
    for (const rules of set.items(DEMAND_RULE_SET_POINT)) if (!byId.has(rules.id)) byId.set(rules.id, rules);
    return { byId, engines: new Map() };
  });
}

type Model = Pick<ModelState, "elements">;

/** Registered rule IDs are reserved in both printed schedules and script reads. */
export function hasRegisteredElectricalRules(id: string): boolean {
  return ruleTable().byId.has(id);
}

function unavailableProfile(rules: ElectricalRules, error: DemandProfileError): ElectricalRules {
  // A refusal disables profile demand factors. The saved edition still supplies
  // the motor, conductor and ampacity tables used by the panel and feeder fields.
  return {
    ...rules,
    label: `${rules.label} can't be used (${error.message}) Connected loads only`,
    placeholder: true,
    unavailableReason: error.message,
    demand: CONNECTED_LOAD_ONLY.demand,
  };
}

/**
 * A project profile's rules, kept per saved record. A record is immutable, so
 * the rules stand until the record, or a project profile it derives from, is
 * saved again (`chain` holds those records by identity).
 */
interface ProjectRules {
  readonly chain: readonly DemandProfileEntry[];
  readonly rules: ElectricalRules;
  engine: ElectricalLoadEngine | null;
}
const PROJECT_RULES = new WeakMap<DemandProfileEntry, ProjectRules>();

/** The record and every project record it derives from, nearest first. */
function chainOf(model: Model, entry: DemandProfileEntry): DemandProfileEntry[] {
  const chain = [entry];
  for (let at = entry; isDerivedDemandProfile(at.profile) && chain.length <= DEMAND_RULE_MAX_DEPTH + 8; ) {
    if (hasRegisteredElectricalRules(at.profile.base)) break;
    const base = demandProfileEntryOf(model.elements, at.profile.base);
    if (!base || hasRegisteredElectricalRules(base.name) || chain.includes(base)) break;
    chain.push(base);
    at = base;
  }
  return chain;
}

function projectRules(model: Model, id: string): ProjectRules | null {
  const entry = demandProfileEntryOf(model.elements, id);
  // Catalog keys fold case and whitespace. An alias must not revive a
  // reserved project record that the picker and named reads both reject.
  if (!entry || hasRegisteredElectricalRules(entry.name)) return null;
  const chain = chainOf(model, entry);
  const known = PROJECT_RULES.get(entry);
  if (known && known.chain.length === chain.length && known.chain.every((e, i) => e === chain[i])) return known;
  let rules: ElectricalRules;
  try {
    rules = electricalRulesForProfile(entry.edition, entry.profile, { project: chain.slice(1).map((e) => e.profile), ...(entry.facts ? { savedFacts: entry.facts } : {}) });
  } catch (error) {
    if (!(error instanceof DemandProfileError)) throw error;
    // A saved profile that can't be used prints that on the schedule, with connected loads only, never a silent other answer.
    rules = unavailableProfile({ ...necElectricalRules(entry.edition), id: entry.name, label: demandProfileEntryLabel(entry) }, error);
  }
  const made: ProjectRules = { chain, rules, engine: null };
  PROJECT_RULES.set(entry, made);
  return made;
}

/** The rule sets of the set in force, then the profiles saved in the model, for pickers and the agent. */
export function registeredElectricalRules(model?: Model): Array<{ readonly id: string; readonly label: string }> {
  const registered = [...ruleTable().byId.values()].map((r) => ({ id: r.id, label: r.label }));
  if (!model) return registered;
  const taken = new Set(registered.map((r) => r.id));
  return [...registered, ...demandProfileEntries(model).flatMap((r) => (taken.has(r.entry.name) ? [] : [{ id: r.entry.name, label: projectRules(model, r.entry.name)?.rules.label ?? r.entry.name }]))];
}

/**
 * The rules for an id: a registered rule set, else a profile saved in the
 * model under that name; connected loads only when the id is absent or
 * neither has it. A registered id always wins, so a project record can't
 * quietly replace a code method.
 */
export function electricalRulesById(id: string | null | undefined, model?: Model): ElectricalRules {
  if (!id) return CONNECTED_LOAD_ONLY;
  return ruleTable().byId.get(id) ?? (model ? projectRules(model, id)?.rules : undefined) ?? CONNECTED_LOAD_ONLY;
}

/**
 * One aggregation engine per rules id per pack set, and one per saved project
 * profile. The engine keys its cache on element identity, so schedules, tags
 * and the panel view reading the same model state share the work, and an
 * edit recomputes only the panels on its path to the service.
 */
export function electricalEngineFor(id: string | null | undefined, model?: Model): ElectricalLoadEngine {
  const table = ruleTable();
  const registered = id ? table.byId.get(id) : undefined;
  if (!registered && id && model) {
    const project = projectRules(model, id);
    if (project) return (project.engine ??= new ElectricalLoadEngine(project.rules));
  }
  const rules = registered ?? CONNECTED_LOAD_ONLY;
  const known = table.engines.get(rules.id);
  if (known && known.rules === rules) return known;
  const engine = new ElectricalLoadEngine(rules);
  table.engines.set(rules.id, engine);
  return engine;
}

/** The value on a panel, switchboard or transformer that names the demand profile it is calculated under. */
export const NODE_DEMAND_PROFILE_KEY = "electrical.demand_profile";
/** Why: required. A profile named without a reason is not used, and the schedule says so. */
export const NODE_DEMAND_REASON_KEY = "electrical.demand_profile_reason";

/** What a node says about its own demand profile, and whether it holds. */
export interface NodeDemandOverride {
  /** The rules id the node names: a registered rule set or a profile saved in the model. */
  readonly profile: string;
  readonly reason: string | null;
  /** The node's mark, for the words printed about it. */
  readonly node: string;
  /** True when the node's profile is the one its load is calculated under. */
  readonly used: boolean;
  /** One sentence for the schedule and the reads: the reason when used, what is wrong when not. */
  readonly says: string;
}

export interface NodeDemandEngine {
  readonly engine: ElectricalLoadEngine;
  readonly override: NodeDemandOverride | null;
}

/**
 * The engine a node's own calculated load is worked under: the profile the
 * node names (with its reason), else the rules the caller asked for. Every
 * place that prints a node's demand goes through here, so a schedule, a tag
 * and a read agree. The override is the node's alone: nodes upstream still
 * work the whole inventory below them under their own rules.
 */
export function electricalEngineForNode(id: string | ElectricalLoadEngine | null | undefined, model: Model, nodeId: string): NodeDemandEngine {
  const fallback = () => typeof id === "object" && id ? id : electricalEngineFor(id, model);
  const node = model.elements[nodeId];
  if (node?.kind !== "part") return { engine: fallback(), override: null };
  const named = node.values[NODE_DEMAND_PROFILE_KEY];
  if (typeof named !== "string" || named.trim() === "") return { engine: fallback(), override: null };
  const profile = named.trim();
  const given = node.values[NODE_DEMAND_REASON_KEY];
  const reason = typeof given === "string" && given.trim() !== "" ? given.trim() : null;
  const mark = distributionOf(model.elements, node)?.name || node.mark || node.id;
  const unused = (says: string): NodeDemandEngine => ({ engine: fallback(), override: { profile, reason, node: mark, used: false, says } });
  if (!ruleTable().byId.has(profile) && !projectRules(model, profile)) return unused(`${mark} names demand profile ${profile}, which is not registered or saved in this model, so it is not used.`);
  if (!reason) return unused(`${mark} names demand profile ${profile} without a reason, so it is not used. Give the reason on ${mark} (${NODE_DEMAND_REASON_KEY}).`);
  const engine = electricalEngineFor(profile, model);
  return { engine, override: { profile, reason, node: mark, used: engine.rules.unavailableReason === undefined, says: `Set on ${mark}: ${reason}` } };
}

/** The engine a node's own profile calls for, or null when the node names none that holds. */
export function nodeOverrideEngine(model: Model, nodeId: string): ElectricalLoadEngine | null {
  const own = electricalEngineForNode(null, model, nodeId);
  return own.override?.used ? own.engine : null;
}

export function electricalDisplayReport(model: Model, nodeId: string, id?: string | null) {
  return electricalNodeDisplayReport(model, nodeId, id, false).report;
}

/** Select each node independently. A method can fail only once it sees the
 * panel facts. Keep the refusal local to this evaluation, never in the
 * registered engine shared by other panels or the next model revision. */
export function electricalNodeDisplayReport(model: Model, nodeId: string, id?: string | ElectricalLoadEngine | null, followNodes = true) {
  const base = typeof id === "object" && id ? id : electricalEngineFor(id, model);
  const { engine, override } = followNodes ? electricalEngineForNode(base, model, nodeId) : { engine: base, override: null };
  // Area belongs to the requested node alone. A board with no profile of its
  // own keeps the edition's standard rules, never the dwelling's floor area.
  const supply = base.rules.areaUpstreamRulesId ? electricalEngineFor(base.rules.areaUpstreamRulesId, model) : base;
  const upstream = (source: string) => {
    const chosen = electricalEngineForNode(supply, model, source);
    const reason = chosen.engine.rules.unavailableReason;
    if (reason !== undefined) throw new DemandProfileError(`Upstream ${chosen.override?.node ?? source}: ${reason}`);
    return chosen.engine;
  };
  let report: ElectricalNodeReport | null;
  try {
    report = engine.report(model, nodeId, followNodes || base.rules.areaUpstreamRulesId ? upstream : undefined);
  } catch (error) {
    if (!(error instanceof DemandProfileError)) throw error;
    report = new ElectricalLoadEngine(unavailableProfile(engine.rules, error)).report(model, nodeId);
  }
  const refused = report?.rules.unavailableReason ?? null;
  return { report, refused, override: refused && override ? { ...override, used: false } : override };
}
