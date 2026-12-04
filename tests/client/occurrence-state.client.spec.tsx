import { describe, expect, it, vi } from 'vitest'
import type { PersistenceEnvironment } from '../../src/client/occurrence-storage.ts'
import { preflight } from '../../src/preflight.ts'
import { indexDocument } from '../../src/client/adapt.ts'
import {
  changePreference, createOccurrenceRepository, documentControls, occurrenceKey, reconcile,
  type Occurrence, type OccurrenceCoordinates, type DocumentFrame,
} from '../../src/client/occurrence-state.ts'

const coordinates = { namespace: 'profile:one', sessionId: 'viewed-parent', turn: 1, step: 1, bodyIndex: 0, offset: 0 }

function controls(...source: string[]) {
  const parsed = preflight(source.join('\n'))
  if (!parsed.ok) throw new Error(parsed.rejection.code + ': ' + parsed.rejection.message)
  return documentControls(indexDocument(parsed.document))
}

function editField(view: Occurrence, doc: ReturnType<typeof controls>, name: string, value: string | number | boolean) {
  return changePreference(view, doc, { type: 'field', name, value })
}

function fieldDocument({
  min = 0, max = 10, step = 1, initial = 2, first = 'blue', second = 'red', checked = false,
} = {}) {
  return controls(
    'root = Tabs([{ label: "Fields", children: [rate, color, remember] }, { label: "Overview", children: [overview] }], 1)',
    'overview = Metric("Overview", "10", "", "", "neutral", { slider: rate })',
    'rate = Slider("rate", "Rate", ' + [min, max, step, initial].join(',') + ')',
    'color = Select("color", "Color", [{ value: "' + first + '", label: "First" }, { value: "' + second + '", label: "Second" }], "' + first + '")',
    'remember = Checkbox("remember", "Remember", ' + String(checked) + ')',
  )
}

function sliderFrame(label = 'Rate'): DocumentFrame {
  const source = 'root = Slider("rate", "' + label + '", 0, 10, 1, 2)'
  const parsed = preflight(source)
  if (!parsed.ok) throw new Error(parsed.rejection.code)
  return { source, validatedDocument: parsed.document, docControls: documentControls(indexDocument(parsed.document)) }
}

describe('B05B occurrence identity', () => {
  it.each([
    { namespace: 'profile:two' }, { sessionId: 'viewed-fork' }, { turn: 2 }, { step: 2 }, { bodyIndex: 1 }, { offset: 8 },
  ])('isolates %j in one repository', (variant) => {
    const repo = createOccurrenceRepository()
    const { getSnapshot } = repo.hooks.occurrences
    const original = occurrenceKey(coordinates)!
    const other = occurrenceKey({ ...coordinates, ...variant })!
    const frame = sliderFrame()
    repo.commit(original, frame)
    repo.edit(original, frame, { type: 'field', name: 'rate', value: 8 })
    repo.commit(other, frame)
    expect(getSnapshot().get(original)?.view.fields.get('rate')?.value).toBe(8)
    expect(getSnapshot().get(other)?.view.fields.get('rate')?.value).toBe(2)
  })

  it.each(['namespace', 'sessionId', 'turn', 'step', 'bodyIndex', 'offset'] satisfies (keyof OccurrenceCoordinates)[])(
    'requires %s for shared state', (key) => {
      expect(occurrenceKey({ ...coordinates, [key]: undefined })).toBeUndefined()
    },
  )
})

