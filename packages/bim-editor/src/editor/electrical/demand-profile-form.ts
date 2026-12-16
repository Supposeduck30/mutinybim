import { DemandProfileError, NEC_EDITIONS, isDerivedDemandProfile, type DemandProfileOverride, type DerivedDemandProfile, type NecEditionYear } from '@permitzip/bim-calc'
import { demandProfileEntries, demandProfileEntryLabel, electricalDemandProfiles, electricalRulesForProfile, hasRegisteredElectricalRules, necRuleSets, type DemandProfileEntry } from '@permitzip/bim-pack-electrical'
import type { ModelState } from '@permitzip/bim-kernel'

/**
 * The project demand profile form, as plain functions: what a profile can
 * start from, the lines it can change, and the record saving it would write.
 * The form writes derived profiles only (a base, and a reason on every line
 * changed). A whole profile is written by a script and shown here read-only.
 */

type Model = Pick<ModelState, 'elements'>

/** What the form does to one line of the base profile. */
export type LineChange = 'keep' | 'full' | 'percent' | 'custom'

export interface LineDraft {
  readonly key: string
  readonly label: string
  /** A class line takes a rule; a largest-unit adder takes a factor; a noncoincident line can't be changed. */
  readonly kind: 'class' | 'adder' | 'fixed'
  readonly change: LineChange
  /** Percent as typed, for `percent` (and the adder's factor). */
  readonly percent: string
  readonly reason: string
  /** An override the form can't show as a percent (written by a script): kept as it is. */
  readonly custom?: DemandProfileOverride
}

export interface ProfileDraft {
  readonly id: string
  readonly label: string
  readonly version: string
  readonly description: string
  readonly edition: NecEditionYear
  readonly base: string
  /** Who decided, printed with each changed line. */
  readonly by: string
  readonly lines: readonly LineDraft[]
}

const projectProfiles = (model: Model, except?: string) =>
  demandProfileEntries(model)
    .map((r) => r.entry)
    .filter((e) => e.name !== except && !hasRegisteredElectricalRules(e.name))

/** The profiles a new one can start from: the edition's own, then the others saved in this model for that edition. */
export function baseChoices(model: Model, edition: NecEditionYear, except?: string): Array<{ value: string; label: string }> {
  const builtin = necRuleSets()
    .filter((r) => r.id.startsWith(`nec-${edition}`))
    .map((r) => ({ value: r.id, label: r.label }))
  const saved = projectProfiles(model, except)
    .filter((e) => e.edition === edition)
    .map((e) => ({ value: e.name, label: demandProfileEntryLabel(e) }))
  return [...builtin, ...saved]
}

/** The lines of a base profile, or the reason it can't be read. */
export function baseLines(model: Model, edition: NecEditionYear, base: string, except?: string): Array<Pick<LineDraft, 'key' | 'label' | 'kind'>> | string {
  try {
    const profile = electricalDemandProfiles(edition, { project: projectProfiles(model, except).map((e) => e.profile) }).resolve(base)
    return profile.lines.map((line) =>
      line.kind === 'noncoincident' ? { key: line.key, label: line.sets.map((s) => s.label).join(' or '), kind: 'fixed' as const } : { key: line.key, label: line.label, kind: line.kind === 'largest_adder' ? ('adder' as const) : ('class' as const) },
    )
  } catch (error) {
    if (error instanceof DemandProfileError) return error.message
    throw error
  }
}

const percentText = (factor: number) => String(Math.round(factor * 100000) / 1000)

function lineDrafts(model: Model, edition: NecEditionYear, base: string, overrides: readonly DemandProfileOverride[], except?: string): LineDraft[] {
  const lines = baseLines(model, edition, base, except)
  if (typeof lines === 'string') return []
  return lines.map((line) => {
    const o = overrides.find((x) => x.line === line.key)
    if (!o) return { ...line, change: 'keep', percent: '', reason: '' }
    if (line.kind === 'adder' && typeof o.factor === 'number') return { ...line, change: 'percent', percent: percentText(o.factor), reason: o.reason }
    if (o.rule?.kind === 'full') return { ...line, change: 'full', percent: '', reason: o.reason }
    if (o.rule?.kind === 'factor' && o.rule.minUnits === undefined) return { ...line, change: 'percent', percent: percentText(o.rule.factor), reason: o.reason }
    return { ...line, change: 'custom', percent: '', reason: o.reason, custom: o }
  })
}

