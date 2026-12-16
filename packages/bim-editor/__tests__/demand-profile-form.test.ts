import { commandSchema, builtinFormTemplate, evaluateFormSchedule } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { demandProfileEntryOf } from '@permitzip/bim-pack-electrical'
import { referenceBuilding } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { baseChoices, baseLines, draftOf, entryOfDraft, newDraft, rebase } from '../src/editor/electrical/demand-profile-form'

beforeAll(() => installFirstPartyAddOns())

// Every figure here is made up for the test: a firm's own decision, not a code value.
test('the form saves a derived profile a schedule can use, and reads it back', () => {
  const b = referenceBuilding()
  const blank = newDraft(b.head, '2023')
  expect(blank.base).toBe('nec-2023')
  expect(baseChoices(b.head, '2023').map((c) => c.value)).toContain('nec-2023-hospital')
  expect(baseChoices(b.head, '2023').every((c) => c.value.startsWith('nec-2023'))).toBe(true)
  const lighting = blank.lines.find((l) => l.kind === 'class')!
  const adder = blank.lines.find((l) => l.kind === 'adder')!
  expect(blank.lines.some((l) => l.kind === 'fixed')).toBe(true)

  expect(entryOfDraft(b.head, blank, null)).toMatch(/Give the profile a name/)
  expect(entryOfDraft(b.head, { ...blank, id: 'nec-2023', label: 'x' }, null)).toMatch(/name of a code method/)
  const named = { ...blank, id: 'project.h1', label: 'Project profile for H1', by: 'A. Tester' }
  const noReason = { ...named, lines: named.lines.map((l) => (l.key === lighting.key ? { ...l, change: 'percent' as const, percent: '90' } : l)) }
  expect(entryOfDraft(b.head, noReason, null)).toMatch(/give the reason/)
  const bad = { ...noReason, lines: noReason.lines.map((l) => (l.key === lighting.key ? { ...l, percent: 'ninety', reason: 'test' } : l)) }
  expect(entryOfDraft(b.head, bad, null)).toMatch(/percent from 0 to 1000/)

  const good = {
    ...named,
    lines: named.lines.map((l) => (l.key === lighting.key ? { ...l, change: 'percent' as const, percent: '90', reason: 'Made-up test reason' } : l.key === adder.key ? { ...l, change: 'percent' as const, percent: '30', reason: 'Made-up adder reason' } : l)),
  }
  const entry = entryOfDraft(b.head, good, null)
  if (typeof entry === 'string') throw new Error(entry)
  expect(entry.profile).toMatchObject({ id: 'project.h1', base: 'nec-2023', overrides: [{ line: lighting.key, rule: { kind: 'factor', factor: 0.9 }, reason: 'Made-up test reason', by: 'A. Tester' }, { line: adder.key, factor: 0.3 }] })
  expect(commandSchema.safeParse({ type: 'save_catalog_entry', entry }).success).toBe(true)
  b.ok({ type: 'save_catalog_entry', entry })

  const saved = demandProfileEntryOf(b.head.elements, 'project.h1')!
  const again = draftOf(b.head, saved)!
  expect(again.by).toBe('A. Tester')
  expect(again.lines.find((l) => l.key === lighting.key)).toMatchObject({ change: 'percent', percent: '90', reason: 'Made-up test reason' })
  expect(again.lines.find((l) => l.key === adder.key)).toMatchObject({ change: 'percent', percent: '30' })
  // Saving the same record again under its own name is not a clash with itself.
  expect(typeof entryOfDraft(b.head, again, 'project.h1')).toBe('object')
  expect(evaluateFormSchedule(b.head, { kind: 'panel', elementId: 'h1', template: builtinFormTemplate('panel'), rules: 'project.h1' }).footer).toContain('Project profile for H1')

  // Another profile can start from the saved one; a profile can't start from itself.
  expect(baseChoices(b.head, '2023').map((c) => c.value)).toContain('project.h1')
  expect(baseChoices(b.head, '2023', 'project.h1').map((c) => c.value)).not.toContain('project.h1')
  expect(baseChoices(b.head, '2020').map((c) => c.value)).not.toContain('project.h1')
})

test('changing the base keeps the changes on lines both have, and a rule the form cannot show is kept', () => {
  const b = referenceBuilding()
  const start = newDraft(b.head, '2023')
  const line = start.lines.find((l) => l.kind === 'class')!
  const edited = { ...start, lines: start.lines.map((l) => (l.key === line.key ? { ...l, change: 'full' as const, reason: 'kept' } : l)) }
  const moved = rebase(b.head, edited, { base: 'nec-2023-hospital' })
  expect(moved.base).toBe('nec-2023-hospital')
  expect(moved.lines.find((l) => l.key === line.key)).toMatchObject({ change: 'full', reason: 'kept' })
  expect(rebase(b.head, edited, { edition: '2020' }).base).toBe('nec-2020')
  expect(baseLines(b.head, '2023', 'no.such.profile')).toEqual(expect.any(String))

  const stepped = { kind: 'stepped' as const, steps: [{ upTo: 1000, factor: 1 }, { upTo: null, factor: 0.5 }] }
  b.ok({ type: 'save_catalog_entry', entry: { type: 'demand_profile', name: 'project.script', description: '', edition: '2023', profile: { id: 'project.script', label: 'Script profile', version: '1', base: 'nec-2023', overrides: [{ line: line.key, rule: stepped, reason: 'Made-up' }] } } })
  const draft = draftOf(b.head, demandProfileEntryOf(b.head.elements, 'project.script')!)!
  expect(draft.lines.find((l) => l.key === line.key)?.change).toBe('custom')
  const entry = entryOfDraft(b.head, draft, 'project.script')
  if (typeof entry === 'string') throw new Error(entry)
  expect((entry.profile as { overrides: readonly unknown[] }).overrides[0]).toMatchObject({ rule: stepped })
})
