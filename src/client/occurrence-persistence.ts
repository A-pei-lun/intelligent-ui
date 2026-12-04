import { CATALOG_VERSION, PROTOCOL_VERSION, catalogHash } from '../spec/index.ts'
import type { PersistencePolicy } from '../runtime-config.ts'
import type { CommittedFence, Occurrence, TableSort } from './occurrence-state.ts'

/** The v1 storage payload and key format. */
export const STORAGE_VERSION = 1
/** The current in-memory occurrence key version. */
export const STATE_VERSION = 1
const MAX_RECORD_BYTES = 65_536
const DAY = 86_400_000
const fingerprint = catalogHash()

type FieldRow = readonly [string, 'Slider', number] | readonly [string, 'Select', string] | readonly [string, 'Checkbox', boolean]
type TabRow = readonly [string, number, string]
type TableRow = readonly [string, string, TableSort | null, string]

/** The JSON representation of one settled occurrence. */
export interface SavedOccurrence {
  readonly key: string
  readonly namespace: string
  readonly protocol: number
  readonly state: number
  readonly storage: number
  readonly catalog: string
  readonly fingerprint: string
  readonly sourceSHA256: string
  readonly savedAt: number
  readonly lastUsedAt: number
  readonly fields: readonly FieldRow[]
  readonly tabs: readonly TabRow[]
  readonly tables: readonly TableRow[]
}

/**
 * Measure exact UTF-8 bytes.
 * @param value - Encoded content.
 * @returns UTF-8 byte count.
 */
export function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function shortText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && byteLength(value) <= limit
}

function identifier(value: unknown, limit: number): value is string {
  return shortText(value, limit) && value.length > 0 && !/[\u0000-\u001f\u007f]/u.test(value)
}

function uint(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validKey(key: string, namespace: string, digest: string): boolean {
  if (!identifier(namespace, 256) || !shortText(key, 2048)) return false
  try {
    const parts: unknown = JSON.parse(key)
    if (!Array.isArray(parts) || parts[0] !== namespace || !identifier(parts[1], 256) || JSON.stringify(parts) !== key) return false
    if (parts.length === 6) {
      return typeof parts[2] === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(parts[2])
        && parts[3] === digest && parts[4] === PROTOCOL_VERSION && parts[5] === STATE_VERSION
    }
    return parts.length === 8 && parts.slice(2, 6).every(uint) && parts[6] === PROTOCOL_VERSION && parts[7] === STATE_VERSION
  } catch (_error) {
    return false
  }
}

/** A native Markdown fence has no stable position. Key its verified final content. */
export function surfaceStorageKey(namespace: string, sessionId: string, surfaceId: string, digest: string): string | undefined {
  const key = JSON.stringify([namespace, sessionId, surfaceId, digest, PROTOCOL_VERSION, STATE_VERSION])
  return /^[a-f0-9]{64}$/u.test(digest) && validKey(key, namespace, digest) ? key : undefined
}

function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function tupleRows<T>(value: unknown, validate: (row: unknown[]) => row is unknown[] & T): value is T[] {
  if (!Array.isArray(value)) return false
  const keys = new Set<string>()
  for (const row of value) {
    if (!Array.isArray(row) || !identifier(row[0], 2048) || ['__proto__', 'constructor', 'prototype'].includes(row[0])
      || keys.has(row[0]) || !validate(row)) return false
    keys.add(row[0])
  }
  return true
}

function fieldRow(row: unknown[]): row is unknown[] & FieldRow {
  if (row.length !== 3 || typeof row[0] !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(row[0])) return false
  switch (row[1]) {
    case 'Slider': return typeof row[2] === 'number' && Number.isFinite(row[2])
    case 'Select': return shortText(row[2], 4096)
    case 'Checkbox': return typeof row[2] === 'boolean'
    default: return false
  }
}

function tabRow(row: unknown[]): row is unknown[] & TabRow {
  return row.length === 3 && uint(row[1]) && shortText(row[2], 8192)
}

function tableRow(row: unknown[]): row is unknown[] & TableRow {
  const sort = row[2]
  return row.length === 4 && shortText(row[1], 8192) && shortText(row[3], 1024)
    && (sort === null || exactObject(sort, ['column', 'direction']) && uint(sort.column) && (sort.direction === 'asc' || sort.direction === 'desc'))
}

/**
 * Decode the external storage value once, with bounded JSON input.
 * @param raw - The encoded IDB record.
 * @param namespace - Live document namespace.
 * @param key - Actual record key.
 * @param now - Current clock in milliseconds.
 * @returns The checked record if compatible.
 */
export function decodeOccurrence(raw: unknown, namespace: string, key: string, now: number): SavedOccurrence | undefined {
  if (!shortText(raw, MAX_RECORD_BYTES)) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    if (!exactObject(value, ['key','namespace','protocol','state','storage','catalog','fingerprint','sourceSHA256','savedAt','lastUsedAt','fields','tabs','tables'])
      || value.key !== key || value.namespace !== namespace || value.protocol !== PROTOCOL_VERSION
      || value.state !== STATE_VERSION || value.storage !== STORAGE_VERSION || value.catalog !== CATALOG_VERSION
      || value.fingerprint !== fingerprint || typeof value.sourceSHA256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sourceSHA256)
      || !validKey(key, namespace, value.sourceSHA256)
      || !uint(value.savedAt) || !uint(value.lastUsedAt) || value.savedAt > value.lastUsedAt || value.lastUsedAt > now + DAY
      || !tupleRows(value.fields, fieldRow) || !tupleRows(value.tabs, tabRow) || !tupleRows(value.tables, tableRow)) return undefined
    return {
      key, namespace, protocol: PROTOCOL_VERSION, state: STATE_VERSION, storage: STORAGE_VERSION,
      catalog: CATALOG_VERSION, fingerprint, sourceSHA256: value.sourceSHA256, savedAt: value.savedAt, lastUsedAt: value.lastUsedAt,
      fields: value.fields, tabs: value.tabs, tables: value.tables,
    }
  } catch (_error) {
    return undefined
  }
}