describe('B05B field reconciliation', () => {
  it('holds compatible values across new defaults, option ordering, labels, and hidden pages', () => {
    const doc = fieldDocument()
    let edited = reconcile(undefined, doc)
    edited = editField(edited, doc, 'rate', 8)
    edited = editField(edited, doc, 'color', 'red')
    edited = editField(edited, doc, 'remember', true)
    const next = reconcile(edited, fieldDocument({ step: 2, initial: 4, first: 'red', second: 'blue' }))
    expect(next).toBe(edited)
    expect(next.fields.get('rate')?.value).toBe(8)
    expect(next.fields.get('color')?.value).toBe('red')
    expect(next.fields.get('remember')?.value).toBe(true)
  })

  it.each([
    { min: 1, step: 2, initial: 3, max: 10 },
    { min: 0, step: 1, initial: 3, max: 7 },
  ])('restores the Slider default when bounds or the min-anchored grid invalidate its value', (variant) => {
    const doc = fieldDocument()
    const edited = editField(reconcile(undefined, doc), doc, 'rate', 8)
    const next = reconcile(edited, fieldDocument(variant))
    expect(next.fields.get('rate')?.value).toBe(3)
    expect(next.reset).toBe(true)
  })

  it('uses the new Select default when its chosen value disappears', () => {
    const doc = fieldDocument()
    const edited = editField(reconcile(undefined, doc), doc, 'color', 'red')
    const next = reconcile(edited, fieldDocument({ first: 'green', second: 'blue' }))
    expect(next.fields.get('color')?.value).toBe('green')
    expect(next.reset).toBe(true)
  })

  it('resets a field on type change, and after a committed removal even while its declaration remains', () => {
    const doc = fieldDocument()
    const edited = editField(reconcile(undefined, doc), doc, 'rate', 8)
    const replaced = reconcile(edited, controls('root = Checkbox("rate", "Rate", true)'))
    expect(replaced.fields.get('rate')).toEqual({ kind: 'Checkbox', value: true })
    expect(replaced.reset).toBe(true)
    const removed = reconcile(edited, controls('root = Text("No controls")', 'rate = Slider("rate", "Rate", 0, 10, 1, 2)'))
    expect(removed.fields.has('rate')).toBe(false)
    const restored = reconcile(removed, doc)
    expect(restored.fields.get('rate')?.value).toBe(2)
    expect(restored.reset).toBe(true)
  })
})

describe('B05B view preferences', () => {
  function viewDocument({
    label = 'Details', children = 'table', columns = '["Item", "Count"]', types = '["text", "number"]',
    rows = '[["pear","3"],["apple","4"]]', sortable = true, filterable = true,
  } = {}) {
    return controls(
      'root = Tabs([{ label: "Start", children: [] }, { label: "' + label + '", children: [' + children + '] }], 0)',
      'table = DataTable(' + [columns, rows, '"Inventory"', '{ sortable: ' + sortable + ', filterable: ' + filterable + ', types: ' + types + ' }'].join(', ') + ')',
      'note = Text("Note")',
    )
  }

  function changedView(doc: ReturnType<typeof viewDocument>) {
    const tab = doc.tabs.keys().next().value!
    const table = doc.tables.keys().next().value!
    let view = changePreference(reconcile(undefined, doc), doc, { type: 'tab', id: tab, selected: 1 })
    view = changePreference(view, doc, { type: 'sort', id: table, sort: { column: 1, direction: 'desc' } })
    view = changePreference(view, doc, { type: 'filter', id: table, filter: 'pea' })
    return { view, tab, table }
  }

  it('keeps sorting, filtering and selection when rows change', () => {
    const doc = viewDocument()
    const { view } = changedView(doc)
    expect(reconcile(view, viewDocument({ rows: '[["peach","11"]]' }))).toBe(view)
  })

  it.each([{ label: 'Changed' }, { children: 'table, note' }])('resets a selected tab when its page structure changes', (variant) => {
    const doc = viewDocument()
    const { view, tab } = changedView(doc)
    expect(reconcile(view, viewDocument(variant)).tabs.get(tab)?.selected).toBe(0)
  })

  it.each([
    { columns: '["Item", "Total"]' }, { columns: '["Count", "Item"]' }, { types: '["text", "text"]' }, { sortable: false },
  ])('clears sorting on a changed schema or disabled sort, retaining enabled filtering', (variant) => {
    const doc = viewDocument()
    const { view, table } = changedView(doc)
    const next = reconcile(view, viewDocument(variant))
    expect(next.tables.get(table)).toMatchObject({ sort: null, filter: 'pea' })
  })

  it('clears a disabled filter without clearing sort', () => {
    const doc = viewDocument()
    const { view, table } = changedView(doc)
    expect(reconcile(view, viewDocument({ filterable: false })).tables.get(table)).toMatchObject({
      filter: '', sort: { column: 1, direction: 'desc' },
    })
  })
})

