// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createOccurrenceRepository, documentControls, occurrenceKey, reconcile, type DocumentFrame } from '../../src/client/occurrence-state.ts'
import { browserPersistence, type OccurrenceStorage, type PersistenceEnvironment } from '../../src/client/occurrence-storage.ts'
import { byteLength, decodeOccurrence, savedOccurrence, surfaceStorageKey, type SavedOccurrence } from '../../src/client/occurrence-persistence.ts'
import { preflight } from '../../src/preflight.ts'
import { indexDocument } from '../../src/client/adapt.ts'

afterEach(() => { vi.unstubAllGlobals() })

const key = occurrenceKey({ namespace: 'one', sessionId: 'current', turn: 1, step: 1, bodyIndex: 0, offset: 0 })!
const policy = { maxEntries: 2, maxBytes: 65_536, ttlDays: 30, persistenceTimeoutMs: 3000 }
const source = 'root = Slider("rate","Rate",0,10,1,2)'
const result = preflight(source)
if (!result.ok) throw new Error('Bad fixture')
const frame: DocumentFrame = { source, validatedDocument: result.document, docControls: documentControls(indexDocument(result.document)) }
const input = (value: number) => ({ type: 'field', name: 'rate', value } as const)

function environment() {
  let epoch = 0
  let marker: string | null = null
  let value: SavedOccurrence | undefined
  let hide: () => void = () => {}
  let show: () => void = () => {}
  let identity = 0
  let refuse = false
  let listeners = 0
  const good = <T>(value: T) => ({ kind: 'ok', value } as const)
  const stale = () => ({ kind: 'stale', epoch } as const)
  const store: OccurrenceStorage = {
    epoch: async () => good(epoch),
    read: vi.fn(async expected => expected !== epoch ? stale()
      : good({ record: value, raw: value && JSON.stringify(value) })),
    write: vi.fn(async (expected, mutation, signal) => {
      if (expected !== epoch) return stale()
      if (signal.aborted) return { kind: 'failed' } as const
      if (mutation.type === 'put') value = mutation.record
      return good(true)
    }),
    clear: vi.fn(async (expected) => {
      if (expected !== undefined && expected !== epoch) return stale()
      if (refuse) return { kind: 'failed' } as const
      value = undefined
      return good(++epoch)
    }),
    close: vi.fn(),
  }
  const external: PersistenceEnvironment = {
    now: () => 12345,
    token: () => String(++identity),
    readMarker: () => marker,
    placeMarker: (_key, next) => { marker = next },
    removeMarker: () => { marker = null },
    open: vi.fn(async () => store),
    listen: () => {
      listeners++
      return { publish() {}, close: () => { listeners-- } }
    },
    page: (onHide, onShow) => {
      hide = onHide
      show = onShow
      listeners++
      return () => { listeners--; hide = () => {}; show = () => {} }
    },
    hash: vi.fn(async () => 'c'.repeat(64)),
  }
  return {
    external, store, marker: () => marker, value: () => value, hide: () => hide(), show: () => show(), listeners: () => listeners,
    refuse: (next: boolean) => { refuse = next },
  }
}

function attach(external: PersistenceEnvironment) {
  const repo = createOccurrenceRepository({ namespace: 'one', policy, environment: external })
  const detach = repo.attach(key)
  repo.commit(key, frame)
  const view = () => repo.hooks.occurrences.getSnapshot().get(key)?.view.fields.get('rate')?.value
  const status = () => repo.hooks.persistence.getSnapshot()
  return { repo, view, status, detach }
}