function sorted<T>(map: ReadonlyMap<string, T>): [string, T][] {
  return [...map].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
}

/**
 * Encode only the current JSON-safe preference view.
 * @param namespace - Live document namespace.
 * @param key - Stable occurrence key.
 * @param sourceSHA256 - Hash of the committed full source.
 * @param view - Current preference snapshot.
 * @param now - Saver clock.
 * @returns The bounded record if eligible.
 */
export function savedOccurrence(
  namespace: string,
  key: string,
  sourceSHA256: string,
  view: Occurrence,
  now: number,
): SavedOccurrence | undefined {
  const raw = JSON.stringify({
    key, namespace, protocol: PROTOCOL_VERSION, state: STATE_VERSION, storage: STORAGE_VERSION,
    catalog: CATALOG_VERSION, fingerprint, sourceSHA256, savedAt: now, lastUsedAt: now,
    fields: sorted(view.fields).map(([name, f]) => [name, f.kind, f.value]),
    tabs: sorted(view.tabs).map(([id, t]) => [id, t.selected, t.page]),
    tables: sorted(view.tables).map(([id, t]) => [id, t.columns, t.sort, t.filter]),
  })
  return decodeOccurrence(raw, namespace, key, now)
}

/**
 * Project decoded preferences back into maps for reconciliation.
 * @param record - Decoded record.
 * @returns A candidate view for the validated current document.
 */
export function restoredView(record: SavedOccurrence): Occurrence {
  return {
    fields: new Map(record.fields.map(([key, kind, value]) => [key, { kind, value }])),
    tabs: new Map(record.tabs.map(([key, selected, page]) => [key, { selected, page }])),
    tables: new Map(record.tables.map(([key, columns, sort, filter]) => [key, { columns, sort, filter }])),
    removed: new Set(), reset: false,
  }
}

/**
 * Retain newest eligible entries with deterministic ties and exact JSON accounting.
 * @param entries - Records with timestamp and charged bytes.
 * @param policy - Namespace budget.
 * @param metadataBytes - Serialized metadata and wrapper.
 * @returns Keys retained by the budget.
 */
export function retainByBudget(
  entries: readonly { key: string; used: number; saved: number; bytes: number }[],
  policy: Pick<PersistencePolicy, 'maxBytes' | 'maxEntries'>, metadataBytes: number,
): ReadonlySet<string> {
  const newest = [...entries].sort((a, b) => b.used - a.used || b.saved - a.saved || (a.key < b.key ? -1 : a.key === b.key ? 0 : 1))
  const keys = new Set<string>()
  let bytes = metadataBytes
  for (const entry of newest) {
    if (metadataBytes + entry.bytes > policy.maxBytes) continue
    if (keys.size === policy.maxEntries || bytes + entry.bytes > policy.maxBytes) break
    bytes += entry.bytes
    keys.add(entry.key)
  }
  return keys
}

/**
 * Expiry uses an equality-inclusive TTL.
 * @param record - Saved occurrence.
 * @param policy - Time-to-live policy.
 * @param now - Effective namespace clock.
 * @returns Whether the record has expired.
 */
export function expired(record: SavedOccurrence, policy: PersistencePolicy, now: number): boolean {
  return now - record.lastUsedAt >= policy.ttlDays * DAY
}

/**
 * Measure the retained in-memory record's charged representation.
 * @param key - Occurrence index key.
 * @param record - Cold candidate.
 * @returns Logical UTF-8 cost, including all retained view and rule data.
 */
export function coldCost(key: string, record: CommittedFence): number {
  return byteLength(JSON.stringify([key, record], (_key, value: unknown) => {
    if (value instanceof Map || value instanceof Set) return [...value]
    return value
  }))
}