describe('B05B repository subscription lifecycle', () => {
  it('publishes to both readers, retains values after unsubscription and clears at dispose', () => {
    const repo = createOccurrenceRepository()
    const source = repo.hooks.occurrences
    const key = occurrenceKey(coordinates)!
    const frame = sliderFrame()
    const left = vi.fn(() => source.getSnapshot().get(key))
    const right = vi.fn(() => source.getSnapshot().get(key))
    const stopLeft = source.subscribe(left)
    const stopRight = source.subscribe(right)
    repo.commit(key, frame)
    const snapshot = source.getSnapshot().get(key)
    expect(left).toHaveReturnedWith(snapshot)
    expect(right).toHaveReturnedWith(snapshot)
    stopLeft()
    repo.edit(key, frame, { type: 'field', name: 'rate', value: 9 })
    expect(left).toHaveBeenCalledTimes(1)
    expect(right).toHaveBeenCalledTimes(2)
    expect(source.getSnapshot().get(key)?.view.fields.get('rate')?.value).toBe(9)
    repo.dispose()
    expect(right).toHaveBeenCalledTimes(2)
    stopRight()
    expect(source.getSnapshot().size).toBe(0)
    repo.edit(key, frame, { type: 'field', name: 'rate', value: 9 })
    expect(source.getSnapshot().size).toBe(0)
    const next = createOccurrenceRepository()
    next.commit(key, frame)
    expect(next.hooks.occurrences.getSnapshot().get(key)?.view.fields.get('rate')?.value).toBe(2)
  })
})

describe('B05C committed fence', () => {
  it('pairs source, document and controls with the latest accepted edits on every revision', () => {
    const repo = createOccurrenceRepository()
    const key = occurrenceKey(coordinates)!
    const oldFrame = sliderFrame()
    const candidate = sliderFrame('New label')
    const snapshot = () => repo.hooks.occurrences.getSnapshot().get(key)
    repo.commit(key, oldFrame)
    repo.edit(key, candidate, { type: 'field', name: 'rate', value: 7 })
    expect(snapshot()).toMatchObject({ frame: oldFrame, revision: 1 })
    repo.edit(key, oldFrame, { type: 'field', name: 'rate', value: 3 })
    repo.commit(key, candidate)
    expect(snapshot()).toMatchObject({ frame: candidate, revision: 2 })
    expect(snapshot()?.view.fields.get('rate')?.value).toBe(3)
    repo.edit(key, oldFrame, { type: 'field', name: 'rate', value: 7 })
    expect(snapshot()?.view.fields.get('rate')?.value).toBe(3)
    repo.edit(key, candidate, { type: 'field', name: 'rate', value: 4 })
    expect(snapshot()?.view.fields.get('rate')?.value).toBe(4)
  })
})


it('B05DF drops invalid cached sort without resetting valid filtering', () => {
  const doc = controls('root = DataTable(["A","B"],[["a","b"]],"T",{sortable:true,filterable:true})')
  const original = reconcile(undefined, doc)
  const table = original.tables.get('root')!
  for (const column of [0, 1, 99]) {
    const previous: Occurrence = { ...original, tables: new Map([
      ['root', { ...table, filter: 'a', sort: { column, direction: 'asc' } }],
    ]) }
    expect(reconcile(previous, doc).tables.get('root')).toMatchObject({
      filter: 'a', sort: column < 2 ? { column, direction: 'asc' } : null,
    })
  }
})


it('B05DF skips an oversized cold record while retaining an older eligible record', async () => {
  const environment: PersistenceEnvironment = {
    now: () => 1, token: () => 'not-used',
    readMarker: () => { throw new Error('storage is unavailable') },
    placeMarker() {}, removeMarker() {},
    open: async () => { throw new Error('not used') },
    listen: () => { throw new Error('not used') },
    page: () => () => {},
    hash: async () => 'a'.repeat(64),
  }
  const repo = createOccurrenceRepository({
    namespace: coordinates.namespace,
    policy: { maxBytes: 65_536, maxEntries: 2, ttlDays: 30, persistenceTimeoutMs: 3000 },
    environment,
  })
  const older = occurrenceKey(coordinates)!
  const newer = occurrenceKey({ ...coordinates, bodyIndex: 1 })!
  const releaseOlder = repo.attach(older)
  repo.commit(older, sliderFrame())
  releaseOlder()
  const releaseNewer = repo.attach(newer)
  const tableSource = 'root = DataTable(["A"],[["x"]],"T",{filterable:true})'
  const parsed = preflight(tableSource)
  if (!parsed.ok) throw new Error(parsed.rejection.code)
  const next = { source: tableSource, validatedDocument: parsed.document,
    docControls: documentControls(indexDocument(parsed.document)) }
  repo.commit(newer, next)
  repo.edit(newer, next, { type: 'filter', id: 'root', filter: '界'.repeat(23_000) })
  expect(repo.hooks.occurrences.getSnapshot().has(newer)).toBe(true)
  releaseNewer()
  expect([...repo.hooks.occurrences.getSnapshot().keys()]).toEqual([older])
  await repo.dispose()
})
