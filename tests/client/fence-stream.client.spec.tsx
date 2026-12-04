// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FenceSurface } from '../../src/client/FenceSurface.tsx'
import { createOccurrenceRepository, occurrenceKey, type DocumentFrame, type PreferenceEdit } from '../../src/client/occurrence-state.ts'
import type { OccurrenceStorage } from '../../src/client/occurrence-storage.ts'
import type { SavedOccurrence } from '../../src/client/occurrence-persistence.ts'

vi.mock('../../src/client/components.tsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/client/components.tsx')>()
  function ThrowInLayout(): ReactNode {
    useLayoutEffect(() => { throw new Error('layout fixture') }, [])
    return null
  }
  return {
    ...original,
    renderStatement: ((context, statement) => {
      if (statement.id === 'root' && context.source.includes('throw-render')) throw new Error('render fixture')
      if (statement.id === 'root' && context.source.includes('throw-layout')) return <ThrowInLayout />
      return original.renderStatement(context, statement)
    }) satisfies typeof original.renderStatement,
  }
})

const slider = 'root = Slider("rate", "Rate", 0, 10, 1, 2)'
function fence(source: string, streaming = true, interrupted = false) {
  return <FenceSurface lang="dsh-ui-v1" source={source} streaming={streaming} interrupted={interrupted} />
}

async function tick(ms = 0) {
  await act(async () => { vi.advanceTimersByTime(ms) })
}