it('uses the verified final Surface and full SHA-256 for native fence cold recovery', async () => {
  const fx = environment()
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  fx.external.hash = async text => hash(text)
  const document = (title: string): DocumentFrame => {
    const body = `root = Surface("metrics", "${title}", [rate])\nrate = Slider("rate", "Rate", 0, 10, 1, 2)`
    const outcome = preflight(body)
    if (!outcome.ok) throw new Error(outcome.rejection.message)
    return { source: body, validatedDocument: outcome.document, docControls: documentControls(indexDocument(outcome.document)) }
  }
  const original = document('One')
  const storedKey = surfaceStorageKey('one', 'session', 'metrics', hash(original.source))
  const open = () => createOccurrenceRepository({ namespace: 'one', policy, environment: fx.external })
  const first = open()
  first.attach('mounted-fence')
  first.commit('mounted-fence', original)
  first.edit('mounted-fence', original, input(7))
  await vi.waitFor(() => expect(first.hooks.persistence.getSnapshot()).toBe('ready'))
  expect(fx.store.write).not.toHaveBeenCalled()
  first.settle('mounted-fence', original, 'session')
  await vi.waitFor(() => expect(fx.value()).toMatchObject({
    key: storedKey, sourceSHA256: hash(original.source), fields: [['rate', 'Slider', 7]],
  }))
  const raw = { ...fx.value(), sourceSHA256: hash('other source') }
  expect(decodeOccurrence(JSON.stringify(raw), 'one', storedKey!, 12345)).toBeUndefined()
  fx.hide()
  await first.dispose()

  const next = open()
  try {
    const readValue = (key: string) => next.hooks.occurrences.getSnapshot().get(key)?.view.fields.get('rate')?.value
    next.attach('new-mount')
    next.commit('new-mount', original)
    next.settle('new-mount', original, 'session')
    await vi.waitFor(() => expect(readValue('new-mount')).toBe(7))

    const changed = document('Two')
    next.attach('different-source')
    next.commit('different-source', changed)
    next.settle('different-source', changed, 'session')
    await vi.waitFor(() => expect(fx.store.read).toHaveBeenLastCalledWith(0,
      surfaceStorageKey('one', 'session', 'metrics', hash(changed.source)), expect.any(AbortSignal)))
    expect(readValue('different-source')).toBe(2)

    const readCount = vi.mocked(fx.store.read).mock.calls.length
    next.attach('not-a-surface')
    next.commit('not-a-surface', frame)
    next.settle('not-a-surface', frame, 'session')
    expect(fx.store.read).toHaveBeenCalledTimes(readCount)
  } finally {
    await next.dispose()
  }
})

describe('B05D repository and external storage', () => {
  it('saves only after a settled receipt and reloads a committed edit after healthy pagehide', async () => {
    const fx = environment()
    const first = attach(fx.external)
    await vi.waitFor(() => expect(first.status()).toBe('ready'))
    first.repo.edit(key, frame, input(3))
    expect(fx.store.write).not.toHaveBeenCalled()
    first.repo.settle(key, frame)
    await vi.waitFor(() => expect(fx.value()?.fields[0]?.[2]).toBe(3))
    fx.hide()
    expect(fx.marker()).toBeNull()
    await first.repo.dispose()
    const next = attach(fx.external)
    next.repo.settle(key, frame)
    await vi.waitFor(() => expect(next.view()).toBe(3))
    await next.repo.dispose()
    expect(fx.value()).toBeUndefined()
    expect(fx.listeners()).toBe(0)
  })

  it('keeps a failed retire blocked on recreation until user clear commits', async () => {
    const fx = environment()
    const first = attach(fx.external)
    await vi.waitFor(() => expect(first.status()).toBe('ready'))
    first.repo.settle(key, frame)
    first.repo.edit(key, frame, input(6))
    await vi.waitFor(() => expect(fx.value()?.fields[0]?.[2]).toBe(6))
    fx.refuse(true)
    await first.repo.dispose()
    const calls = vi.mocked(fx.external.open).mock.calls.length
    const next = attach(fx.external)
    next.repo.settle(key, frame)
    expect(next.status()).toBe('blocked')
    expect(next.view()).toBe(2)
    expect(fx.external.open).toHaveBeenCalledTimes(calls)
    expect(fx.marker()).not.toBeNull()
    fx.refuse(false)
    await next.repo.clear()
    expect(next.status()).toBe('cleared')
    expect(fx.value()).toBeUndefined()
    expect(fx.marker()).not.toBeNull()
    next.repo.edit(key, frame, input(4))
    await vi.waitFor(() => expect(fx.value()?.fields[0]?.[2]).toBe(4))
    await next.repo.dispose()
    expect(fx.listeners()).toBe(0)
  })

  it('drops a pending hash when reset wins and releases resources over twenty activations', async () => {
    const fx = environment()
    const first = attach(fx.external)
    await vi.waitFor(() => expect(first.status()).toBe('ready'))
    const deferred = Promise.withResolvers<string>()
    vi.mocked(fx.external.hash).mockReturnValueOnce(deferred.promise)
    first.repo.settle(key, frame)
    first.repo.edit(key, frame, input(8))
    await first.repo.clear()
    deferred.resolve('c'.repeat(64))
    await deferred.promise
    expect(fx.value()).toBeUndefined()
    expect(first.view()).toBe(2)
    await first.repo.dispose()
    for (let i = 0; i < 20; i++) {
      const visit = attach(fx.external)
      await vi.waitFor(() => expect(visit.status()).toBe('ready'))
      await visit.repo.dispose()
      expect(fx.listeners()).toBe(0)
    }
  })
})


