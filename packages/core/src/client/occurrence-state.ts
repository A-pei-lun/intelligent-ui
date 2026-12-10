/** In-memory interaction state for one enabled Intelligent UI client fiber. */
import { createSnapshotStore, type ObservableSnapshot } from './snapshot-store.ts'
import { PROTOCOL_VERSION } from '../spec/index.ts'
import type { ValidatedDocument, ValidatedValue } from '../preflight.ts'
import {
  readBoolean, readNumber, readObjectList, readProperty, readReferences, readTabItems, readTableOptions, readText, readTextList,
  type DocumentIndex,
} from './adapt.ts'

/** Coordinates supplied by the page, the viewed Session and its Markdown owner. */
export interface OccurrenceCoordinates {
  namespace?: string | undefined
  sessionId?: string | undefined
  turn?: number | undefined
  step?: number | undefined
  bodyIndex?: number | undefined
  offset?: number | undefined
}

import type { PersistencePolicy } from '../runtime-config.ts'
import { coldCost, restoredView, retainByBudget, savedOccurrence, STATE_VERSION, surfaceStorageKey } from './occurrence-persistence.ts'
import type { OccurrenceChannel, OccurrenceStorage, PersistenceEnvironment, PersistenceStatus } from './occurrence-storage.ts'

/**
 * Encode the document, viewed Session, and Markdown occurrence coordinates.
 * @param coordinates - Values supplied by the slot and the Host document.
 * @returns The occurrence key, or undefined when the mount has no complete identity.
 */
export function occurrenceKey(coordinates: OccurrenceCoordinates): string | undefined {
  const { namespace, sessionId, turn, step, bodyIndex, offset } = coordinates
  if (!namespace || !sessionId || turn === undefined || step === undefined || bodyIndex === undefined || offset === undefined) {
    return undefined
  }
  return JSON.stringify([namespace, sessionId, turn, step, bodyIndex, offset, PROTOCOL_VERSION, STATE_VERSION])
}

/** Serialized primitive value of a local control. */
export type ControlValue = string | number | boolean
type FieldSpec =
  | { kind: 'Slider'; initial: number; min: number; max: number; step: number }
  | { kind: 'Select'; initial: string; options: readonly string[] }
  | { kind: 'Checkbox'; initial: boolean }
type TabSpec = { initial: number; pages: readonly string[] }
type TableSpec = { columns: string; columnCount: number; sortable: boolean; filterable: boolean }
/** Control and preference definitions in one validated document. */
export interface DocumentControls {
  fields: ReadonlyMap<string, FieldSpec>
  tabs: ReadonlyMap<string, TabSpec>
  tables: ReadonlyMap<string, TableSpec>
}

/**
 * Identify one rendered reference among its siblings, including duplicates.
 * @param parent - The parent statement occurrence path.
 * @param id - The referenced statement identifier.
 * @param position - The reference's index within its parent's child list.
 * @returns The child statement occurrence path.
 */
export function childPath(parent: string, id: string, position: number): string {
  return parent + '/' + position + ':' + id
}

/**
 * Identify a tab page's separate child list.
 * @param parent - The Tabs occurrence path.
 * @param position - The page index.
 * @returns The path prefix for that page's children.
 */
export function tabPagePath(parent: string, position: number): string {
  return parent + '/tab:' + position
}

function requireOccurrenceValue<T>(value: T | undefined, description: string): T {
  if (value === undefined) throw new Error('Missing occurrence ' + description)
  return value
}

/**
 * Collect fields and view preferences reachable from the validated root.
 * @param index - One preflight-validated document.
 * @returns Field rules and view preferences, including those in inactive pages and Bind references.
 */