const phase = () => document.querySelector('[data-iui-phase]')?.getAttribute('data-iui-phase')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('B05C per-fence stream', () => {
  it('combines the latest source without extending the fixed window and flushes the final sample', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ui = render(fence('r'))
    expect(phase()).toBe('pending')
    await tick(50)
    ui.rerender(fence(slider))
    await tick(49)
    expect(screen.queryByRole('slider')).toBeNull()
    await tick(1)
    expect(phase()).toBe('rendering')
    const input = screen.getByRole<HTMLInputElement>('slider')
    input.focus()
    fireEvent.change(input, { target: { value: '3' } })
    expect(input.value).toBe('3')
    ui.rerender(fence(slider + '\nx=Te'))
    await tick(100)
    expect(screen.getByRole('slider')).toBe(input)
    expect(document.querySelector('[data-iui-role="pending-source"] pre')?.textContent).toBe(slider + '\nx=Te')
    ui.rerender(fence(slider + '\n#'))
    await tick(100)
    expect(phase()).toBe('failed')
    expect(screen.getByRole('slider')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('3')
    ui.rerender(fence(slider.replace('Rate', 'Final'), false))
    expect(phase()).toBe('settled')
    expect(screen.getByRole('slider', { name: 'Final' })).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('3')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retains the accepted view on cancellation and drops the unmounted timer under StrictMode', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ui = render(<StrictMode>{fence(slider)}</StrictMode>)
    await tick(100)
    const input = screen.getByRole<HTMLInputElement>('slider')
    input.focus()
    fireEvent.change(input, { target: { value: '4' } })
    const schedule = vi.spyOn(globalThis, 'setTimeout')
    const cancel = vi.spyOn(globalThis, 'clearTimeout')
    ui.rerender(<StrictMode>{fence(slider + '\nx=Te')}</StrictMode>)
    const windows = schedule.mock.calls.flatMap((call, i) => call[1] === 100 ? [schedule.mock.results[i]?.value] : [])
    expect(windows).toHaveLength(1)
    ui.rerender(<StrictMode>{fence(slider + '\nx=Te', false, true)}</StrictMode>)
    expect(phase()).toBe('interrupted')
    expect(screen.getByRole('slider')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('4')
    expect(cancel).toHaveBeenCalledWith(windows[0])
    schedule.mockClear()
    ui.rerender(<StrictMode>{fence(slider)}</StrictMode>)
    const unmounted = schedule.mock.calls.flatMap((call, i) => call[1] === 100 ? [schedule.mock.results[i]?.value] : [])
    expect(unmounted).toHaveLength(1)
    ui.unmount()
    expect(cancel).toHaveBeenCalledWith(unmounted[0])
    await tick(100)
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it.each(['render', 'layout'])('does not commit a candidate after a %s failure', async (stage) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const other = <FenceSurface lang="dsh-ui-v1" source='root = Text("second fence")' />
    const ui = render(<StrictMode><p>ordinary text</p>{fence(slider)}{other}</StrictMode>)
    await tick(100)
    const input = screen.getByRole<HTMLInputElement>('slider')
    fireEvent.change(input, { target: { value: '4' } })
    ui.rerender(<StrictMode><p>ordinary text</p>{fence('root = Text("throw-' + stage + '")')}{other}</StrictMode>)
    await tick(100)
    expect(phase()).toBe('failed')
    expect(screen.getByRole<HTMLInputElement>('slider').value).toBe('4')
    expect(screen.getByText('ordinary text')).toBeDefined()
    expect(screen.getByText('second fence')).toBeDefined()
    ui.rerender(<StrictMode><p>ordinary text</p>{fence(slider.replace('Rate', 'Restored'), false)}{other}</StrictMode>)
    expect(phase()).toBe('settled')
    expect(screen.getByRole<HTMLInputElement>('slider', { name: 'Restored' }).value).toBe('4')
  })
})

it('B05CF shows the existing waiting hint with the same accepted controls until references arrive', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const other = <FenceSurface lang="dsh-ui-v1" source='root = Text("independent")' />
  const view = (source: string, streaming = true) => <><p>ordinary</p>{fence(source, streaming)}{other}</>
  const ui = render(view(slider))
  await tick(100)
  const input = screen.getByRole<HTMLInputElement>('slider')
  input.focus()
  fireEvent.change(input, { target: { value: '3' } })
  const pending = slider + '\nextra = Stack([missing])'
  ui.rerender(view(pending))
  await tick(100)
  expect(phase()).toBe('pending')
  expect(screen.getByText('正在准备界面…')).toBeDefined()
  expect(document.querySelector('[data-iui-role="pending-source"] pre')?.textContent).toBe(pending)
  expect(screen.getByRole('slider')).toBe(input)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('3')
  expect(screen.getByText('ordinary')).toBeDefined()
  expect(screen.getByText('independent')).toBeDefined()
  const complete = pending + '\nmissing = Text("available")'
  ui.rerender(view(complete))
  await tick(100)
  expect(phase()).toBe('rendering')
  expect(screen.queryByText('正在准备界面…')).toBeNull()
  ui.rerender(view(complete, false))
  expect(phase()).toBe('settled')
  expect(screen.getByRole('slider')).toBe(input)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('3')
})

function persistenceHarness() {
  const coordinates = { namespace: 'fixture', sessionId: 'session', turn: 1, step: 1, bodyIndex: 0, offset: 0 }
  const key = occurrenceKey(coordinates)!
  const digest = (source: string) => createHash('sha256').update(source).digest('hex')
  let marker: string | null = null
  let saved: SavedOccurrence | undefined
  const storage: OccurrenceStorage = {
    epoch: async () => ({ kind: 'ok', value: 0 }),
    read: async () => ({ kind: 'ok', value: { record: saved, raw: saved === undefined ? undefined : JSON.stringify(saved) } }),
    write: vi.fn<OccurrenceStorage['write']>(async (_epoch, mutation) => {
      if (mutation.type === 'put') saved = mutation.record
      return { kind: 'ok', value: true }
    }),
    clear: async () => { saved = undefined; return { kind: 'ok', value: 1 } },
    close() {},
  }
  const repository = createOccurrenceRepository({
    namespace: coordinates.namespace,
    policy: { maxEntries: 100, maxBytes: 5_242_880, ttlDays: 30, persistenceTimeoutMs: 3000 },
    environment: {
      now: () => 1234,
      token: () => 'fixture',
      readMarker: () => marker,
      placeMarker: (_key, value) => { marker = value },
      removeMarker: () => { marker = null },
      open: async () => storage,
      listen: () => ({ publish() {}, close() {} }),
      page: () => () => {},
      hash: async source => digest(source),
    },
  })
  const commit = (frame: DocumentFrame) => repository.commit(key, frame)
  const edit = (frame: DocumentFrame, change: PreferenceEdit) => repository.edit(key, frame, change)
  const settled = (frame: DocumentFrame) => repository.settle(key, frame)
  function View({ source, streaming, interrupted = false }: { source: string; streaming: boolean; interrupted?: boolean }) {
    const occurrences = repository.hooks.occurrences
    const value = useSyncExternalStore(occurrences.subscribe, occurrences.getSnapshot).get(key)
    useLayoutEffect(() => repository.attach(key), [])
    return <FenceSurface {...coordinates} lang="dsh-ui-v1" source={source} streaming={streaming}
      interrupted={interrupted} shared={{ value, commit, edit, settled }} />
  }
  return { View, storage, repository, digest, key, saved: () => saved }
}

describe('B05DF2 FenceSurface persistence integration', () => {
  it('saves a real field gesture when the same rendered frame receives a complete settled sample', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fx = persistenceHarness()
    const ui = render(<fx.View source={slider} streaming />)
    await tick(100)
    const input = screen.getByRole<HTMLInputElement>('slider')
    input.focus()
    fireEvent.change(input, { target: { value: '3' } })
    await tick()
    expect(phase()).toBe('rendering')
    expect(fx.storage.write).not.toHaveBeenCalled()
    ui.rerender(<fx.View source={slider} streaming={false} />)
    await tick()
    expect(phase()).toBe('settled')
    expect(screen.getByRole('slider')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('3')
    expect(fx.storage.write).toHaveBeenCalledExactlyOnceWith(0, {
      type: 'put', record: expect.objectContaining({
        key: fx.key, sourceSHA256: fx.digest(slider), fields: [['rate', 'Slider', 3]],
      }),
    }, expect.any(AbortSignal))
    expect(fx.saved()?.fields[0]?.[2]).toBe(3)
    ui.unmount()
    await fx.repository.dispose()
  })

  it('keeps the durable record through running, failed and interrupted edits on the same control', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fx = persistenceHarness()
    const ui = render(<fx.View source={slider} streaming={false} />)
    await tick()
    const input = screen.getByRole<HTMLInputElement>('slider')
    input.focus()
    fireEvent.change(input, { target: { value: '3' } })
    await tick()
    const saved = fx.saved()
    expect(saved?.fields[0]?.[2]).toBe(3)

    const samples = [
      { source: slider, streaming: true, phase: 'rendering', value: '4' },
      { source: slider + '\n#', streaming: true, phase: 'failed', value: '5' },
      { source: slider + '\nx=Te', streaming: false, interrupted: true, phase: 'interrupted', value: '6' },
    ] as const
    for (const { phase: expected, value, ...sample } of samples) {
      ui.rerender(<fx.View {...sample} />)
      await tick(100)
      expect(phase()).toBe(expected)
      expect(screen.getByRole('slider')).toBe(input)
      expect(document.activeElement).toBe(input)
      fireEvent.change(input, { target: { value } })
      await tick()
      expect(input.value).toBe(value)
      expect(fx.saved()).toBe(saved)
      expect(fx.storage.write).toHaveBeenCalledTimes(1)
    }
    ui.unmount()
    await fx.repository.dispose()
  })
})