async function flushRepair() { for (let turn = 0; turn < 16; turn++) await Promise.resolve() }

describe('B05DF repository write ownership', () => {
  it('preserves the other page’s same-epoch value after warm remount', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const detach = a.repo.attach(key)
    const revoke = a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await vi.waitFor(() => expect(fx.value()?.fields[0]?.[2]).toBe(7))
    const previous = fx.value()!
    await fx.store.write(0, { type: 'put', record: { ...previous, fields: [['rate', 'Slider', 8]] } }, new AbortController().signal)
    const writes = vi.mocked(fx.store.write).mock.calls.length
    revoke()
    detach()
    a.repo.attach(key)
    a.repo.settle(key, frame)
    await flushRepair()
    expect(a.view()).toBe(7)
    expect(fx.value()?.fields[0]?.[2]).toBe(8)
    expect(fx.store.write).toHaveBeenCalledTimes(writes)
    fx.hide()
    await a.repo.dispose()
    const cold = attach(fx.external)
    cold.repo.settle(key, frame)
    await vi.waitFor(() => expect(cold.view()).toBe(8))
    await cold.repo.dispose()
  })

  it('offers at most one simultaneous ordinary write across maintenance and user puts', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(6))
    await vi.waitFor(() => expect(fx.value()).toBeDefined())

    const release = Promise.withResolvers<undefined>()
    const previous = fx.store.write
    let issued = 0
    let active = 0
    let maxActive = 0
    fx.store.write = async (...args) => {
      issued++
      maxActive = Math.max(++active, maxActive)
      try { await release.promise; return await previous(...args) } finally { active-- }
    }
    for (const id of ['other', 'third']) {
      const other = occurrenceKey({ namespace: 'one', sessionId: id, turn: 1, step: 1, bodyIndex: 0, offset: 0 })!
      a.repo.attach(other)
      a.repo.commit(other, frame)
      a.repo.settle(other, frame)
    }
    a.repo.edit(key, frame, input(9))
    await flushRepair()
    try {
      expect(issued).toBe(1)
      expect(maxActive).toBe(1)
    } finally {
      release.resolve(undefined)
      await flushRepair()
      await a.repo.dispose()
    }
  })
})