/** A blank form for the edition, starting from its standard method. */
export function newDraft(model: Model, edition: NecEditionYear): ProfileDraft {
  const base = `nec-${edition}`
  return { id: '', label: '', version: '1', description: '', edition, base, by: '', lines: lineDrafts(model, edition, base, []) }
}

/** The same form on another base or edition: changes are kept on the lines the new base also has. */
export function rebase(model: Model, draft: ProfileDraft, patch: { edition?: NecEditionYear; base?: string }, except?: string): ProfileDraft {
  const edition = patch.edition ?? draft.edition
  const choices = baseChoices(model, edition, except)
  const wanted = patch.base ?? draft.base
  const base = choices.some((c) => c.value === wanted) ? wanted : `nec-${edition}`
  const fresh = lineDrafts(model, edition, base, [], except)
  return { ...draft, edition, base, lines: fresh.map((line) => draft.lines.find((l) => l.key === line.key && l.kind === line.kind) ?? line) }
}

/** The form for a saved record, or null when the record is a whole profile (a script wrote it; the form can't show it). */
export function draftOf(model: Model, entry: DemandProfileEntry): ProfileDraft | null {
  if (!isDerivedDemandProfile(entry.profile)) return null
  const p = entry.profile
  const by = p.overrides.find((o) => o.by)?.by ?? ''
  return { id: p.id, label: p.label, version: p.version, description: entry.description, edition: entry.edition, base: p.base, by, lines: lineDrafts(model, entry.edition, p.base, p.overrides, entry.name) }
}

function overrideOf(line: LineDraft, by: string): DemandProfileOverride | string | null {
  if (line.change === 'keep' || line.kind === 'fixed') return null
  const who = by.trim() ? { by: by.trim() } : {}
  const reason = line.reason.trim()
  if (!reason) return `${line.label}: give the reason for the change. It prints with the line.`
  if (line.change === 'custom') return line.custom ? { ...line.custom, reason, ...who } : null
  if (line.change === 'full') return line.kind === 'adder' ? { line: line.key, factor: 1, reason, ...who } : { line: line.key, rule: { kind: 'full' }, reason, ...who }
  const percent = line.percent.trim() === '' ? Number.NaN : Number(line.percent)
  if (!Number.isFinite(percent) || percent < 0 || percent > 1000) return `${line.label}: give a percent from 0 to 1000.`
  const factor = percent / 100
  return line.kind === 'adder' ? { line: line.key, factor, reason, ...who } : { line: line.key, rule: { kind: 'factor', factor }, reason, ...who }
}

/**
 * The catalog record the form would save, or what is wrong with it in words.
 * The profile is resolved against the model's other profiles first, so what
 * saves is something a schedule can use.
 */
export function entryOfDraft(model: Model, draft: ProfileDraft, replaces: string | null): DemandProfileEntry | string {
  const id = draft.id.trim()
  if (!id) return 'Give the profile a name. Schedules and panels use it to pick the profile.'
  if (hasRegisteredElectricalRules(id)) return `${id} is the name of a code method. Pick another name.`
  if (!draft.label.trim()) return 'Give the profile a label. It prints under every schedule that uses it.'
  if (!NEC_EDITIONS.includes(draft.edition)) return 'Pick the code edition.'
  const overrides: DemandProfileOverride[] = []
  for (const line of draft.lines) {
    const o = overrideOf(line, draft.by)
    if (typeof o === 'string') return o
    if (o) overrides.push(o)
  }
  const profile: DerivedDemandProfile = { id, label: draft.label.trim(), version: draft.version.trim() || '1', base: draft.base, overrides }
  const except = replaces ?? id
  try {
    electricalRulesForProfile(draft.edition, profile, { project: projectProfiles(model, except).filter((e) => e.name.toUpperCase() !== id.toUpperCase()).map((e) => e.profile) })
  } catch (error) {
    if (error instanceof DemandProfileError) return error.message
    throw error
  }
  return { type: 'demand_profile', name: id, description: draft.description.trim(), edition: draft.edition, profile }
}
