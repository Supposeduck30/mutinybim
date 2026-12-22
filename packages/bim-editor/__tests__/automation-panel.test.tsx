// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { executeCommand, withUpgradePolicy, type Command } from '@permitzip/bim-kernel'
import { controlsVersion, reviewRtu } from '@permitzip/bim-pack-mechanical'
import { AutomationPanel } from '../src/editor/ventilation/AutomationPanel'

installFirstPartyAddOns()
const model = createShowcaseDemoModel('automation-panel')
const props = () => ({
  model, error: null, canEdit: true, levelId: null, levelName: null, onClose: jest.fn(),
  onCommand: jest.fn(() => null), onOpenView: jest.fn(), onSelectSpace: jest.fn(), onOpenSpaces: jest.fn(),
})
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const tab = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const channel = () => screen.getByLabelText('ZCO2 channel')

it('locates linked records and opens only the selected unit’s drawings', () => {
  const p = props()
  render(<AutomationPanel {...p} />)
  expect(screen.getByText('6/6 assigned')).toBeVisible()
  expect(screen.getAllByText('2,000')).toHaveLength(2)
  expect(screen.getByText('0')).toBeVisible()
  fireEvent.click(screen.getByText(/^Served spaces/))
  expect(screen.getAllByText(/^Connected .* CFM$/)).toHaveLength(7)
  expect(screen.queryByText(/^Assumed .* CFM$/)).toBeNull()
  click('201 CONFERENCE')
  expect(p.onSelectSpace).toHaveBeenCalledWith('sp-201')
  click('ZTS-1')
  expect(p.onSelectSpace).toHaveBeenCalledWith('zts-1')
  click('Open RTU-1 Controls Schematic')
  expect(p.onOpenView).toHaveBeenCalledWith('view-bas-rtu')
  tab('Points')
  click('Open RTU-1 Control Points')
  expect(p.onOpenView).toHaveBeenCalledWith('view-bas-points')
  fireEvent.change(screen.getByLabelText('Supply unit'), { target: { value: screen.getByRole('option', { name: 'ERV-1' }).getAttribute('value') } })
  expect(screen.queryByText('Open RTU-1 Control Points')).toBeNull()
  expect(channel()).toBeDisabled()
  expect(p.onCommand).not.toHaveBeenCalled()
})

it('retains a refused assignment, submits a corrected one through the host and shows saved state', () => {
  let current = model
  const submit = jest.fn((command: Command) => {
    const result = executeCommand(current, command)
    if (!result.ok) return result.error.message
    current = result.model
    return null
  })
  const p = { ...props(), onCommand: submit }
  const { rerender } = render(<AutomationPanel {...p} initial="points" />)
  expect(channel()).toHaveValue('AI3')
  fireEvent.change(channel(), { target: { value: 'AI2' } })
  expect(screen.getByText('Download CSV')).toBeDisabled()
  expect(submit).not.toHaveBeenCalled()
  click('Save changes')
  expect(screen.getByRole('alert')).toHaveTextContent('already assigned')
  expect(channel()).toHaveValue('AI2')
  expect(current).toBe(model)
  fireEvent.change(channel(), { target: { value: 'ai4' } })
  click('Save changes')
  expect(submit.mock.calls[1]?.[0]).toEqual({
    type: 'mechanical.configure_rtu', equipmentId: 'rtu-1', controllerId: 'ddc-1', expectedVersion: controlsVersion(model.elements, 'rtu-1'), changes: { channels: { ZCO2: 'AI4' } },
  })
  rerender(<AutomationPanel {...p} model={current} initial="points" />)
  expect(screen.getByText('6/6 assigned')).toBeVisible()
  expect(channel()).toHaveValue('AI4')
  expect(screen.getByText('Download CSV')).toBeEnabled()
  expect(reviewRtu(current.elements, 'rtu-1')?.csv).toContain('"AI4"')
})