describe('B05DF pending edit and lifecycle races', () => {
  it('acknowledges only the sent edit and coalesces later gestures', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const written: unknown[] = []
    const release = Promise.withResolvers<undefined>()
    const inner = fx.store.write
    fx.store.write = async (...args) => {
      if (args[1].type === 'put') written.push(args[1].record.fields[0]?.[2])
      await release.promise
      return inner(...args)
    }
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(3))
    await flushRepair()
    expect(written).toEqual([3])
    a.repo.edit(key, frame, input(4))
    a.repo.edit(key, frame, input(5))
    release.resolve(undefined)
    await flushRepair()
    expect(written).toEqual([3, 5])
    expect(fx.value()?.fields[0]?.[2]).toBe(5)
    await a.repo.dispose()
  })

  it('aborts a pending write and waits for its actual terminal result before clear', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const finish = Promise.withResolvers<undefined>()
    let signal: AbortSignal | undefined
    const inner = fx.store.write
    fx.store.write = async (...args) => {
      signal = args[2]
      await finish.promise
      return inner(...args)
    }
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    const operation = a.repo.clear()
    await flushRepair()
    expect(signal?.aborted).toBe(true)
    expect(fx.store.clear).not.toHaveBeenCalled()
    finish.resolve(undefined)
    await operation
    expect(a.status()).toBe('cleared')
    expect(fx.value()).toBeUndefined()
    expect(a.view()).toBe(2)
    await a.repo.dispose()
  })

  it('bounds different pending keys without evicting a user edit for maintenance', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const finish = Promise.withResolvers<undefined>()
    const started: string[] = []
    const inner = fx.store.write
    fx.store.write = async (...args) => {
      if (args[1].type === 'put') started.push(args[1].record.key)
      await finish.promise
      return inner(...args)
    }
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(3))
    await flushRepair()
    const others = ['a2', 'a3', 'a4'].map(sessionId =>
      occurrenceKey({ namespace: 'one', sessionId, turn: 1, step: 1, bodyIndex: 0, offset: 0 })!)
    for (const other of others) {
      a.repo.attach(other)
      a.repo.commit(other, frame)
      a.repo.settle(other, frame)
      a.repo.edit(other, frame, input(5))
      await flushRepair()
    }
    expect(started).toEqual([key])
    expect(a.status()).toBe('unavailable')
    expect(a.repo.hooks.occurrences.getSnapshot().get(others[2]!)?.view.fields.get('rate')?.value).toBe(5)
    finish.resolve(undefined)
    await flushRepair()
    expect(started).toEqual([key, others[0], others[1]])
    await a.repo.dispose()
  })

  it('reclaims the marker and checks the durable epoch before BFCache-controlled work resumes', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await vi.waitFor(() => expect(fx.value()?.fields[0]?.[2]).toBe(7))
    const oldMarker = fx.marker()
    fx.hide()
    expect(fx.marker()).toBeNull()
    await fx.store.clear(0, new AbortController().signal)
    fx.show()
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    expect(fx.marker()).not.toBe(oldMarker)
    expect(a.view()).toBe(2)
    expect(fx.value()).toBeUndefined()
    await a.repo.dispose()
  })

  it('keeps the failed retire marker when the old page-hide handler is delivered late', async () => {
    const fx = environment()
    const callbacks: (() => void)[] = []
    const bind = fx.external.page
    fx.external.page = (hide, show) => {
      callbacks.push(hide)
      return bind(hide, show)
    }
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    fx.refuse(true)
    await a.repo.dispose()
    const held = fx.marker()
    expect(held).not.toBeNull()
    callbacks[0]!()
    expect(fx.marker()).toBe(held)
    const next = attach(fx.external)
    expect(next.status()).toBe('blocked')
    await next.repo.dispose()
  })
})


function nativeBoundaryFixture() {
  vi.stubGlobal('IDBKeyRange', { bound: () => ({}) })
  const openRequest = new EventTarget()
  const tx = new EventTarget()
  const getMeta = new EventTarget()
  const epochMeta = { epoch: 0, clock: 0 }
  const openCursor = vi.fn(() => { throw new Error('rejected candidate must stop before scan') })
  const put = vi.fn()
  const remove = vi.fn()
  const abort = vi.fn()
  const close = vi.fn()
  const rows = { openCursor, put, delete: remove }
  const metas = { get: () => getMeta, put }
  const transaction = vi.fn(() => Object.assign(tx, { objectStore: (name: string) => name === 'namespaces' ? metas : rows, abort }))
  const db = { transaction, close }
  vi.stubGlobal('indexedDB', { open: () => openRequest })
  const dispatch = (target: object, kind: string) => {
    const listener = Reflect.get(target, 'on' + kind)
    if (typeof listener !== 'function') throw new Error('Missing adapter callback ' + kind)
    listener.call(target, new Event(kind))
  }
  Object.assign(openRequest, { result: db })
  Object.assign(getMeta, { result: epochMeta })
  return { openRequest, getMeta, tx, abort, dispatch, openCursor, put, remove }
}

