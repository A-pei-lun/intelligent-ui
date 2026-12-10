import { describe, expect, it } from 'vitest'
import { byteLength, decodeOccurrence, expired, restoredView, retainByBudget, savedOccurrence } from '../../src/client/occurrence-persistence.ts'
import { occurrenceKey, type Occurrence } from '../../src/client/occurrence-state.ts'

const key = occurrenceKey({ namespace: 'one', sessionId: 'viewed', turn: 1, step: 1, bodyIndex: 0, offset: 0 })!
const now = 20_000
const view: Occurrence = {
  fields: new Map([['n', { kind: 'Slider', value: 3 }], ['label', { kind: 'Select', value: '本地' }]]),
  tabs: new Map([['root', { selected: 1, page: 'table' }]]),
  tables: new Map([['root/table', { columns: 'names', sort: { column: 0, direction: 'asc' }, filter: '苹果' }]]),
  removed: new Set(['old']), reset: false,
}

describe('B05D persisted records', () => {
  it('retains typed preferences and rejects poisoned, stale or incompatible records', () => {
    const record = savedOccurrence('one', key, 'a'.repeat(64), view, now)!
    const raw = JSON.stringify(record)
    expect(restoredView(decodeOccurrence(raw, 'one', key, now)!)).toEqual({ ...view, removed: new Set() })
    expect(decodeOccurrence(raw, 'other', key, now)).toBeUndefined()
    expect(decodeOccurrence(raw, 'one', key + ' ', now)).toBeUndefined()
    for (const broken of [
      { ...record, storage: 2 }, { ...record, catalog: 'invalid' }, { ...record, sourceSHA256: 'short' },
      { ...record, fields: [['n', 'Slider', '3']] }, { ...record, fields: [['constructor', 'Select', 'a']] },
      { ...record, fields: [['n', 'Slider', 3], ['n', 'Slider', 4]] },
      { ...record, savedAt: now + 10, lastUsedAt: now },
    ]) expect(decodeOccurrence(JSON.stringify(broken), 'one', key, now)).toBeUndefined()
    expect(decodeOccurrence('{"broken":', 'one', key, now)).toBeUndefined()
    expect(decodeOccurrence(raw + ' '.repeat(65_536), 'one', key, now)).toBeUndefined()
  })

  it('charges exact UTF-8, handles 100/101 and the inclusive TTL', () => {
    const cap = 5_242_880
    const entries = Array.from({ length: 101 }, (_, i) => ({ key: String(i), used: i, saved: i, bytes: 10 }))
    expect(retainByBudget(entries, { maxEntries: 100, maxBytes: cap }, 2).size).toBe(100)
    expect(retainByBudget(entries, { maxEntries: 100, maxBytes: cap }, 2).has('0')).toBe(false)
    const bytes = byteLength('苹果')
    expect(bytes).toBe(6)
    expect(retainByBudget([{ key, used: 2, saved: 1, bytes }], { maxEntries: 100, maxBytes: cap }, cap - bytes).has(key)).toBe(true)
    expect(retainByBudget([{ key, used: 2, saved: 1, bytes }], { maxEntries: 100, maxBytes: cap }, cap - bytes + 1).has(key)).toBe(false)
    const record = savedOccurrence('one', key, 'a'.repeat(64), view, now)!
    expect(expired(record, { maxEntries: 100, maxBytes: cap, ttlDays: 30, persistenceTimeoutMs: 3000 }, now + 30 * 86_400_000)).toBe(true)
  })
})


it('B05DF keeps eligible older records when the newest one exceeds empty-partition cost', () => {
  const base = savedOccurrence('one', key, 'a'.repeat(64), view, 20_000)!
  const oversized = { ...base, key: JSON.stringify(['one', 'viewed', 1, 1, 0, 2, 1, 1]),
    tables: Array.from({ length: 25 }, (_, index) => ['p' + index, '列', null, '\\"'.repeat(480)]),
  }
  const raw = JSON.stringify(oversized)
  const policy = { maxEntries: 100, maxBytes: 65_536 }
  const meta = byteLength(JSON.stringify([['one', { epoch: 1, clock: 20_000 }], []]))
  const charge = (id: string, content: string) => byteLength(JSON.stringify([['one', id], content]))
  expect(byteLength(raw)).toBeLessThanOrEqual(65_536)
  expect(decodeOccurrence(raw, 'one', oversized.key, 20_000)).toBeDefined()
  expect(meta + charge(oversized.key, raw)).toBeGreaterThan(policy.maxBytes)
  expect([...retainByBudget([
    { key: oversized.key, used: 2, saved: 2, bytes: charge(oversized.key, raw) },
    { key, used: 1, saved: 1, bytes: charge(key, JSON.stringify(base)) },
  ], policy, meta)]).toEqual([key])
})
