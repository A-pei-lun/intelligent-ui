import { PERSISTENCE_LIMITS, type PersistencePolicy } from '../runtime-config.ts'
import { byteLength, decodeOccurrence, expired, retainByBudget, type SavedOccurrence } from './occurrence-persistence.ts'

const META = 'namespaces'
const RECORDS = 'occurrences'

/** Visible local persistence status. */
export type PersistenceStatus = 'opening' | 'ready' | 'unavailable' | 'blocked' | 'clearing' | 'cleared' | 'clearFailed'

type Result<T> = { kind: 'ok'; value: T } | { kind: 'stale'; epoch: number } | { kind: 'failed' } | { kind: 'unconfirmed' }
type SavedRow = { raw: string; key: string }
type ReadValue = { record: SavedOccurrence | undefined; raw: string | undefined }
type Mutation =
  | { type: 'put'; record: SavedOccurrence }
  | { type: 'touch' | 'delete'; key: string; expected: string }

/**
 * Transaction operations consumed by the plugin owner. A failed result has
 * ended without committing the operation. Completion reports the operation's
 * answer even if its caller already requested abort. Unconfirmed means no
 * terminal event arrived within the confirmation window.
 */
export interface OccurrenceStorage {
  epoch(signal: AbortSignal): Promise<Result<number>>
  read(epoch: number, key: string, signal: AbortSignal): Promise<Result<ReadValue>>
  write(epoch: number, mutation: Mutation, signal: AbortSignal): Promise<Result<boolean>>
  clear(epoch: number | undefined, signal: AbortSignal): Promise<Result<number>>
  close(): void
}

/** Notification channel used to invalidate cleared epochs. */
export interface OccurrenceChannel {
  publish(): void
  close(): void
}

/** External storage and lifecycle capabilities, scoped to one page. */
export interface PersistenceEnvironment {
  now(): number
  token(): string
  readMarker(key: string): string | null
  placeMarker(key: string, marker: string): void
  removeMarker(key: string): void
  open(signal: AbortSignal): Promise<OccurrenceStorage>
  listen(namespace: string, callback: () => void): OccurrenceChannel
  page(hide: () => void, show: () => void): () => void
  hash(source: string): Promise<string>
}

interface Meta { epoch: number; clock: number }