describe('B05DF native adapter at the IndexedDB callback boundary', () => {
  it('rejects an encoded same-key replacement before any scan, update or eviction', async () => {
    const fx = nativeBoundaryFixture()
    const env = browserPersistence(window, 'one', policy)
    const opened = env.open(new AbortController().signal)
    fx.dispatch(fx.openRequest, 'success')
    const storage = await opened
    const now = Date.now()
    const old = savedOccurrence('one', key, 'f'.repeat(64), reconcile(undefined, frame.docControls), now)!
    const large: SavedOccurrence = { ...old,
      tables: Array.from({ length: 25 }, (_, index) => ['p' + index, '列', null, '\\"'.repeat(480)]),
    }
    const raw = JSON.stringify(large)
    expect(decodeOccurrence(raw, 'one', key, now)).toBeDefined()
    expect(byteLength(raw)).toBeLessThanOrEqual(65_536)
    expect(byteLength(JSON.stringify([['one', { epoch: 0, clock: now }], [[['one', key], raw]]]))).toBeGreaterThan(policy.maxBytes)
    const write = storage.write(0, { type: 'put', record: large }, new AbortController().signal)
    fx.dispatch(fx.getMeta, 'success')
    fx.dispatch(fx.tx, 'complete')
    expect(await write).toEqual({ kind: 'ok', value: false })
    expect(fx.openCursor).not.toHaveBeenCalled()
    expect(fx.put).not.toHaveBeenCalled()
    expect(fx.remove).not.toHaveBeenCalled()
    storage.close()
  })

  it('reports terminal abort separately from an unconfirmed timeout', async () => {
    vi.useFakeTimers()
    try {
      const fx = nativeBoundaryFixture()
      const env = browserPersistence(window, 'one', policy)
      const opening = env.open(new AbortController().signal)
      fx.dispatch(fx.openRequest, 'success')
      const storage = await opening
      const timed = storage.clear(0, new AbortController().signal)
      const settled = vi.fn()
      void timed.then(settled)
      await vi.advanceTimersByTimeAsync(policy.persistenceTimeoutMs)
      expect(fx.abort).toHaveBeenCalledTimes(1)
      expect(settled).not.toHaveBeenCalled()
      fx.dispatch(fx.tx, 'abort')
      expect(await timed).toEqual({ kind: 'failed' })
      const absent = storage.clear(0, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(2 * policy.persistenceTimeoutMs)
      expect(await absent).toEqual({ kind: 'unconfirmed' })
      storage.close()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('B05DF2 transaction completion and page lifetime', () => {
  it.each(['signal', 'timeout'] as const)('keeps a native completion after %s requests abort', async (trigger) => {
    vi.useFakeTimers()
    try {
      const fx = nativeBoundaryFixture()
      const env = browserPersistence(window, 'one', policy)
      const controller = new AbortController()
      const opened = env.open(controller.signal)
      fx.dispatch(fx.openRequest, 'success')
      const storage = await opened
      const clearing = storage.clear(0, controller.signal)
      fx.dispatch(fx.getMeta, 'success')
      expect(fx.put).toHaveBeenCalledWith({ epoch: 1, clock: expect.any(Number) }, 'one')
      fx.abort.mockImplementationOnce(() => { throw new DOMException('Already committed', 'InvalidStateError') })
      if (trigger === 'signal') controller.abort()
      else await vi.advanceTimersByTimeAsync(policy.persistenceTimeoutMs)
      expect(fx.abort).toHaveBeenCalledTimes(1)
      fx.dispatch(fx.tx, 'complete')
      expect(await clearing).toEqual({ kind: 'ok', value: 1 })
      storage.close()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not rewrite a late committed put on a warm remount without a gesture', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const delivery = Promise.withResolvers<undefined>()
    const write = fx.store.write
    const original = vi.mocked(write).getMockImplementation()!
    let sentSignal: AbortSignal | undefined
    vi.mocked(write).mockImplementationOnce(async (...args) => {
      sentSignal = args[2]
      const result = await original(...args)
      await delivery.promise
      return result
    })
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    expect(fx.value()?.fields[0]?.[2]).toBe(7)
    a.detach()
    expect(sentSignal?.aborted).toBe(true)
    delivery.resolve(undefined)
    await flushRepair()
    await write(0, { type: 'put', record: { ...fx.value()!, fields: [['rate', 'Slider', 8]] } }, new AbortController().signal)
    const before = vi.mocked(write).mock.calls.length
    a.repo.attach(key)
    a.repo.settle(key, frame)
    await flushRepair()
    expect(a.view()).toBe(7)
    expect(fx.value()?.fields[0]?.[2]).toBe(8)
    expect(write).toHaveBeenCalledTimes(before)
    fx.hide()
    await a.repo.dispose()
    const cold = attach(fx.external)
    cold.repo.settle(key, frame)
    await vi.waitFor(() => expect(cold.view()).toBe(8))
    await cold.repo.dispose()
  })

  it('holds the marker synchronously when a write may outlive pagehide', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const delivery = Promise.withResolvers<{ kind: 'unconfirmed' }>()
    vi.mocked(fx.store.write).mockReturnValueOnce(delivery.promise)
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    expect(fx.store.write).toHaveBeenCalledTimes(1)
    const marker = fx.marker()
    expect(marker).not.toBeNull()
    const openCount = vi.mocked(fx.external.open).mock.calls.length
    const readCount = vi.mocked(fx.store.read).mock.calls.length
    fx.hide()
    const immediateMarker = fx.marker()
    fx.show()
    await flushRepair()
    const returningStatus = a.status()
    const b = attach(fx.external)
    b.repo.settle(key, frame)
    delivery.resolve({ kind: 'unconfirmed' })
    await flushRepair()
    expect(immediateMarker).toBe(marker)
    expect(returningStatus).toBe('blocked')
    expect(b.status()).toBe('blocked')
    expect(b.view()).toBe(2)
    expect(fx.marker()).toBe(marker)
    expect(fx.external.open).toHaveBeenCalledTimes(openCount)
    expect(fx.store.read).toHaveBeenCalledTimes(readCount)
    await b.repo.dispose()
    await a.repo.dispose()
  })
})

describe('B05DF2 edit confirmation scope', () => {
  it('preserves a newer gesture queued behind a completed put whose lease was replaced', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const delivery = Promise.withResolvers<undefined>()
    const write = vi.mocked(fx.store.write)
    const original = write.getMockImplementation()!
    write.mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await delivery.promise
      return result
    })
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    expect(fx.value()?.fields[0]?.[2]).toBe(7)
    a.detach()
    a.repo.attach(key)
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(9))
    await flushRepair()
    expect(write).toHaveBeenCalledTimes(1)
    delivery.resolve(undefined)
    await flushRepair()
    expect(write).toHaveBeenCalledTimes(2)
    expect(fx.value()?.fields[0]?.[2]).toBe(9)
    await a.repo.dispose()
  })

  it('does not acknowledge a replacement that reuses a prior frame identity', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const delivery = Promise.withResolvers<undefined>()
    const write = vi.mocked(fx.store.write)
    const original = write.getMockImplementation()!
    write.mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await delivery.promise
      return result
    })
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    expect(fx.value()?.fields[0]?.[2]).toBe(7)
    a.repo.commit(key, { ...frame, source: frame.source + '\nother = Text("second")' })
    a.repo.commit(key, frame)
    a.repo.settle(key, frame)
    await flushRepair()
    expect(write).toHaveBeenCalledTimes(1)
    delivery.resolve(undefined)
    await flushRepair()
    expect(write).toHaveBeenCalledTimes(2)
    await a.repo.dispose()
  })

  it('clears a real late put before advancing epoch and leaves the defaults unsaved', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const delivery = Promise.withResolvers<undefined>()
    const write = vi.mocked(fx.store.write)
    const original = write.getMockImplementation()!
    write.mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await delivery.promise
      return result
    })
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(7))
    await flushRepair()
    expect(fx.value()?.fields[0]?.[2]).toBe(7)
    const cleared = a.repo.clear()
    await flushRepair()
    expect(fx.store.clear).not.toHaveBeenCalled()
    delivery.resolve(undefined)
    await cleared
    expect(a.status()).toBe('cleared')
    expect(a.view()).toBe(2)
    expect(fx.value()).toBeUndefined()
    a.detach()
    a.repo.attach(key)
    a.repo.settle(key, frame)
    await flushRepair()
    expect(write).toHaveBeenCalledTimes(1)
    a.repo.edit(key, frame, input(9))
    await flushRepair()
    expect(write.mock.lastCall?.[0]).toBe(1)
    expect(fx.value()?.fields[0]?.[2]).toBe(9)
    await a.repo.dispose()
  })
})

