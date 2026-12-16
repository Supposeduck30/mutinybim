/** @jest-environment jsdom */
import { createRef } from 'react'
import { render } from '@testing-library/react'
import { asElementId, type DrawingItem } from '@permitzip/bim-kernel'
import { SheetMarkupLayer, type LiveMarkupHandle } from '../src/editor/views-sheets/SheetMarkupLayer'

it('keeps a callout readable over a later crossing stroke and erases the label with its ink', () => {
  const base = { kind: 'drawing_item', shape: 'markup', ownerId: asElementId('sheet'), version: 1, authoredRev: {} } as const
  const ink = { color: '#dc2626', tool: 'marker', status: 'open', widthMm: 1.8 } as const
  const markups: DrawingItem[] = [
    { ...base, id: asElementId('callout'), points: [{ x: 60, y: 45 }, { x: 44, y: 45 }, { x: 20, y: 61 }],
      markup: { ...ink, markupKind: 'callout', note: 'Verify demand before release' } },
    { ...base, id: asElementId('cross'), points: [{ x: 50, y: 39 }, { x: 138, y: 39 }], markup: ink },
  ]
  const ref = createRef<LiveMarkupHandle>()
  const { container } = render(<SheetMarkupLayer paper={{ x: 210, y: 297 }} markups={markups} showMarkups showResolved={false} revision={1} liveRef={ref} />)
  const label = container.querySelector<SVGElement>('[data-markup-label="callout"]')!
  const leader = container.querySelector<SVGElement>('[data-markup-leader="callout"]')!
  expect(leader.getAttribute('pointer-events')).toBe('none')
  expect(leader.compareDocumentPosition(label)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  const stroke = container.querySelector<SVGElement>('[data-markup-id="callout"]')!
  const crossing = container.querySelector<SVGElement>('[data-markup-id="cross"]')!
  expect(crossing.compareDocumentPosition(label)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(label.querySelector('rect')?.getAttribute('fill')).toBe('white')
  ref.current!.hideErased('callout')
  expect(label.style.display).toBe('none')
  expect(leader.style.display).toBe('none')
  expect(stroke.style.display).toBe('none')
  expect(crossing.style.display).toBe('')
  ref.current!.clearErased()
  expect(leader.style.display).toBe('')
  expect(label.style.display).toBe('')
  expect(stroke.style.display).toBe('')
})