it('keeps editing disabled during a block while allowing offline tests without a write', () => {
  const p = props()
  render(<AutomationPanel {...p} canEdit={false} blockedReason="Read-only branch" initial="points" />)
  expect(screen.getByText('Read-only branch')).toBeVisible()
  expect(channel()).toBeDisabled()
  tab('System')
  expect(screen.getByLabelText('Controller network')).toBeDisabled()
  expect(screen.getByLabelText('Room sensor and control space')).toBeDisabled()
  tab('Sequence')
  expect(screen.getByText(/Independent proof|independent proof/)).toBeVisible()
  click('Check fan proof')
  expect(screen.getByText('inconclusive')).toBeVisible()
  const feedback = screen.getByLabelText(/Independent feedback/)
  fireEvent.change(feedback, { target: { value: 'off' } })
  expect(screen.getByText('pending')).toBeVisible()
  fireEvent.click(screen.getByRole('switch', { name: 'Proof delay elapsed' }))
  expect(screen.getByText('mismatch')).toBeVisible()
  fireEvent.change(feedback, { target: { value: 'on' } })
  expect(screen.getByText('pass')).toBeVisible()
  tab('BACnet')
  expect(screen.getByLabelText('BACnet device ID')).toBeDisabled()
  expect(screen.getByLabelText('ZCO2 instance')).toBeDisabled()
  expect(screen.getByText('BACnet CSV')).toBeEnabled()
  tab('Commissioning')
  expect(screen.getByLabelText('Checklist category')).toBeEnabled()
  expect(screen.getByLabelText('Witness')).toBeDisabled()
  expect(screen.getByLabelText('Field observation')).toBeDisabled()
  expect(screen.getByText('Save field check')).toBeDisabled()
  expect(p.onCommand).not.toHaveBeenCalled()
})

it('blocks a pending save when permission changes and keeps a discard path', () => {
  const p = props()
  const { rerender } = render(<AutomationPanel {...p} />)
  fireEvent.change(screen.getByLabelText('Controller network'), { target: { value: 'New bus' } })
  rerender(<AutomationPanel {...p} blockedReason="Edit grant expired" />)
  expect(screen.getByText('Save changes')).toBeDisabled()
  click('Discard')
  expect(screen.getByLabelText('Controller network')).toHaveValue('BAS-01')
  expect(p.onCommand).not.toHaveBeenCalled()
})

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

function editable() {
  let current = model
  const submit = jest.fn((command: Command) => {
    const saved = executeCommand(current, command)
    if (!saved.ok) return saved.error.message
    current = saved.model
    return null
  })
  const p = { ...props(), onCommand: submit }
  const ui = render(<AutomationPanel {...p} />)
  return {
    submit,
    show: () => ui.rerender(<AutomationPanel {...p} model={current} />),
    read: () => reviewRtu(current.elements, 'rtu-1')!,
  }
}

it('maps BACnet objects independently of physical I/O and validates every pending number', () => {
  const { submit, show, read } = editable()
  tab('BACnet')
  expect(screen.getByLabelText('BACnet device ID')).toHaveValue(1001)
  expect(screen.getByLabelText('ZCO2 instance')).toHaveValue(3)
  change('BACnet device ID', '4194303')
  expect(screen.getByText('Save changes')).toBeDisabled()
  change('BACnet device ID', '1200')
  change('ZCO2 instance', '1')
  expect(screen.getByText('BACnet CSV')).toBeDisabled()
  click('Save changes')
  expect(screen.getByRole('alert')).toHaveTextContent('already assigned')
  expect(read().bacnet.deviceId).toBe(1001)
  change('ZCO2 instance', '0')
  click('Save changes')
  show()
  expect(submit.mock.calls[1]?.[0]).toMatchObject({
    type: 'mechanical.configure_rtu', changes: { bacnet: { deviceId: 1200, instances: { ZCO2: 0 } } },
  })
  expect(read().bacnet.points.find(point => point.tag === 'ZCO2')).toMatchObject({ channel: 'AI3', instance: 0 })
  expect(screen.getByLabelText('ZCO2 instance')).toHaveValue(0)
  expect(screen.getByText('BACnet CSV')).toBeEnabled()
  expect(read().bacnet.csv).toContain('"1200"')
  expect(read().csv).not.toContain('"1200"')
})