function deferredConnection(fx: ReturnType<typeof environment>) {
  const epoch = Promise.withResolvers<Awaited<ReturnType<OccurrenceStorage['epoch']>>>()
  const connection = {
    ...fx.store,
    epoch: vi.fn<OccurrenceStorage['epoch']>(() => epoch.promise),
    read: vi.fn<OccurrenceStorage['read']>((...args) => fx.store.read(...args)),
    write: vi.fn<OccurrenceStorage['write']>((...args) => fx.store.write(...args)),
    close: vi.fn(),
  }
  vi.mocked(fx.external.open).mockResolvedValueOnce(connection)
  return { epoch, connection }
}

describe('B05DF3 opening admission', () => {
  it.each(['settle', 'edit'] as const)('defers ordinary I/O from %s until the resumed connection verifies epoch', async (event) => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    if (event === 'edit') {
      a.repo.settle(key, frame)
      await flushRepair()
    }
    fx.hide()
    const { epoch, connection } = deferredConnection(fx)
    fx.show()
    await flushRepair()
    expect(a.status()).toBe('opening')
    expect(connection.epoch).toHaveBeenCalledTimes(1)
    if (event === 'settle') a.repo.settle(key, frame)
    else a.repo.edit(key, frame, input(7))
    await flushRepair()
    if (event === 'edit') expect(a.view()).toBe(7)
    expect({
      reads: vi.mocked(connection.read).mock.calls.length,
      writes: vi.mocked(connection.write).mock.calls.length,
    }).toEqual({ reads: 0, writes: 0 })
    epoch.resolve({ kind: 'ok', value: 0 })
    await flushRepair()
    expect(a.status()).toBe('ready')
    if (event === 'edit') expect(fx.value()?.fields[0]?.[2]).toBe(7)
    else expect(connection.read).toHaveBeenCalledTimes(1)
    await a.repo.dispose()
  })
})

