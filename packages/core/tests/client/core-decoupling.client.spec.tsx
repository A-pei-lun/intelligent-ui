// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserPersistence, BUILT_IN, createOccurrenceRepository, createRepairLedger,
  createSnapshotStore, FenceSurface, type ActionHost, type OccurrenceStorage,
} from '@a-pei-lun/intelligent-ui-core/client'
import type { PersistencePolicy } from '@a-pei-lun/intelligent-ui-core/runtime-config'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Snapshot store', () => {
  it('compares with Object.is and updates the snapshot before notifying subscribers', () => {
    const store = createSnapshotStore(NaN)
    const first = vi.fn(() => store.getSnapshot())
    const second = vi.fn(() => store.getSnapshot())
    store.subscribe(first)
    store.subscribe(second)

    store.set(NaN)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    store.set(0)
    store.set(-0)
    expect(first.mock.results.map(result => result.value)).toEqual([0, -0])
    expect(second.mock.results.map(result => result.value)).toEqual([0, -0])
    expect(store.getSnapshot()).toBe(-0)
  })

  it('copies subscriptions for each notification and isolates listener errors', () => {
    const store = createSnapshotStore(0)
    const removed = vi.fn()
    const remaining = vi.fn()
    let unsubscribe = () => {}
    const throwing = vi.fn(() => {
      unsubscribe()
      unsubscribe()
      throw new Error('Subscriber failed')
    })
    store.subscribe(throwing)
    unsubscribe = store.subscribe(removed)
    store.subscribe(remaining)

    expect(() => store.set(1)).not.toThrow()
    expect(removed).toHaveBeenCalledTimes(1)
    expect(remaining).toHaveBeenCalledTimes(1)

    store.set(2)
    expect(throwing).toHaveBeenCalledTimes(2)
    expect(removed).toHaveBeenCalledTimes(1)
    expect(remaining).toHaveBeenCalledTimes(2)
  })
})

const words = BUILT_IN.zh
const source = 'root = ActionButton("continue", "Continue with selection")'

function clipboardHost(writeClipboard?: ActionHost['writeClipboard']): ActionHost {
  return {
    writeClipboard,
    repairs: createRepairLedger(),
    prepareSend: () => ({ reason: 'actionReadOnly' }),
    transport: () => ({ generation: 1 }),
  }
}

async function copyPreview(actionHost?: ActionHost) {
  render(<FenceSurface lang="dsh-ui-v1" source={source} actionHost={actionHost} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Continue with selection' }))
  const text = screen.getByRole('region').querySelector('[data-iui-role="action-preview"]')?.textContent
  expect(text).toContain('Continue with selection')
  fireEvent.click(screen.getByRole('button', { name: words.actionCopy }))
  return text
}

function browserClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return () => Reflect.deleteProperty(navigator, 'clipboard')
}

describe('Fence clipboard', () => {
  it('prefers the host clipboard when it succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const restore = browserClipboard(writeText)
    const writeClipboard = vi.fn().mockResolvedValue(true)
    try {
      const text = await copyPreview(clipboardHost(writeClipboard))
      expect(await screen.findByText(words.actionCopied)).toBeDefined()
      expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(text)
      expect(writeText).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it.each([
    { outcome: 'declines', write: async () => false },
    { outcome: 'throws', write: () => { throw new Error('Host clipboard failed') } },
  ])('reports failure and retains the preview when the host $outcome', async ({ write }) => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const restore = browserClipboard(writeText)
    const writeClipboard = vi.fn(write)
    try {
      const text = await copyPreview(clipboardHost(writeClipboard))
      expect(await screen.findByText(words.actionCopyFailed)).toBeDefined()
      expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(text)
      expect(writeText).not.toHaveBeenCalled()
      expect(screen.getByRole('region').querySelector('[data-iui-role="action-preview"]')?.textContent).toBe(text)
    } finally {
      restore()
    }
  })

  describe.each([
    { host: 'no host', actionHost: undefined },
    { host: 'a host without writeClipboard', actionHost: clipboardHost() },
  ])('with $host', ({ actionHost }) => {
    it.each([
      { outcome: 'succeeds', write: async () => {}, feedback: words.actionCopied },
      {
        outcome: 'rejects',
        write: async () => { throw new Error('Clipboard permission denied') },
        feedback: words.actionCopyFailed,
      },
    ])('reports the fallback result when the browser clipboard $outcome', async ({ write, feedback }) => {
      const writeText = vi.fn(write)
      const restore = browserClipboard(writeText)
      try {
        const text = await copyPreview(actionHost)
        expect(await screen.findByText(feedback)).toBeDefined()
        expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
        expect(screen.getByRole('region').querySelector('[data-iui-role="action-preview"]')?.textContent).toBe(text)
      } finally {
        restore()
      }
    })
  })
})

const policy: PersistencePolicy = {
  maxEntries: 2, maxBytes: 65_536, ttlDays: 30, persistenceTimeoutMs: 3000,
}

describe('Persistence names', () => {
  it.each([
    { markerPrefix: undefined, expected: 'dsh.intelligent-ui.control.v1:core-test' },
    { markerPrefix: 'custom.ui:', expected: 'custom.ui:core-test' },
  ])('places and releases the $expected marker', async ({ markerPrefix, expected }) => {
    const environment = browserPersistence(window, 'core-test', policy)
    const repo = createOccurrenceRepository({
      namespace: 'core-test', policy, markerPrefix,
      environment: {
        ...environment,
        listen: () => ({ publish: () => {}, close: () => {} }),
        open: async (): Promise<OccurrenceStorage> => ({
          epoch: async () => ({ kind: 'ok', value: 0 }),
          read: async () => ({ kind: 'ok', value: { record: undefined, raw: undefined } }),
          write: async () => ({ kind: 'ok', value: true }),
          clear: async () => ({ kind: 'ok', value: 1 }),
          close: () => {},
        }),
      },
    })
    try {
      await waitFor(() => expect(repo.hooks.persistence.getSnapshot()).toBe('ready'))
      expect(window.sessionStorage.getItem(expected)).toBeTruthy()
    } finally {
      await repo.dispose()
    }
    expect(window.sessionStorage.getItem(expected)).toBeNull()
  })

  it.each([
    { database: undefined, expected: 'dsh.intelligent-ui.occurrences' },
    { database: 'custom-ui-db', expected: 'custom-ui-db' },
  ])('uses $expected for IndexedDB and broadcast channels', async ({ database, expected }) => {
    const open = vi.fn(() => ({}))
    const channelOpened = vi.fn()
    const close = vi.fn()
    vi.stubGlobal('indexedDB', { open })
    vi.stubGlobal('BroadcastChannel', class {
      constructor(name: string) { channelOpened(name) }
      close = close
    })

    const environment = browserPersistence(window, 'core-test', policy, database)
    const abort = new AbortController()
    const opening = environment.open(abort.signal)
    abort.abort()
    await expect(opening).rejects.toThrow()

    expect(open).toHaveBeenCalledExactlyOnceWith(expected, 1)
    environment.listen('core-test', () => {}).close()
    expect(channelOpened).toHaveBeenCalledExactlyOnceWith(expected + ':core-test')
    expect(close).toHaveBeenCalledOnce()
  })
})

it('ships core CSS without settings selectors or host tokens that require host styles', () => {
  const moduleUrl = import.meta.url
  const css = readFileSync(new URL('../../src/client/intelligent.css', moduleUrl), 'utf8')
  expect(css).not.toContain('.iui-settings')
  expect(css).not.toMatch(/var\(\s*--dsw-alias-[\w-]+\s*\)/)
})