it('keeps the selected simulation across alarms and trends, without recording field evidence', () => {
  const p = props()
  render(<AutomationPanel {...p} initial="proof" />)
  click('Expand automation')
  expect(screen.getByRole('dialog')).toBeVisible()
  tab('Scenarios')
  const scenario = screen.getByLabelText<HTMLSelectElement>('Offline scenario')
  expect(scenario.options.length).toBeGreaterThan(1)
  const selection = 'fan-failure'
  change('Offline scenario', selection)
  expect(screen.getByText('Step history')).toBeVisible()
  expect(screen.getByText('Offline result')).toBeVisible()
  tab('Alarms')
  expect(screen.getByLabelText('Offline scenario')).toHaveValue(selection)
  expect(screen.getByText('Event history')).toBeVisible()
  const events = screen.getByRole('list', { name: 'Simulated alarm events' })
  expect(events).toHaveTextContent(/30 s.*FAN-START.*active/)
  expect(events).toHaveTextContent(/35 s.*FAN-START.*normal/)
  tab('Trends')
  expect(screen.getByLabelText('Offline scenario')).toHaveValue(selection)
  change('Offline scenario', 'trends')
  change('Trend point', 'SAT')
  const samples = screen.getByRole('table', { name: 'Simulated readings for SAT' })
  expect(samples).toHaveTextContent(/10 s.*No reading/)
  expect(samples).toHaveTextContent(/600 s.*59/)
  expect(screen.getByText('Quality')).toBeVisible()
  tab('Commissioning')
  expect(screen.getByText('No field observations recorded.')).toBeVisible()
  expect(screen.getByLabelText('Observed result')).toHaveValue('')
  expect(p.onCommand).not.toHaveBeenCalled()
})

function enterObservation(result: 'pass' | 'fail', note: string) {
  change('Witness', 'Demo technician')
  change('Field test date', '2026-10-20')
  change('Observed result', result)
  change('Field observation', note)
}

it('retains field history across a failed observation, retest and later design edit', () => {
  const { show, read, submit } = editable()
  tab('Commissioning')
  const start = read()
  expect(screen.getByText('Save field check')).toBeDisabled()
  enterObservation('fail', '  ')
  expect(screen.getByText('Save field check')).toBeDisabled()
  change('Field observation', 'Synthetic failure')
  click('Save field check')
  show()
  expect(submit.mock.calls[0]?.[0]).toMatchObject({
    type: 'mechanical.record_rtu_test', expectedVersion: start.version, expectedBasis: start.basis,
    testId: start.operation.tests[0]!.id, result: 'fail', observation: 'Synthetic failure',
  })
  expect(read().commissioning[0]?.status).toBe('fail')
  enterObservation('pass', 'Synthetic correction')
  click('Save retest')
  show()
  expect(read().commissioning[0]?.status).toBe('pass')
  expect(screen.getByText('Synthetic correction')).toBeVisible()
  expect(screen.getByText('Synthetic failure')).toBeVisible()
  tab('Points')
  change('ZCO2 channel', 'AI4')
  click('Save changes')
  show()
  tab('Commissioning')
  expect(read().commissioning[0]?.status).toBe('retest')
  expect(screen.getAllByText('Earlier configuration')).toHaveLength(2)
})

it('blocks stale field drafts even when an airflow edit leaves the controller version alone', () => {
  const { submit, show, read } = editable()
  tab('Commissioning')
  enterObservation('fail', 'An earlier design')
  const before = read()
  expect(submit({ type: 'set_parameters', id: 'sd-1', scope: 'instance', values: { airflow: 500 } })).toBeNull()
  show()
  expect(read().version).toBe(before.version)
  expect(read().basis).not.toEqual(before.basis)
  expect(screen.getByText('Save field check')).toBeDisabled()
  expect(screen.getByText(/configuration changed/)).toBeVisible()
  click('Discard')
  expect(screen.getByLabelText('Field observation')).toHaveValue('')
  expect(submit).toHaveBeenCalledTimes(1)
})

