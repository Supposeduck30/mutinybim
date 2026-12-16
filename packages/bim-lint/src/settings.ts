import { MAX_CHECK_RULE_OVERRIDES, lintSettingsElementId, lintSettingsEntrySchema, storedCheckRuleOverrides, type BimElement, type LintSettingsEntry, type LintSettingsLayer } from "@permitzip/bim-kernel";
import type { LintConfig, Severity } from "./types";
import { mergeRuleOverrides, ruleOverrideProblems, type RuleDef, type RuleOverride, type RuleOverrideMap, type RuleParamValue, type RuleSettingSource } from "./rules/registry";

/**
 * Per-rule settings in three layers, lowest first:
 *
 * 1. **Firm**: the model's `lint_settings` record named "Firm".
 * 2. **Project**: the model's `lint_settings` record named "Project".
 * 3. **Session**: `rule_overrides` in the settings the host keeps for a
 *    thread or a person.
 *
 * A higher layer wins rule by rule and part by part (a project that sets a
 * rule's severity keeps the firm's parameters for it). The first two travel
 * with the model, so every check of the same model, on the same branch,
 * starts from the same rules: the engine merges them itself
 * (`LintEngine.check`), never each caller.
 *
 * A stored layer turns a rule off, or back on after a lower layer turned it
 * off. It never adds a rule to a ruleset that doesn't include it: stored
 * `enabled: true` reads as "as the ruleset says". Only a session's own
 * `enabled: true` forces a rule to run.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The firm's and the project's stored settings, as kept. Empty when the model has none. */
export function storedRuleOverrides(model: { readonly elements: Elements }): { readonly firm: RuleOverrideMap; readonly project: RuleOverrideMap } {
  return { firm: storedCheckRuleOverrides(model.elements, "Firm"), project: storedCheckRuleOverrides(model.elements, "Project") };
}

const isEmpty = (map: RuleOverrideMap | undefined): boolean => map === undefined || Object.keys(map).length === 0;

/** Firm then project, with a stored "on" read as "as the ruleset says". */
function storedLayer(firm: RuleOverrideMap, project: RuleOverrideMap): RuleOverrideMap {
  const merged = mergeRuleOverrides(firm, project);
  const out: Record<string, RuleOverride> = {};
  for (const [ruleId, override] of Object.entries(merged)) {
    if (override.enabled === true) {
      const { enabled: _on, ...rest } = override;
      out[ruleId] = rest;
    } else {
      out[ruleId] = override;
    }
  }
  return out;
}

// Keyed by the firm record's rules, then the project's, then the session's settings: an unchanged model and session give the same object back.
const mergedCache = new WeakMap<object, WeakMap<object, WeakMap<object, LintConfig>>>();

/**
 * `config` with the model's stored settings under its own: what a check of
 * this model runs. Returns `config` itself when the model keeps none.
 */
export function effectiveLintConfig(model: { readonly elements: Elements }, config: LintConfig): LintConfig {
  const { firm, project } = storedRuleOverrides(model);
  if (isEmpty(firm) && isEmpty(project)) return config;
  let byProject = mergedCache.get(firm);
  if (!byProject) mergedCache.set(firm, (byProject = new WeakMap()));
  let byConfig = byProject.get(project);
  if (!byConfig) byProject.set(project, (byConfig = new WeakMap()));
  const known = byConfig.get(config);
  if (known) return known;
  const merged: LintConfig = { ...config, rule_overrides: mergeRuleOverrides(storedLayer(firm, project), config.rule_overrides) };
  byConfig.set(config, merged);
  return merged;
}

/** Which layers set something on each rule, lowest first: what a rules list shows beside a rule. */
export function ruleSettingSources(model: { readonly elements: Elements } | null, config: Pick<LintConfig, "rule_overrides" | "disabled_rules">): Readonly<Record<string, readonly RuleSettingSource[]>> {
  const out = Object.create(null) as Record<string, RuleSettingSource[]>;
  const add = (ruleId: string, source: RuleSettingSource) => {
    const list = (out[ruleId] ??= []);
    if (!list.includes(source)) list.push(source);
  };
  if (model) {
    const { firm, project } = storedRuleOverrides(model);
    for (const ruleId of Object.keys(firm)) add(ruleId, "firm");
    for (const ruleId of Object.keys(project)) add(ruleId, "project");
  }
  for (const ruleId of Object.keys(config.rule_overrides ?? {})) add(ruleId, "session");
  for (const ruleId of config.disabled_rules) add(ruleId, "session");
  return out;
}

/** What to change on one rule in a stored layer. A part left out keeps what the layer has; `null` removes the layer's value, so the layer below (or the rule's default) applies. */
export interface RuleSettingPatch {
  readonly enabled?: boolean | null;
  readonly severity?: Severity | null;
  readonly params?: Readonly<Record<string, RuleParamValue | null>>;
}

export interface RuleSettingsChange {
  /** "Firm" or "Project": which stored record. */
  readonly layer: LintSettingsLayer;
  /** By rule id; `null` removes everything the layer sets on that rule. */
  readonly rules: Readonly<Record<string, RuleSettingPatch | null>>;
  /** true: these become the layer's only settings. */
  readonly replace?: boolean;
  /** Why; kept on the record. Absent: the record's note stays. */
  readonly note?: string;
}

export type RuleSettingsPlan =
  | {
      readonly ok: true;
      /** The record to save with `save_catalog_entry`; null when the model already has exactly these settings. */
      readonly entry: LintSettingsEntry | null;
      /** Rule ids whose stored setting in this layer changes. */
      readonly changed: readonly string[];
    }
  | { readonly ok: false; readonly problem: string };