export function documentControls(index: DocumentIndex): DocumentControls {
  const fields = new Map<string, FieldSpec>()
  const tabs = new Map<string, TabSpec>()
  const tables = new Map<string, TableSpec>()
  const visited = new Set<string>()
  function visitValue(value: ValidatedValue): void {
    switch (value.kind) {
      case 'reference': visit(value.id); break
      case 'array': value.items.forEach(visitValue); break
      case 'object': value.entries.forEach(([, item]) => visitValue(item)); break
      case 'member': visitValue(value.base); break
    }
  }
  function visit(id: string): void {
    if (visited.has(id)) return
    visited.add(id)
    const statement = requireOccurrenceValue(index.get(id), 'statement ' + id)
    const { args, component } = statement
    switch (component) {
      case 'Slider':
        fields.set(requireOccurrenceValue(readText(args[0]), 'Slider name'), {
          kind: component,
          min: requireOccurrenceValue(readNumber(args[2]), 'Slider min'),
          max: requireOccurrenceValue(readNumber(args[3]), 'Slider max'),
          step: requireOccurrenceValue(readNumber(args[4]), 'Slider step'),
          initial: requireOccurrenceValue(readNumber(args[5]), 'Slider initial value'),
        })
        break
      case 'Select': {
        const options = readObjectList(args[2]).map(item => requireOccurrenceValue(readText(readProperty(item, 'value')), 'Select option'))
        fields.set(requireOccurrenceValue(readText(args[0]), 'Select name'), {
          kind: component,
          initial: readText(args[3]) ?? requireOccurrenceValue(options[0], 'Select first option'),
          options,
        })
        break
      }
      case 'Checkbox':
        fields.set(requireOccurrenceValue(readText(args[0]), 'Checkbox name'), { kind: component, initial: readBoolean(args[2]) ?? false })
        break
    }
    args.forEach(visitValue)
  }

  function visitChildren(path: string, ids: readonly string[]): void {
    ids.forEach((id, position) => visitView(id, childPath(path, id, position)))
  }
  function visitView(id: string, path: string): void {
    const { args, component } = requireOccurrenceValue(index.get(id), 'statement ' + id)
    switch (component) {
      case 'Surface': visitChildren(path, readReferences(args[2])); break
      case 'Section': visitChildren(path, readReferences(args[1])); break
      case 'Stack':
      case 'Grid': visitChildren(path, readReferences(args[0])); break
      case 'Tabs': {
        const items = readTabItems(args[0])
        tabs.set(path, { initial: readNumber(args[1]) ?? 0, pages: items.map(item => JSON.stringify([item.label, item.children])) })
        items.forEach((item, position) => visitChildren(tabPagePath(path, position), item.children))
        break
      }
      case 'DataTable': {
        const names = readTextList(args[0])
        const { sortable, filterable, types } = readTableOptions(args[3])
        const columns = names.map((name, position) => [name, types?.[position] ?? 'text'])
        tables.set(path, { columns: JSON.stringify(columns), columnCount: columns.length, sortable, filterable })
        break
      }
    }
  }
  visit('root')
  visitView('root', 'root')
  return { fields, tabs, tables }
}

interface Field { kind: FieldSpec['kind']; value: ControlValue }
interface Tab { selected: number; page: string | undefined }
/** Active sort direction and column position. */
export interface TableSort { column: number; direction: 'asc' | 'desc' }
interface Table { columns: string; sort: TableSort | null; filter: string }

/** A committed occurrence contains only primitives and local view preferences. */
export interface Occurrence {
  fields: ReadonlyMap<string, Field>
  tabs: ReadonlyMap<string, Tab>
  tables: ReadonlyMap<string, Table>
  removed: ReadonlySet<string>
  reset: boolean
}

function compatible(spec: FieldSpec, value: ControlValue): boolean {
  if (spec.kind === 'Select') return typeof value === 'string' && spec.options.includes(value)
  if (spec.kind === 'Checkbox') return typeof value === 'boolean'
  if (typeof value !== 'number' || value < spec.min || value > spec.max) return false
  const tick = (value - spec.min) / spec.step
  return Math.abs(tick - Math.round(tick)) <= 1e-9 * Math.max(1, Math.abs(tick))
}

/**
 * Project a validated document without mutating committed state.
 * @param previous - The last committed occurrence, if any.
 * @param doc - The reachable controls and view preferences.
 * @param initialValue - Optional adapter for a directly rendered fence.
 * @returns The compatible view and any field reset notice.
 */