describe('B05DF3 opening lifecycle', () => {
  it('applies fresh gestures to defaults when the reopened connection finds a new epoch', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    const multiSource = [
      'root = Stack([rate, count])',
      'rate = Slider("rate","Rate",0,10,1,2)',
      'count = Slider("count","Count",0,10,1,1)',
    ].join('\n')
    const parsed = preflight(multiSource)
    if (!parsed.ok) throw new Error('Bad fixture')
    const multi = { source: multiSource, validatedDocument: parsed.document, docControls: documentControls(indexDocument(parsed.document)) }
    a.repo.commit(key, multi)
    a.repo.settle(key, multi)
    a.repo.edit(key, multi, { type: 'field', name: 'count', value: 6 })
    await flushRepair()
    expect(fx.value()?.fields.find(field => field[0] === 'count')?.[2]).toBe(6)
    fx.hide()
    await fx.store.clear(0, new AbortController().signal)
    const { epoch, connection } = deferredConnection(fx)
    fx.show()
    await flushRepair()
    a.repo.edit(key, multi, input(9))
    expect(a.view()).toBe(9)
    expect(a.repo.hooks.occurrences.getSnapshot().get(key)?.view.fields.get('count')?.value).toBe(6)
    expect(connection.read).not.toHaveBeenCalled()
    expect(connection.write).not.toHaveBeenCalled()
    epoch.resolve({ kind: 'ok', value: 1 })
    await flushRepair()
    expect(a.status()).toBe('ready')
    expect(a.view()).toBe(9)
    expect(a.repo.hooks.occurrences.getSnapshot().get(key)?.view.fields.get('count')?.value).toBe(1)
    expect(connection.read).not.toHaveBeenCalled()
    expect(connection.write).toHaveBeenCalledTimes(1)
    expect(connection.write.mock.calls[0]?.[0]).toBe(1)
    expect(fx.value()?.fields).toEqual(expect.arrayContaining([['rate', 'Slider', 9], ['count', 'Slider', 1]]))
    await a.repo.dispose()
  })

  it.each(['failed', 'stale', 'throw', 'marker'] as const)('closes a candidate without permitting ordinary I/O after %s', async (outcome) => {
    const fx = environment()
    const { epoch, connection } = deferredConnection(fx)
    const a = attach(fx.external)
    a.repo.settle(key, frame)
    a.repo.edit(key, frame, input(5))
    await flushRepair()
    expect(connection.read).not.toHaveBeenCalled()
    expect(connection.write).not.toHaveBeenCalled()
    if (outcome === 'throw') epoch.reject(new Error('epoch fixture'))
    else if (outcome === 'failed') epoch.resolve({ kind: 'failed' })
    else if (outcome === 'stale') epoch.resolve({ kind: 'stale', epoch: 1 })
    else {
      fx.external.placeMarker('', 'changed-elsewhere')
      epoch.resolve({ kind: 'ok', value: 0 })
    }
    await flushRepair()
    expect(a.status()).toBe('unavailable')
    expect(a.view()).toBe(5)
    expect(connection.close).toHaveBeenCalledTimes(1)
    expect(connection.read).not.toHaveBeenCalled()
    expect(connection.write).not.toHaveBeenCalled()
    await a.repo.dispose()
    expect(fx.listeners()).toBe(0)
  })

  it('closes and aborts a candidate on hide without closing the next verified connection', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    fx.hide()
    const old = deferredConnection(fx)
    fx.show()
    a.repo.settle(key, frame)
    await flushRepair()
    fx.hide()
    expect(old.connection.epoch.mock.calls[0]?.[0].aborted).toBe(true)
    expect(old.connection.close).toHaveBeenCalledTimes(1)
    expect(fx.listeners()).toBe(1)
    const next = deferredConnection(fx)
    fx.show()
    await flushRepair()
    old.epoch.resolve({ kind: 'ok', value: 0 })
    await flushRepair()
    expect(a.status()).toBe('opening')
    expect(old.connection.close).toHaveBeenCalledTimes(1)
    expect(next.connection.close).not.toHaveBeenCalled()
    expect(next.connection.read).not.toHaveBeenCalled()
    expect(next.connection.write).not.toHaveBeenCalled()
    next.epoch.resolve({ kind: 'ok', value: 0 })
    await flushRepair()
    expect(a.status()).toBe('ready')
    expect(old.connection.read).not.toHaveBeenCalled()
    expect(next.connection.read).toHaveBeenCalledTimes(1)
    await a.repo.dispose()
    expect(next.connection.close).toHaveBeenCalledTimes(1)
    expect(fx.listeners()).toBe(0)
  })

  it('closes a late open after retirement without requesting epoch', async () => {
    const fx = environment()
    const connected = Promise.withResolvers<OccurrenceStorage>()
    const candidate = { ...fx.store, epoch: vi.fn(fx.store.epoch), close: vi.fn() }
    vi.mocked(fx.external.open).mockReturnValueOnce(connected.promise)
    const a = attach(fx.external)
    a.repo.settle(key, frame)
    await a.repo.dispose()
    expect(vi.mocked(fx.external.open).mock.calls[0]?.[0].aborted).toBe(true)
    expect(fx.listeners()).toBe(0)
    connected.resolve(candidate)
    await flushRepair()
    expect(candidate.close).toHaveBeenCalledTimes(1)
    expect(candidate.epoch).not.toHaveBeenCalled()
    expect(a.view()).toBeUndefined()
  })

  it('retires a connection still verifying epoch and ignores the late response', async () => {
    const fx = environment()
    const { epoch, connection } = deferredConnection(fx)
    const a = attach(fx.external)
    a.repo.settle(key, frame)
    await flushRepair()
    await a.repo.dispose()
    expect(connection.epoch.mock.calls[0]?.[0].aborted).toBe(true)
    expect(connection.close).toHaveBeenCalledTimes(1)
    expect(fx.listeners()).toBe(0)
    epoch.resolve({ kind: 'ok', value: 0 })
    await flushRepair()
    expect(connection.close).toHaveBeenCalledTimes(1)
    expect(connection.read).not.toHaveBeenCalled()
    expect(connection.write).not.toHaveBeenCalled()
    expect(fx.marker()).not.toBeNull()
  })

  it('lets clear supersede the candidate and retain default until a new gesture', async () => {
    const fx = environment()
    const a = attach(fx.external)
    await vi.waitFor(() => expect(a.status()).toBe('ready'))
    fx.hide()
    const { epoch, connection } = deferredConnection(fx)
    fx.show()
    a.repo.settle(key, frame)
    await flushRepair()
    a.repo.edit(key, frame, input(7))
    expect(a.view()).toBe(7)
    await a.repo.clear()
    expect(connection.epoch.mock.calls[0]?.[0].aborted).toBe(true)
    expect(connection.close).toHaveBeenCalledTimes(1)
    expect(a.status()).toBe('cleared')
    expect(a.view()).toBe(2)
    epoch.resolve({ kind: 'ok', value: 0 })
    await flushRepair()
    expect(a.status()).toBe('cleared')
    expect(connection.close).toHaveBeenCalledTimes(1)
    expect(connection.read).not.toHaveBeenCalled()
    expect(fx.store.write).not.toHaveBeenCalled()
    a.repo.edit(key, frame, input(8))
    await flushRepair()
    expect(vi.mocked(fx.store.write).mock.calls[0]?.[0]).toBe(1)
    expect(fx.value()?.fields[0]?.[2]).toBe(8)
    await a.repo.dispose()
    expect(fx.listeners()).toBe(0)
  })
})