function metaOf(value: unknown): Meta {
  if (value === undefined) return { epoch: 0, clock: 0 }
  if (value === null || typeof value !== 'object' || Object.keys(value).length !== 2) throw new Error('Invalid persistence metadata')
  const epoch: unknown = Reflect.get(value, 'epoch')
  const clock: unknown = Reflect.get(value, 'clock')
  if (typeof epoch !== 'number' || typeof clock !== 'number' || !Number.isSafeInteger(epoch) || !Number.isSafeInteger(clock)
    || epoch < 0 || clock < 0 || epoch >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid persistence metadata')
  return { epoch, clock }
}

function nativeStorage(db: IDBDatabase, namespace: string, policy: PersistencePolicy): OccurrenceStorage {
  const active = new Set<IDBTransaction>()
  const range = IDBKeyRange.bound([namespace], [namespace, []], false, true)
  function run<T>(mode: IDBTransactionMode, signal: AbortSignal,
    work: (metaStore: IDBObjectStore, records: IDBObjectStore, meta: Meta, done: (answer: Result<T>) => void) => void,
  ): Promise<Result<T>> {
    return new Promise((resolve) => {
      if (signal.aborted) { resolve({ kind: 'failed' }); return }
      let tx: IDBTransaction
      try { tx = db.transaction([META, RECORDS], mode) } catch (_error) { resolve({ kind: 'failed' }); return }
      active.add(tx)
      let answer: Result<T> = { kind: 'failed' }
      function abort() {
        try { tx.abort() } catch (_error) { /* Already ended. */ }
      }
      let abortDeadline: ReturnType<typeof setTimeout> | undefined
      const timeout = setTimeout(() => {
        abortDeadline = setTimeout(() => finish({ kind: 'unconfirmed' }), policy.persistenceTimeoutMs)
        abort()
      }, policy.persistenceTimeoutMs)
      function finish(result: Result<T>) {
        if (!active.delete(tx)) return
        clearTimeout(timeout)
        clearTimeout(abortDeadline)
        signal.removeEventListener('abort', abort)
        resolve(result)
      }
      signal.addEventListener('abort', abort, { once: true })
      tx.onabort = () => finish({ kind: 'failed' })
      tx.oncomplete = () => finish(answer)
      const metas = tx.objectStore(META)
      const records = tx.objectStore(RECORDS)
      const get = metas.get(namespace)
      get.onsuccess = () => {
        try { work(metas, records, metaOf(get.result), (result) => { answer = result }) }
        catch (_error) { abort() }
      }
    })
  }

  function scan(records: IDBObjectStore, into: (rows: SavedRow[]) => void) {
    const rows: SavedRow[] = []
    let rawBytes = 0
    const request = records.openCursor(range)
    request.onsuccess = () => {
      try {
        const cursor = request.result
        if (!cursor) { into(rows); return }
        const key = Array.isArray(cursor.primaryKey) ? cursor.primaryKey[1] : undefined
        const value: unknown = cursor.value
        if (typeof key !== 'string' || typeof value !== 'string' || key.length > 2048 || value.length > 65_536) {
          cursor.delete()
        } else {
          rawBytes += byteLength(value)
          if (rows.length >= PERSISTENCE_LIMITS.maxEntries.max || rawBytes > PERSISTENCE_LIMITS.maxBytes.max) {
            cursor.delete()
          } else {
            rows.push({ key, raw: value })
          }
        }
        cursor.continue()
      } catch (_error) { records.transaction.abort() }
    }
  }

  const storage: OccurrenceStorage = {
    epoch: signal => run('readonly', signal, (_meta, _records, meta, done) => done({ kind: 'ok', value: meta.epoch })),
    read: (epoch, key, signal) => run('readonly', signal, (_meta, records, meta, done) => {
      if (meta.epoch !== epoch) { done({ kind: 'stale', epoch: meta.epoch }); return }
      const req = records.get([namespace, key])
      req.onsuccess = () => {
        const raw: unknown = req.result
        const now = Math.max(Date.now(), meta.clock)
        const decoded = decodeOccurrence(raw, namespace, key, now)
        done({ kind: 'ok', value: {
          record: decoded && !expired(decoded, policy, now) ? decoded : undefined,
          raw: typeof raw === 'string' ? raw : undefined,
        } })
      }
    }),
    write: (epoch, update, signal) => run('readwrite', signal, (metas, records, meta, done) => {
      if (meta.epoch !== epoch) { done({ kind: 'stale', epoch: meta.epoch }); return }
      const now = Math.max(Date.now(), meta.clock)
      const nextMeta = { epoch, clock: now }
      // Each row charge includes a comma; the first row has no leading comma.
      const overhead = byteLength(JSON.stringify([[namespace, nextMeta], []])) - 1
      const rowCharge = (key: string, raw: string) => byteLength(JSON.stringify([[namespace, key], raw])) + 1
      const candidate = update.type === 'put' ? { ...update.record, savedAt: now, lastUsedAt: now } : undefined
      if (candidate) {
        const raw = JSON.stringify(candidate)
        if (byteLength(raw) > 65_536 || overhead + rowCharge(candidate.key, raw) > policy.maxBytes) {
          done({ kind: 'ok', value: false })
          return
        }
      }
      const apply = () => scan(records, (rows) => {
        const valid = new Map<string, SavedOccurrence>()
        const original = new Map(rows.map(row => [row.key, row.raw]))
        for (const row of rows) {
          const decoded = decodeOccurrence(row.raw, namespace, row.key, now)
          if (decoded && !expired(decoded, policy, now)) valid.set(row.key, decoded)
        }
        const key = update.type === 'put' ? update.record.key : update.key
        if (candidate) {
          valid.set(key, candidate)
        } else if (update.type !== 'put' && original.get(key) === update.expected) {
          const prior = valid.get(key)
          if (update.type === 'delete') valid.delete(key)
          else if (prior) valid.set(key, { ...prior, lastUsedAt: now })
        }
        const encoded = new Map<string, string>()
        const charged = [...valid].map(([id, row]) => {
          const raw = JSON.stringify(row)
          encoded.set(id, raw)
          return { key: id, used: row.lastUsedAt, saved: row.savedAt, bytes: rowCharge(id, raw) }
        })
        const kept = retainByBudget(charged, policy, overhead)
        for (const old of original.keys()) if (!kept.has(old)) records.delete([namespace, old])
        for (const id of kept) {
          const raw = encoded.get(id)
          if (raw === undefined) throw new Error('Retained occurrence is missing its encoded record')
          if (raw !== original.get(id)) records.put(raw, [namespace, id])
        }
        metas.put(nextMeta, namespace)
        done({ kind: 'ok', value: update.type !== 'put' || kept.has(key) })
      })
      if (update.type === 'put') {
        apply()
      } else {
        const current = records.get([namespace, update.key])
        current.onsuccess = () => {
          if (current.result === update.expected) apply()
          else done({ kind: 'ok', value: false })
        }
      }
    }),
    clear: (epoch, signal) => run('readwrite', signal, (metas, records, meta, done) => {
      if (epoch !== undefined && meta.epoch !== epoch) { done({ kind: 'stale', epoch: meta.epoch }); return }
      const next = meta.epoch + 1
      records.delete(range)
      metas.put({ epoch: next, clock: Math.max(Date.now(), meta.clock) }, namespace)
      done({ kind: 'ok', value: next })
    }),
    close() {
      for (const transaction of active) {
        try { transaction.abort() } catch (_error) { /* Already ended. */ }
      }
      db.close()
    },
  }
  db.onversionchange = storage.close
  return storage
}

/**
 * Bind IndexedDB, control markers, broadcast and browser lifecycle to one namespace.
 * @param page - Owning document window.
 * @param namespace - Non-secret deployment domain.
 * @param policy - Validated Host limits.
 * @param database - IndexedDB name and broadcast channel prefix.
 * @returns External capabilities used by the occurrence repository.
 */
export function browserPersistence(
  page: Window, namespace: string, policy: PersistencePolicy, database = 'dsh.intelligent-ui.occurrences',
): PersistenceEnvironment {
  return {
    now: Date.now,
    token: () => page.crypto.randomUUID(),
    readMarker: key => page.sessionStorage.getItem(key),
    placeMarker: (key, marker) => page.sessionStorage.setItem(key, marker),
    removeMarker: key => page.sessionStorage.removeItem(key),
    open: signal => new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error('Aborted persistence open')); return }
      const request = page.indexedDB.open(database, 1)
      let done = false
      const timer = setTimeout(() => fail(), policy.persistenceTimeoutMs)
      function stop() {
        done = true
        clearTimeout(timer)
        signal.removeEventListener('abort', fail)
      }
      function fail() {
        if (done) return
        stop()
        reject(new Error('Intelligent UI persistence is unavailable'))
      }
      signal.addEventListener('abort', fail, { once: true })
      request.onblocked = fail
      request.onerror = fail
      request.onupgradeneeded = () => {
        if (done || signal.aborted) { request.transaction?.abort(); return }
        request.result.createObjectStore(META)
        request.result.createObjectStore(RECORDS)
      }
      request.onsuccess = () => {
        if (done || signal.aborted) { request.result.close(); return }
        stop()
        try { resolve(nativeStorage(request.result, namespace, policy)) }
        catch (error) { request.result.close(); reject(error) }
      }
    }),
    listen: (name, callback) => {
      const channel = new BroadcastChannel(database + ':' + name)
      channel.onmessage = callback
      return { publish: () => channel.postMessage('epoch'), close: () => channel.close() }
    },
    page: (hide, show) => {
      const restore = (event: PageTransitionEvent) => { if (event.persisted) show() }
      page.addEventListener('pagehide', hide)
      page.addEventListener('pageshow', restore)
      return () => {
        page.removeEventListener('pagehide', hide)
        page.removeEventListener('pageshow', restore)
      }
    },
    hash: async (source) => {
      const digest = await page.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
      return Array.from(new Uint8Array(digest), item => item.toString(16).padStart(2, '0')).join('')
    },
  }
}