export function reconcile(
  previous: Occurrence | undefined,
  doc: DocumentControls,
  initialValue?: (name: string) => ControlValue | undefined,
): Occurrence {
  const fields = new Map<string, Field>()
  const tabs = new Map<string, Tab>()
  const tables = new Map<string, Table>()
  const removed = new Set(previous?.removed)
  let reset = false
  for (const name of previous?.fields.keys() ?? []) {
    if (!doc.fields.has(name)) removed.add(name)
  }
  for (const [name, spec] of doc.fields) {
    const prior = previous?.fields.get(name)
    if (prior?.kind === spec.kind && compatible(spec, prior.value)) fields.set(name, prior)
    else {
      const reappeared = removed.delete(name)
      const restored = !previous ? initialValue?.(name) : undefined
      fields.set(name, { kind: spec.kind, value: restored !== undefined && compatible(spec, restored) ? restored : spec.initial })
      reset ||= prior !== undefined || reappeared
    }
  }
  for (const [id, spec] of doc.tabs) {
    const prior = previous?.tabs.get(id)
    tabs.set(id, prior && spec.pages[prior.selected] === prior.page ? prior : { selected: spec.initial, page: spec.pages[spec.initial] })
  }
  for (const [id, spec] of doc.tables) {
    const prior = previous?.tables.get(id)
    const priorSort = prior?.sort
    const sort = spec.sortable && prior?.columns === spec.columns && priorSort
      && priorSort.column >= 0 && priorSort.column < spec.columnCount ? priorSort : null
    const filter = spec.filterable ? prior?.filter ?? '' : ''
    tables.set(
      id,
      prior?.columns === spec.columns && prior.sort === sort && prior.filter === filter ? prior : { columns: spec.columns, sort, filter },
    )
  }
  function unchanged<T>(old: ReadonlyMap<string, T>, next: ReadonlyMap<string, T>): boolean {
    return old.size === next.size && [...next].every(([id, item]) => old.get(id) === item)
  }
  if (previous && unchanged(previous.fields, fields) && unchanged(previous.tabs, tabs) && unchanged(previous.tables, tables)) {
    return previous
  }
  return { fields, tabs, tables, removed, reset }
}

/** A local field, tab or table gesture. */
export type PreferenceEdit =
  | { type: 'field'; name: string; value: ControlValue }
  | { type: 'tab'; id: string; selected: number }
  | { type: 'sort'; id: string; sort: TableSort | null }
  | { type: 'filter'; id: string; filter: string }

/**
 * Apply one local gesture to the current validated document.
 * @param current - State projected against the same document.
 * @param doc - The controls and preference definitions displayed by the fence.
 * @param edit - The user gesture.
 * @returns The edited state.
 */
export function changePreference(current: Occurrence, doc: DocumentControls, edit: PreferenceEdit): Occurrence {
  if (edit.type === 'field') {
    const field = requireOccurrenceValue(current.fields.get(edit.name), 'field ' + edit.name)
    return { ...current, reset: false, fields: new Map(current.fields).set(edit.name, { ...field, value: edit.value }) }
  }
  if (edit.type === 'tab') {
    const { pages } = requireOccurrenceValue(doc.tabs.get(edit.id), 'tab ' + edit.id)
    const tab = { selected: edit.selected, page: pages[edit.selected] }
    return { ...current, reset: false, tabs: new Map(current.tabs).set(edit.id, tab) }
  }
  const table = requireOccurrenceValue(current.tables.get(edit.id), 'table ' + edit.id)
  const next = edit.type === 'sort' ? { ...table, sort: edit.sort } : { ...table, filter: edit.filter }
  return { ...current, reset: false, tables: new Map(current.tables).set(edit.id, next) }
}

/** A verified source, document and its control rules. */
export interface DocumentFrame {
  readonly source: string
  readonly validatedDocument: ValidatedDocument
  readonly docControls: DocumentControls
}

/** The record written only after the displayed candidate commits. */
export interface CommittedFence {
  readonly frame: DocumentFrame
  readonly view: Occurrence
  readonly revision: number
}

/**
 * Pair a newly displayed frame with the most recent compatible values.
 * @param prior - Current accepted record, if available.
 * @param frame - Successfully displayed document.
 * @param read - Optional direct-render adapter for first values.
 * @returns The accepted record.
 */
export function acceptFrame(
  prior: CommittedFence | undefined, frame: DocumentFrame, read?: (name: string) => ControlValue | undefined,
): CommittedFence {
  if (prior?.frame === frame) return prior
  return { frame, revision: (prior?.revision ?? 0) + 1, view: reconcile(prior?.view, frame.docControls, read) }
}