const isSettingsMap = (value: unknown): boolean => Object.prototype.toString.call(value) === "[object Object]";
const SEVERITIES: ReadonlySet<string> = new Set(["error", "warning", "info"]);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function patched(prior: RuleOverride | undefined, patch: RuleSettingPatch): RuleOverride | undefined {
  const params: Record<string, RuleParamValue> = { ...(prior?.params ?? {}) };
  for (const [name, value] of Object.entries(patch.params ?? {})) {
    if (value === null) delete params[name];
    else params[name] = value;
  }
  const enabled = patch.enabled === null ? undefined : (patch.enabled ?? prior?.enabled);
  const severity = patch.severity === null ? undefined : (patch.severity ?? prior?.severity);
  const next: RuleOverride = {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(severity !== undefined ? { severity } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
  };
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * The one way a stored layer's settings change, for the rules panel and a
 * script alike: the layer's record as it would be saved, or the reason it
 * can't be, in words. A strict writer: the rule must be one `rules` holds,
 * and each parameter one the rule declares, of its type and within its range.
 */
export function planRuleSettings(model: { readonly elements: Elements }, rules: readonly RuleDef[], change: RuleSettingsChange): RuleSettingsPlan {
  // Scripts can supply untyped input. Reject malformed replacements before starting from an empty layer.
  if (change.replace !== undefined && typeof change.replace !== "boolean") return { ok: false, problem: "replace must be true or false" };
  if (!isSettingsMap(change.rules)) return { ok: false, problem: "rules must be an object keyed by rule id" };
  if (change.note !== undefined && typeof change.note !== "string") return { ok: false, problem: "note must be text" };
  const known = new Map(rules.map((r) => [r.id, r] as const));
  const record = model.elements[lintSettingsElementId(change.layer)];
  // A tolerant read may omit a newer setting. Saving that partial view would erase it.
  if (!change.replace && record?.kind === "service_catalog" && !lintSettingsEntrySchema.safeParse(record.entry).success) {
    return { ok: false, problem: `This version cannot read all of the ${change.layer} settings. Open the model in a version that supports them before editing.` };
  }
  const stored = storedCheckRuleOverrides(model.elements, change.layer);
  const next: Record<string, RuleOverride> = change.replace ? {} : { ...stored };
  for (const [ruleId, patch] of Object.entries(change.rules)) {
    const rule = known.get(ruleId);
    if (!rule) {
      const near = [...known.keys()].filter((id) => id.includes(ruleId) || ruleId.includes(id)).slice(0, 3);
      return { ok: false, problem: `this model runs no rule "${ruleId}"${near.length > 0 ? ` (did you mean ${near.join(", ")}?)` : ""}` };
    }
    if (patch === null) {
      delete next[ruleId];
      continue;
    }
    if (!isSettingsMap(patch)) return { ok: false, problem: `${ruleId} takes { enabled?, severity?, params? } or null` };
    const unknown = Object.keys(patch).find((key) => key !== "enabled" && key !== "severity" && key !== "params");
    if (unknown !== undefined) return { ok: false, problem: `${ruleId} has no setting "${unknown}" (use enabled, severity or params)` };
    if (patch.params !== undefined && !isSettingsMap(patch.params)) return { ok: false, problem: `${ruleId} params must be an object keyed by parameter name` };
    if (patch.severity !== undefined && patch.severity !== null && !SEVERITIES.has(patch.severity)) return { ok: false, problem: `${ruleId} severity is "error", "warning" or "info"; "${String(patch.severity)}" was given` };
    if (patch.enabled !== undefined && patch.enabled !== null && typeof patch.enabled !== "boolean") return { ok: false, problem: `${ruleId} enabled is true or false` };
    // Validate the supplied values, leaving untouched parameters from newer add-ons intact.
    const supplied = patched(undefined, patch);
    const problem = supplied && ruleOverrideProblems(rule, supplied)[0];
    if (problem) return { ok: false, problem };
    const merged = change.replace ? supplied : patched(stored[ruleId], patch);
    if (!merged) {
      delete next[ruleId];
      continue;
    }
    next[ruleId] = merged;
  }
  if (Object.keys(next).length > MAX_CHECK_RULE_OVERRIDES) return { ok: false, problem: `at most ${MAX_CHECK_RULE_OVERRIDES} rules can carry settings in one layer` };
  const changed = [...new Set([...Object.keys(stored), ...Object.keys(next)])].filter((id) => !sameJson(stored[id], next[id])).sort();
  const priorNote = record?.kind === "service_catalog" && "note" in record.entry && typeof record.entry.note === "string" ? record.entry.note : undefined;
  const note = change.note?.trim() || priorNote;
  if (changed.length === 0 && note === priorNote) return { ok: true, entry: null, changed };
  // Stored values are plain JSON: a parameter list is copied so the record never shares a caller's array.
  const rulesOut: LintSettingsEntry["rules"] = {};
  for (const [ruleId, override] of Object.entries(next)) {
    rulesOut[ruleId] = {
      ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
      ...(override.severity !== undefined ? { severity: override.severity } : {}),
      ...(override.params ? { params: Object.fromEntries(Object.entries(override.params).map(([k, v]) => [k, Array.isArray(v) ? [...v] : (v as number | string | boolean)])) } : {}),
    };
  }
  return { ok: true, entry: { type: "lint_settings", name: change.layer, rules: rulesOut, ...(note ? { note } : {}) }, changed };
}
