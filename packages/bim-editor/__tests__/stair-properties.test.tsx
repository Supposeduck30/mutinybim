/** The stair panel states the flight as drawn, and never calls a stair code-compliant: only the checks can say that. */
import { render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'

it.each([
  ['given a 10 in. tread', { 'architecture.tread_depth_mm': 254 }, `0'-10"`, '6.7 ft', 'Drawn at the sizes it was given'],
  ['with no tread given', {}, `0'-11"`, '7.3 ft', 'Drawn with default treads'],
])('a U stair %s shows its drawn tread and first flight', (_, values, tread, span, words) => {
  installFirstPartyAddOns()
  const m = twoLevels('stair-panel')
  m.ok({ type: 'create_element', kind: 'architecture.stair', elementId: 's', levelId: 'L1', size: { widthMm: 1200 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 1500, y: 0 } },
    values: { 'architecture.stair_form': 'u_shape', 'architecture.risers': 24, 'architecture.flight1_risers': 9, ...values } })
  render(<ArchitectureProperties model={m.head} selectedIds={['s']} editBlocked={null} submit={() => null} notify={jest.fn()} />)
  const panel = screen.getByTestId('architecture-stair-properties')
  expect(panel).toHaveTextContent(`Tread depth${tread}`)
  expect(panel).toHaveTextContent(`Flight span${span}`)
  expect(panel).toHaveTextContent(words)
  expect(panel).not.toHaveTextContent('code-compliant')
})