/**
 * Apply a gesture to its accepted frame.
 * @param prior - Current accepted record.
 * @param frame - The frame associated with the gesture.
 * @param change - The local gesture.
 * @returns The updated or unchanged accepted record.
 */
export function editFrame(prior: CommittedFence, frame: DocumentFrame, change: PreferenceEdit): CommittedFence {
  if (prior.frame !== frame) return prior
  return { ...prior, view: changePreference(prior.view, frame.docControls, change) }
}

export interface OccurrenceRepository {
  hooks: {
    occurrences: ObservableSnapshot<ReadonlyMap<string, CommittedFence>>
    persistence: ObservableSnapshot<PersistenceStatus>
  }
  attach(key: string): () => void
  commit(key: string, frame: DocumentFrame): void
  edit(key: string, frame: DocumentFrame, change: PreferenceEdit): void
  settle(key: string, frame: DocumentFrame, sessionId?: string): () => void
  clear(): Promise<void>
  dispose(): Promise<void>
}

interface Lease {
  frame: DocumentFrame
  epoch: number | undefined
  editSequence: number
  digest?: string
  surface?: { sessionId: string; id: string }
  storageKey?: string
  hydration?: AbortController
}

interface EntryLife {
  pins: number
  used: number
  saved: number
  editSequence: number
  durableGeneration: number
  openingView?: Occurrence | undefined
  pendingEditSequence?: number | undefined
  acknowledged?: { frame: DocumentFrame; epoch: number; sequence: number } | undefined
  hydrated?: { frame: DocumentFrame; epoch: number } | undefined
  lease?: Lease | undefined
}

type StorageMutation = Parameters<OccurrenceStorage['write']>[1]

interface WriteIntent {
  lease: Lease
  mutation: { type: 'put' } | Exclude<StorageMutation, { type: 'put' }>
}

export interface PersistenceOptions {
  namespace: string
  markerPrefix?: string
  policy: PersistencePolicy
  environment: PersistenceEnvironment
}

/**
 * Own the document's committed views, cold cache and durable operation leases.
 * @param options - Public limits and the page's external storage capabilities.
 * @returns The injectable hooks, actions and lifetime owner.
 */