it('groups every field check, records point checks and exports the saved log separately', async () => {
  const { show, read, submit } = editable()
  const start = read()
  tab('Commissioning')
  expect(screen.getByText('0/' + start.commissioning.length + ' passed')).toBeVisible()
  for (const group of ['Readiness', 'Functional', 'Turnover', 'Point check']) {
    change('Checklist category', group)
    const field = screen.getByLabelText<HTMLSelectElement>('Field checklist')
    const ids = start.commissioning.filter(t => t.category === group).map(t => t.id)
    expect(ids.length).toBeGreaterThan(0)
    expect(Array.from(field.options, option => option.value)).toEqual(ids)
  }
  change('Field checklist', 'point-ZCO2')
  expect(screen.getByText(/Trace AI3 to device 1001/)).toBeVisible()
  enterObservation('pass', 'Synthetic verification of AI3')
  expect(screen.getByText('Download field log')).toBeDisabled()
  expect(screen.getByLabelText('Checklist category')).toBeDisabled()
  click('Save field check')
  show()
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ type: 'mechanical.record_rtu_test', testId: 'point-ZCO2' })
  expect(screen.getByText('1/' + start.commissioning.length + ' passed')).toBeVisible()
  const { commissioningCsv, bacnet, csv } = read()
  expect(commissioningCsv).toContain('Synthetic verification of AI3')
  const files: string[] = []
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  const download = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    files.push(this.download)
  })
  const create = jest.fn((_blob: Blob) => 'blob:sample')
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })
  try {
    click('Download field log')
    tab('BACnet')
    click('BACnet CSV')
    tab('Points')
    click('Download CSV')
    expect(files).toEqual(['RTU-1-field-log.csv', 'RTU-1-bacnet.csv', 'RTU-1-points.csv'])
    const contents = await Promise.all(create.mock.calls.map(([blob]) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })))
    expect(contents).toEqual([commissioningCsv, bacnet.csv, csv])
  } finally {
    download.mockRestore()
    if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
    else Reflect.deleteProperty(URL, 'createObjectURL')
    if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
    else Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
})

it('creates a coordinated set as one undo step, then opens the new views', () => {
  const p = props()
  let current = model
  const onCommand = jest.fn((command: Command) => {
    // The isolated kernel defaults to a legacy peer. Simulate a host supporting these diagram kinds.
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command))
    if (!result.ok) throw new Error(result.error.message)
    current = result.model
    return null
  })
  const ui = render(<AutomationPanel {...p} onCommand={onCommand} />)
  click('BA-101 · Control flow')
  expect(p.onOpenView).toHaveBeenCalledWith('view-ba101')
  expect(screen.queryByText('Generate five sheets')).toBeNull()
  const number = screen.getByLabelText('Start at BA')
  fireEvent.change(number, { target: { value: '102' } })
  expect(screen.getByText(/conflicts with/)).toBeVisible()
  fireEvent.change(number, { target: { value: '201' } })
  click('Generate five sheets')
  expect(onCommand).toHaveBeenCalledTimes(1)
  expect(onCommand.mock.calls[0]?.[0]).toMatchObject({ type: 'batch_edits' })
  expect(current.elements['sheet-ba204']).toMatchObject({ kind: 'sheet', number: 'BA-204' })
  ui.rerender(<AutomationPanel {...p} model={current} onCommand={onCommand} />)
  click('BA-204 · BACnet and trends')
  expect(p.onOpenView).toHaveBeenCalledWith('view-ba204')
  fireEvent.change(number, { target: { value: '301' } })
  ui.rerender(<AutomationPanel {...p} canEdit={false} model={current} onCommand={onCommand} />)
  expect(screen.getByRole('button', { name: 'Generate five sheets' })).toBeDisabled()
})

it('stores independent proof and exhaust assignments with the unit', () => {
  const p = props()
  render(<AutomationPanel {...p} />)
  const method = screen.getByLabelText('Independent supply fan proof')
  expect(method).toHaveValue('differential-pressure')
  fireEvent.change(method, { target: { value: 'airflow-switch' } })
  fireEvent.change(screen.getByLabelText('Interlocked exhaust fan'), { target: { value: '' } })
  click('Save changes')
  expect(p.onCommand).toHaveBeenCalledWith(expect.objectContaining({
    changes: { fanProof: 'airflow-switch', exhaustId: '' },
  }), 'Update rooftop controls')
})