export function createOccurrenceRepository(options?: PersistenceOptions): OccurrenceRepository {
  const store = createSnapshotStore<{ records: ReadonlyMap<string, CommittedFence>; status: PersistenceStatus }>({
    records: new Map(), status: options ? 'opening' : 'unavailable',
  })
  const subscriptions = new Set<() => void>()
  const life = new Map<string, EntryLife>()
  const queued = new Map<string, WriteIntent>()
  let inFlight: { controller: AbortController; lease: Lease; ended: Promise<void> } | undefined
  let uncertainWrites = false
  let clearing: Promise<void> | undefined
  let io = new AbortController()
  let terminal: 'retired' | 'hidden' | undefined
  let failed = false
  let epoch: number | undefined
  let db: OccurrenceStorage | undefined
  let opening: { connection: OccurrenceStorage | undefined } | undefined
  let channel: OccurrenceChannel | undefined
  let marker: string | undefined
  let retryMarker: string | null = null
  const markerKey = (options?.markerPrefix ?? 'dsh.intelligent-ui.control.v1:') + (options?.namespace ?? '')
  let removePage = () => {}
  let clock = 0
  const now = () => clock = Math.max(clock, options?.environment.now() ?? Date.now())

  function status(value: PersistenceStatus): void {
    const state = store.getSnapshot()
    if (state.status !== value) store.set({ ...state, status: value })
  }

  function subscribe(listener: () => void): () => void {
    if (terminal === 'retired') return () => {}
    const unsubscribe = store.subscribe(listener)
    subscriptions.add(unsubscribe)
    return () => {
      if (subscriptions.delete(unsubscribe)) unsubscribe()
    }
  }

  function setRecords(records: ReadonlyMap<string, CommittedFence>): void {
    store.set({ ...store.getSnapshot(), records })
  }

  function lifetime(key: string): EntryLife {
    let entry = life.get(key)
    if (!entry) {
      entry = { pins: 0, used: now(), saved: now(), editSequence: 0, durableGeneration: 0 }
      life.set(key, entry)
    }
    return entry
  }

  function trim(): void {
    if (!options) return
    const old = store.getSnapshot().records
    const cold = [...life].flatMap(([key, entry]) => {
      const record = old.get(key)
      return !entry.pins && !entry.lease && !queued.has(key) && record
        ? [{ key, used: entry.used, saved: entry.saved, bytes: coldCost(key, record) }] : []
    })
    const keep = retainByBudget(cold, options.policy, 2)
    const records = new Map(old)
    for (const row of cold) {
      if (keep.has(row.key)) continue
      records.delete(row.key)
      life.delete(row.key)
    }
    if (records.size !== old.size) setRecords(records)
  }

  function revoke(key: string, entry: EntryLife): void {
    entry.lease?.hydration?.abort()
    if (inFlight && inFlight.lease === entry.lease) inFlight.controller.abort()
    entry.lease = undefined
    queued.delete(key)
  }

  function closeOpening(candidate: NonNullable<typeof opening>): void {
    const connection = candidate.connection
    candidate.connection = undefined
    connection?.close()
  }

  function stopOperations(keepFrames = false): void {
    const candidate = opening
    opening = undefined
    io.abort()
    io = new AbortController()
    if (candidate) closeOpening(candidate)
    inFlight?.controller.abort()
    for (const [key, entry] of life) {
      const frame = entry.lease?.frame
      entry.openingView = undefined
      revoke(key, entry)
      if (keepFrames && frame && entry.pins) entry.lease = { frame, epoch: undefined, editSequence: entry.editSequence }
    }
    queued.clear()
  }

  function recordEpoch(lease: Lease | undefined, current: number | undefined): EntryLife['hydrated'] {
    return lease && current !== undefined ? { frame: lease.frame, epoch: current } : undefined
  }

  function resetViews(preserveOpeningEdits = false): void {
    const records = new Map<string, CommittedFence>()
    for (const [key, record] of store.getSnapshot().records) {
      const entry = life.get(key)
      if (entry?.pins) {
        const edited = preserveOpeningEdits ? entry.openingView : undefined
        entry.durableGeneration++
        entry.acknowledged = undefined
        entry.hydrated = recordEpoch(entry.lease, epoch)
        entry.editSequence++
        entry.pendingEditSequence = edited ? entry.editSequence : undefined
        records.set(key, { ...record, view: edited ?? reconcile(undefined, record.frame.docControls) })
      } else {
        life.delete(key)
      }
    }
    setRecords(records)
  }

  function quarantine(value: PersistenceStatus): void {
    failed = true
    stopOperations(true)
    db?.close()
    db = undefined
    status(value)
  }

  function claim(expected: string | null): void {
    const env = requireOccurrenceValue(options, 'persistence options').environment
    if (env.readMarker(markerKey) !== expected) throw new Error('Persistence marker changed')
    const value = JSON.stringify({ version: 1, owner: env.token(), state: 'reserved' })
    env.placeMarker(markerKey, value)
    if (env.readMarker(markerKey) !== value) throw new Error('Persistence marker unavailable')
    marker = value
    retryMarker = value
  }

  function release(): void {
    if (!marker) return
    const env = requireOccurrenceValue(options, 'persistence options').environment
    if (env.readMarker(markerKey) !== marker) throw new Error('Persistence marker changed')
    env.removeMarker(markerKey)
    if (env.readMarker(markerKey) !== null) throw new Error('Persistence marker was not removed')
    marker = undefined
    retryMarker = null
  }

  async function checkBroadcast(): Promise<void> {
    const connection = db
    const lease = io
    if (!connection || epoch === undefined || terminal || failed || store.getSnapshot().status === 'clearing') return
    const result = await connection.epoch(lease.signal)
    if (lease !== io || terminal || failed) return
    if (result.kind !== 'ok') { quarantine('unavailable'); return }
    if (result.value !== epoch) {
      onStale(result.value)
    }
  }

  async function activate(): Promise<void> {
    if (!options) return
    const env = options.environment
    const activation = io
    const candidate: NonNullable<typeof opening> = { connection: undefined }
    opening = candidate
    const currentActivation = () => opening === candidate && io === activation && !terminal && !failed
    try {
      retryMarker = env.readMarker(markerKey)
      if (retryMarker !== null) { quarantine('blocked'); return }
      claim(null)
      const claimed = marker
      channel ??= env.listen(options.namespace, () => { void checkBroadcast() })
      status('opening')
      if (!currentActivation()) return
      const current = await env.open(activation.signal)
      if (!currentActivation()) { current.close(); return }
      candidate.connection = current
      const result = await current.epoch(activation.signal)
      if (!currentActivation()) return
      if (result.kind !== 'ok' || env.readMarker(markerKey) !== claimed) {
        quarantine('unavailable')
        return
      }
      const previousEpoch = epoch
      epoch = result.value
      if (previousEpoch !== undefined && previousEpoch !== result.value) resetViews(true)
      if (!currentActivation()) return
      for (const entry of life.values()) entry.openingView = undefined
      candidate.connection = undefined
      opening = undefined
      db = current
      status('ready')
      if (io === activation && db === current) resumeSettled(true)
    } catch (_error) {
      if (currentActivation()) quarantine('unavailable')
    } finally {
      closeOpening(candidate)
    }
  }

  function leaseCurrent(key: string, lease: Lease): boolean {
    return !terminal && !failed && life.get(key)?.lease === lease
  }

  function onStale(newEpoch: number): void {
    stopOperations(true)
    epoch = newEpoch
    resetViews()
    resumeSettled(false)
  }

  function resumeSettled(load: boolean): void {
    for (const [key, entry] of life) {
      const lease = entry.lease
      if (!lease) continue
      lease.epoch = epoch
      lease.editSequence = entry.editSequence
      if (load || entry.pendingEditSequence !== undefined) void hydrate(key, lease)
    }
  }

  async function hydrate(key: string, lease: Lease): Promise<void> {
    if (!options || !db || epoch === undefined || lease.hydration || !leaseCurrent(key, lease) || store.getSnapshot().status === 'clearing') return
    const controller = new AbortController()
    lease.hydration = controller
    const connection = db
    const selectedEpoch = epoch
    try {
      const digest = await options.environment.hash(lease.frame.source)
      if (!leaseCurrent(key, lease) || controller.signal.aborted || epoch !== selectedEpoch) return
      const storageKey = lease.surface
        ? surfaceStorageKey(options.namespace, lease.surface.sessionId, lease.surface.id, digest)
        : key
      if (storageKey === undefined) return
      lease.digest = digest
      lease.storageKey = storageKey
      const current = requireOccurrenceValue(life.get(key), 'lifecycle entry')
      if (current.pendingEditSequence !== undefined) {
        enqueue(key, lease, { type: 'put' })
        return
      }
      if ((current.hydrated?.frame === lease.frame && current.hydrated.epoch === selectedEpoch)
        || (current.acknowledged?.frame === lease.frame && current.acknowledged.epoch === selectedEpoch
          && current.acknowledged.sequence === current.editSequence)) return
      const result = await connection.read(selectedEpoch, storageKey, controller.signal)
      if (!leaseCurrent(key, lease) || controller.signal.aborted || epoch !== selectedEpoch) return
      if (result.kind === 'stale') { onStale(result.epoch); return }
      if (result.kind !== 'ok') { quarantine('unavailable'); return }
      if (current.pendingEditSequence !== undefined || current.editSequence !== lease.editSequence) return
      current.hydrated = { frame: lease.frame, epoch: selectedEpoch }
      const stored = result.value.record
      const raw = result.value.raw
      if (stored?.sourceSHA256 === digest) {
        const records = store.getSnapshot().records
        const record = records.get(key)
        if (!record || record.frame !== lease.frame) return
        setRecords(new Map(records).set(key, { ...record, view: reconcile(restoredView(stored), record.frame.docControls) }))
        current.used = now()
        current.saved = stored.savedAt
      }
      if (raw !== undefined) {
        enqueue(key, lease, { type: stored?.sourceSHA256 === digest ? 'touch' : 'delete', key: storageKey, expected: raw })
      }
    } catch (_error) {
      if (leaseCurrent(key, lease) && !controller.signal.aborted) quarantine('unavailable')
    } finally {
      if (lease.hydration === controller) delete lease.hydration
    }
  }

  function drain(): void {
    if (!options || inFlight || !db || epoch === undefined || terminal || failed || uncertainWrites
      || store.getSnapshot().status === 'clearing') return
    for (const [key, intent] of queued) {
      queued.delete(key)
      const { lease } = intent
      if (!leaseCurrent(key, lease) || !lease.digest || !lease.storageKey || lease.epoch !== epoch) continue
      const entry = requireOccurrenceValue(life.get(key), 'lifecycle entry')
      const record = store.getSnapshot().records.get(key)
      if (!record || record.frame !== lease.frame) continue
      const pending = entry.pendingEditSequence
      let mutation: StorageMutation
      let sent: number | undefined
      if (intent.mutation.type === 'put') {
        if (pending === undefined) continue
        const raw = savedOccurrence(options.namespace, lease.storageKey, lease.digest, record.view, now())
        if (!raw) { status('unavailable'); continue }
        mutation = { type: 'put', record: raw }
        sent = pending
      } else {
        if (pending !== undefined) continue
        mutation = intent.mutation
      }
      const controller = new AbortController()
      const end = Promise.withResolvers<void>()
      const connection = db
      const selectedEpoch = epoch
      const generation = entry.durableGeneration
      inFlight = { controller, lease, ended: end.promise }
      void async function runWrite() {
        try {
          const result = await connection.write(selectedEpoch, mutation, controller.signal)
          if (result.kind === 'unconfirmed') {
            uncertainWrites = true
            if (!terminal) quarantine('unavailable')
            return
          }
          // A completed write still counts after its UI lease is revoked.
          if (result.kind === 'ok' && result.value && sent !== undefined
            && life.get(key) === entry && entry.durableGeneration === generation
            && store.getSnapshot().records.get(key)?.frame === lease.frame && epoch === selectedEpoch) {
            entry.acknowledged = { frame: lease.frame, epoch: selectedEpoch, sequence: sent }
            entry.hydrated = { frame: lease.frame, epoch: selectedEpoch }
            if (entry.pendingEditSequence === sent) entry.pendingEditSequence = undefined
          }
          if (controller.signal.aborted || !leaseCurrent(key, lease) || epoch !== selectedEpoch) return
          if (result.kind === 'stale') onStale(result.epoch)
          else if (result.kind === 'failed') quarantine('unavailable')
          else if (mutation.type === 'put') status(result.value ? 'ready' : 'unavailable')
        } catch (_error) {
          if (!controller.signal.aborted && leaseCurrent(key, lease)) quarantine('unavailable')
        } finally {
          inFlight = undefined
          end.resolve()
          drain()
        }
      }()
      return
    }
  }

  function enqueue(key: string, lease: Lease, mutation: WriteIntent['mutation']): void {
    if (!options || !lease.digest || !leaseCurrent(key, lease) || lease.epoch !== epoch
      || store.getSnapshot().status === 'clearing') return
    const prior = queued.get(key)
    if (prior?.mutation.type === 'put' && mutation.type !== 'put') return
    if (!prior && queued.size >= options.policy.maxEntries) {
      // A current user edit outranks optional LRU maintenance.
      const replace = mutation.type === 'put' ? [...queued].find(([, row]) => row.mutation.type !== 'put')?.[0] : undefined
      if (replace === undefined) { if (mutation.type === 'put') status('unavailable'); return }
      queued.delete(replace)
    }
    queued.set(key, { lease, mutation })
    drain()
  }

  async function clear(): Promise<void> {
    if (!options || terminal || clearing || uncertainWrites || store.getSnapshot().status === 'clearing') return
    const env = options.environment
    stopOperations(true)
    resetViews()
    status('clearing')
    const operation = io
    try {
      await inFlight?.ended
      if (io !== operation || terminal) return
      if (uncertainWrites) { quarantine('clearFailed'); return }
      if (!marker) claim(retryMarker)
      channel ??= env.listen(options.namespace, () => { void checkBroadcast() })
      if (!db) {
        const opened = await env.open(operation.signal)
        if (io !== operation || terminal) { opened.close(); return }
        db = opened
      }
      const action = db.clear(epoch, operation.signal)
      clearing = action.then(() => {}, () => {})
      const result = await action
      if (result.kind === 'unconfirmed') uncertainWrites = true
      if (io !== operation || terminal) return
      if (result.kind !== 'ok') {
        if (result.kind === 'stale') epoch = result.epoch
        quarantine('clearFailed')
        return
      }
      epoch = result.value
      channel.publish()
      release()
      claim(null)
      failed = false
      status('cleared')
      resumeSettled(false)
    } catch (_error) {
      if (io === operation && !terminal) quarantine('clearFailed')
    } finally {
      clearing = undefined
    }
  }

  function hide(): void {
    if (terminal) return
    terminal = 'hidden'
    const healthy = !failed && !uncertainWrites && !inFlight && !clearing
      && epoch !== undefined && store.getSnapshot().status !== 'clearing'
    stopOperations(true)
    db?.close()
    db = undefined
    channel?.close()
    channel = undefined
    if (healthy) {
      try { release() } catch (_error) { failed = true }
    } else {
      failed = true
    }
  }

  function show(): void {
    if (terminal !== 'hidden') return
    terminal = undefined
    if (failed || uncertainWrites) { status('blocked'); return }
    void activate()
  }

  if (options) {
    removePage = options.environment.page(hide, show)
    void activate()
  }

  return {
    hooks: {
      occurrences: { getSnapshot: () => store.getSnapshot().records, subscribe },
      persistence: { getSnapshot: () => store.getSnapshot().status, subscribe },
    },
    attach(key) {
      if (terminal === 'retired') return () => {}
      const entry = lifetime(key)
      entry.pins++
      let attached = true
      return () => {
        if (!attached) return
        attached = false
        entry.pins--
        if (!entry.pins) {
          revoke(key, entry)
          if (!store.getSnapshot().records.has(key)) life.delete(key)
          trim()
        }
      }
    },
    commit(key, frame) {
      if (terminal === 'retired') return
      const records = store.getSnapshot().records
      const prior = records.get(key)
      if (prior?.frame === frame) return
      const entry = lifetime(key)
      revoke(key, entry)
      entry.durableGeneration++
      entry.hydrated = undefined
      entry.acknowledged = undefined
      if (entry.openingView) entry.openingView = reconcile(entry.openingView, frame.docControls)
      setRecords(new Map(records).set(key, acceptFrame(prior, frame)))
      trim()
    },
    edit(key, frame, change) {
      if (terminal === 'retired') return
      const records = store.getSnapshot().records
      const prior = records.get(key)
      if (!prior || frame !== prior.frame) return
      const entry = lifetime(key)
      entry.pendingEditSequence = ++entry.editSequence
      entry.used = now()
      if (opening) {
        // Carry current gestures across a newly discovered clear without carrying the old view.
        const view = entry.openingView ?? reconcile(undefined, frame.docControls)
        entry.openingView = changePreference(view, frame.docControls, change)
      }
      setRecords(new Map(records).set(key, editFrame(prior, frame, change)))
      if (entry.lease) {
        if (entry.lease.epoch === undefined && db && epoch !== undefined) entry.lease.epoch = epoch
        if (entry.lease.digest) enqueue(key, entry.lease, { type: 'put' })
        else if (!entry.lease.hydration) void hydrate(key, entry.lease)
      }
    },
    settle(key, frame, sessionId) {
      if (terminal === 'retired' || store.getSnapshot().records.get(key)?.frame !== frame) return () => {}
      const entry = lifetime(key)
      revoke(key, entry)
      const lease: Lease = { frame, epoch, editSequence: entry.editSequence }
      if (sessionId !== undefined) {
        const { root, statements } = frame.validatedDocument
        const surface = statements.find(statement => statement.id === root)
        const id = surface?.component === 'Surface' ? readText(surface.args[0]) : undefined
        if (!sessionId || id === undefined) return () => {}
        lease.surface = { sessionId, id }
      }
      entry.lease = lease
      void hydrate(key, lease)
      return () => {
        if (entry.lease?.frame === frame) revoke(key, entry)
        trim()
      }
    },
    clear,
    async dispose() {
      if (terminal === 'retired') return
      const wasHidden = terminal === 'hidden'
      terminal = 'retired'
      removePage()
      stopOperations()
      for (const unsubscribe of subscriptions) unsubscribe()
      subscriptions.clear()
      life.clear()
      setRecords(new Map())
      try {
        await inFlight?.ended
        await clearing
        if (!wasHidden && options && marker && !failed && !uncertainWrites && db && epoch !== undefined) {
          const result = await db.clear(epoch, io.signal)
          if (result.kind === 'ok') {
            channel?.publish()
            release()
          }
        }
      } finally {
        channel?.close()
        db?.close()
        channel = undefined
        db = undefined
      }
    },
  }
}
