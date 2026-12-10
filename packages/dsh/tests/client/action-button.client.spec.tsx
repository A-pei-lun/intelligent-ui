// @vitest-environment jsdom
/** Explicit fence actions through the preflight renderer and the registered session seat. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useSyncExternalStore, type ComponentType } from 'react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { apply, FenceSurface, BUILT_IN, type ActionHost, type FenceSurfaceProps } from '../../src/client/index.ts'
import { createRepairLedger, useFenceActions } from '@a-pei-lun/intelligent-ui-core/client'

const zh = BUILT_IN.zh
const SLOT = 'conversation.chat.markdown.fence'
const CLEAR_SLOT = 'settings.general.group.data.item'
const SESSION = 'original' as PropsRuntime<typeof SLOT>['sessionId']
const SINGLE = 'root = ActionButton("continue", "Send follow-up")'
const BROKEN = 'root = UnknownWidget("original source")'
const owner = { lang: 'dsh-ui-v1', sessionId: SESSION, namespace: 'test', turn: 1, step: 2, bodyIndex: 0, offset: 10 }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function harness(send = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined), timeoutMs?: number) {
  const connection = createSnapshotStore<ReturnType<ActionHost['transport']>>({ generation: 1 })
  const repairs = createRepairLedger()
  const host: ActionHost = {
    repairs,
    prepareSend: () => ({ send }),
    transport: connection.getSnapshot,
    watchTransport: connection.subscribe,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
  return { host, send, connection, repairs }
}

async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

async function mount(source = SINGLE, actionHost?: ActionHost, extra?: Partial<FenceSurfaceProps>) {
  const props = (next: string, overrides?: Partial<FenceSurfaceProps>) => ({
    ...owner, source: next, ...(actionHost ? { actionHost } : {}), ...extra, ...overrides,
  })
  const view = render(<FenceSurface {...props(source)} />)
  await settle()
  return {
    ...view,
    async show(next: string, overrides?: Partial<FenceSurfaceProps>) {
      view.rerender(<FenceSurface {...props(next, overrides)} />)
      await settle()
    },
  }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const confirm = () => button(zh.actionConfirm)
const open = (name = 'Send follow-up') => fireEvent.click(button(name))
const preview = () => screen.getByRole('region').querySelector('[data-iui-role="action-preview"]')?.textContent
const deferred = () => Promise.withResolvers<undefined>()

function stubClipboard(writeText: (text: string) => Promise<void>): void {
  const actual = navigator
  vi.stubGlobal('navigator', new Proxy(actual, {
    get: (target, prop) => prop === 'clipboard' ? { writeText } : Reflect.get(target, prop, target),
  }))
}

describe('T17 explicit prepare_followup', () => {
  it('shows and copies the exact plain-text prompt in declaration order and sends it only on confirmation', async () => {
    const { host, send } = harness()
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    stubClipboard(writeText)
    const source = [
      'root = Stack([number, choice, flag, first, second])',
      'flag = Checkbox("ok", "Flag", false)',
      'choice = Select("choice", "Choice", [{value: "a", label: "A"}, {value: "<img src=x>", label: "B"}], "a")',
      'number = Slider("count", "Count", 0, 10, 1, 4)',
      'first = ActionButton("continue", "Send follow-up", "primary")',
      'second = ActionButton("compare", "Compare <img src=x>")',
    ].join('\n')
    const view = await mount(source, host, { hasDraft: true })
    expect(button('Send follow-up').getAttribute('type')).toBe('button')
    expect(button('Send follow-up').dataset.intent).toBe('primary')
    expect(button('Compare <img src=x>').dataset.intent).toBe('secondary')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Flag' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Choice' }), { target: { value: '<img src=x>' } })
    fireEvent.change(screen.getByRole('slider', { name: 'Count' }), { target: { value: '7' } })
    open()
    open('Compare <img src=x>')
    expect(screen.getAllByRole('region')).toHaveLength(1)
    expect(screen.getByRole('region').getAttribute('aria-labelledby')).toBeTruthy()
    expect(button('Send follow-up').getAttribute('aria-expanded')).toBe('false')
    expect(button('Compare <img src=x>').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(zh.actionDraft)).toBeDefined()
    const text = preview()
    expect(text?.split('\n').slice(-3)).toEqual(['"Flag": 开启', '"Choice": "<img src=x>"', '"Count": 7'])
    expect(text).toContain('比较: "Compare <img src=x>"')
    expect(view.container.querySelector('img')).toBeNull()
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(button(zh.actionCopy))
    await settle()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(confirm())
    await settle()
    expect(send).toHaveBeenCalledExactlyOnceWith(text)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('caps each field part and the whole summary with a truncation marker', async () => {
    const label = '字'.repeat(240)
    const value = '值'.repeat(240)
    const lines = Array.from({ length: 8 }, (_, i) =>
      'c' + i + ' = Select("c' + i + '", "' + label + '", [{ value: "' + value + '", label: "Choice" }])')
    const source = ['root = Stack([a, c0, c1, c2, c3, c4, c5, c6, c7])',
      'a = ActionButton("show-details", "Send follow-up")', ...lines].join('\n')
    await mount(source)
    open()
    const [fields = ''] = preview()?.split(zh.actionControlSummary + '\n').slice(1) ?? []
    expect(fields.length).toBe(1200)
    expect(fields.endsWith(zh.actionTruncated)).toBe(true)
    const [labelPart, valuePart] = fields.split('\n')[0]?.split(': ') ?? []
    expect(labelPart).toHaveLength(160)
    expect(valuePart).toHaveLength(160)
    expect(fields).not.toContain(value)
  })

  it('fails closed in standalone rendering, contains denied clipboard access, and cancels locally', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('permission'))
    stubClipboard(writeText)
    await mount()
    open()
    const text = preview()
    fireEvent.click(confirm())
    expect(screen.getByText(zh.actionUnavailable)).toBeDefined()
    fireEvent.click(button(zh.actionCopy))
    await settle()
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
    expect(screen.getByText(zh.actionCopyFailed)).toBeDefined()
    expect(preview()).toBe(text)
    fireEvent.click(button(zh.actionCancel))
    expect(screen.queryByRole('region')).toBeNull()
  })
})

describe('T18 live gates and acknowledgement', () => {
  it('invalidates a preview after a stream transition even when the final source matches again', async () => {
    const { host, send } = harness()
    const view = await mount(SINGLE, host)
    open()
    const text = preview()
    await view.show(SINGLE, { streaming: true })
    expect(button('Send follow-up').disabled).toBe(true)
    expect(screen.getByText(zh.actionNotSettled)).toBeDefined()
    await view.show(SINGLE)
    expect(screen.getByText(zh.actionStale)).toBeDefined()
    expect(confirm().disabled).toBe(true)
    expect(preview()).toBe(text)
    fireEvent.click(confirm())
    expect(send).not.toHaveBeenCalled()
    open()
    expect(confirm().disabled).toBe(false)
    await view.show('root = ActionButton("refine", "New label")')
    expect(confirm().disabled).toBe(true)
    expect(preview()).toBe(text)
  })

  it('rejects interrupted and missing session actions and keeps a readable preview where applicable', async () => {
    const { host, send } = harness()
    const view = await mount(SINGLE, host)
    open()
    await view.show(SINGLE, { interrupted: true })
    expect(button('Send follow-up').disabled).toBe(true)
    expect(confirm().disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()
    await view.show(SINGLE, { sessionId: '' })
    open()
    fireEvent.click(confirm())
    expect(screen.getByText(zh.actionSessionMissing)).toBeDefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('blocks offline and changed generations, including browser offline without a connection service', async () => {
    const { host, send, connection } = harness()
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    await mount(SINGLE, host)
    open()
    const text = preview()
    online.mockReturnValue(false)
    fireEvent.click(confirm())
    expect(screen.getByText(zh.actionOffline)).toBeDefined()
    online.mockReturnValue(true)
    connection.set({ generation: 2 })
    fireEvent.click(confirm())
    expect(screen.getByText(zh.actionConnectionChanged)).toBeDefined()
    expect(send).not.toHaveBeenCalled()
    expect(preview()).toBe(text)
  })

  it('uses a synchronous submission lock and clears its timer/listener on acknowledgement', async () => {
    const pending = deferred()
    const { send, host } = harness(vi.fn(() => pending.promise), 80)
    vi.useFakeTimers()
    const remove = vi.spyOn(window, 'removeEventListener')
    await mount(SINGLE, host)
    open()
    const target = confirm()
    act(() => {
      target.click()
      target.click()
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(confirm().disabled).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    pending.resolve(undefined)
    await settle()
    expect(screen.queryByRole('region')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(remove).toHaveBeenCalledWith('offline', expect.any(Function))
  })

  it.each(['timeout', 'offline', 'generation', 'abort'] as const)('keeps a %s outcome unknown without resubmitting', async (event) => {
    const pending = deferred()
    const { send, host, connection } = harness(vi.fn(() => pending.promise), 70)
    vi.useFakeTimers()
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    await mount(SINGLE, host)
    open()
    const text = preview()
    fireEvent.click(confirm())
    if (event === 'timeout') act(() => { vi.advanceTimersByTime(70) })
    if (event === 'offline') {
      online.mockReturnValue(false)
      fireEvent(window, new Event('offline'))
      online.mockReturnValue(true)
    }
    if (event === 'generation') act(() => { connection.set({ generation: 2 }) })
    if (event === 'abort') pending.reject(new DOMException('aborted', 'AbortError'))
    await settle()
    expect(screen.getByText(zh.actionUncertain)).toBeDefined()
    expect(confirm().disabled).toBe(true)
    expect(button('Send follow-up').disabled).toBe(true)
    expect(preview()).toBe(text)
    expect(vi.getTimerCount()).toBe(0)
    fireEvent.click(confirm())
    pending.resolve(undefined)
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(screen.getByText(zh.actionUncertain)).toBeDefined()
    fireEvent.click(button(zh.actionClose))
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('clears an in-flight timeout on unmount and ignores eventual fulfillment', async () => {
    const pending = deferred()
    const { send, host } = harness(vi.fn(() => pending.promise), 25)
    vi.useFakeTimers()
    const view = await mount(SINGLE, host)
    open()
    fireEvent.click(confirm())
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
    pending.resolve(undefined)
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('T23 action error containment', () => {
  it.each(['sync', 'async'] as const)('keeps editable neighboring input after a definite %s rejection and retries by hand', async (mode) => {
    const error = new Error('controlled rejection')
    const send = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    if (mode === 'sync') send.mockImplementationOnce(() => { throw error })
    else send.mockRejectedValueOnce(error)
    const { host } = harness(send)
    render(<input aria-label="Composer" defaultValue="Draft" />)
    await mount(SINGLE, host)
    open()
    const text = preview()
    fireEvent.click(confirm())
    await settle()
    expect(screen.getByText(zh.actionSendFailed)).toBeDefined()
    expect(preview()).toBe(text)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Composer' })
    fireEvent.change(input, { target: { value: 'Draft edited' } })
    expect(input.value).toBe('Draft edited')
    expect(send).toHaveBeenCalledTimes(1)
    fireEvent.click(confirm())
    await settle()
    expect(send.mock.calls).toEqual([[text], [text]])
  })

  it('contains exceptions while reading the public fields and constructing a preview', () => {
    const index = new Map([
      ['button', { id: 'button', component: 'ActionButton', args: [{ kind: 'string', value: 'continue' }, { kind: 'string', value: 'Go' }] }],
      ['field', { id: 'field', component: 'Checkbox', args: [{ kind: 'string', value: 'ok' }, { kind: 'string', value: 'Flag' }] }],
    ] as const)
    const { host, send } = harness()
    function ThrowingSeat() {
      const actions = useFenceActions({
        revision: { index, ready: true, source: SINGLE, repair: undefined },
        copy: key => zh[key], host, hasDraft: false, sessionId: SESSION,
      })
      return <>
        <button type="button" onClick={() => actions.buttons.open({ id: 'button', action: 'continue', label: 'Go' }, 'button', () => {
          throw new Error('field read failed')
        })}>Go</button>
        {actions.panel}
      </>
    }
    render(<ThrowingSeat />)
    fireEvent.click(button('Go'))
    expect(screen.getByText(zh.actionPreparationFailed)).toBeDefined()
    expect(screen.queryByRole('region')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })
})

describe('T25 one manual repair per final fingerprint', () => {
  it('only offers repair when finally failed, never sends on replay, and uses the full source after the preview cutoff', async () => {
    const { host, send } = harness()
    const brokenSource = (tail: string) => 'root = UnknownWidget("' + 'N'.repeat(1000) + tail + '")'
    const source = brokenSource('original')
    const first = await mount(source, host, { streaming: true })
    expect(screen.queryByRole('button', { name: zh.repairTitle })).toBeNull()
    await first.show(source, { interrupted: true })
    expect(screen.queryByRole('button', { name: zh.repairTitle })).toBeNull()
    await first.show(source, { streaming: false })
    await first.show(source, { streaming: false })
    expect(send).not.toHaveBeenCalled()
    open(zh.repairTitle)
    const text = preview()
    expect(text).toContain(zh.repairText)
    expect(text).toMatch(/[A-Z_]{4,}:/)
    expect(text).toContain(zh.actionTruncated)
    expect(text).not.toContain('original')
    fireEvent.click(confirm())
    await settle()
    expect(send).toHaveBeenCalledExactlyOnceWith(text)
    expect(button(zh.repairTitle).disabled).toBe(true)
    first.unmount()
    const replay = await mount(source, host)
    expect(button(zh.repairTitle).disabled).toBe(true)
    expect(screen.getByText(zh.repairUsed)).toBeDefined()
    await replay.show(brokenSource('different after cutoff'))
    expect(button(zh.repairTitle).disabled).toBe(false)
    open(zh.repairTitle)
    fireEvent.click(confirm())
    await settle()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('never sends from repeated render errors or a cold remount', async () => {
    const { host, send } = harness()
    const source = 'root = Metric("Missing", "")'
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const translate = (key: string): string => {
      if (key === 'unknown') throw new Error('render fixture')
      return BUILT_IN.en[key as keyof typeof BUILT_IN.en] ?? key
    }
    try {
      const first = await mount(source, host, { translate })
      expect(screen.getByText(/RENDER_FAILED/)).toBeDefined()
      expect(button(BUILT_IN.en.repairTitle).disabled).toBe(false)
      first.unmount()
      await mount(source, host, { translate })
      expect(screen.getByText(/RENDER_FAILED/)).toBeDefined()
      expect(screen.queryByRole('region')).toBeNull()
      expect(send).not.toHaveBeenCalled()
    } finally {
      report.mockRestore()
    }
  })

  it('keeps the same fingerprint locked after timeout across mounts, including simultaneous repair cards', async () => {
    const pending = deferred()
    const { host, send } = harness(vi.fn(() => pending.promise), 60)
    vi.useFakeTimers()
    const first = await mount(BROKEN, host)
    const second = await mount(BROKEN, host)
    const a = within(first.container)
    const b = within(second.container)
    fireEvent.click(a.getByRole('button', { name: zh.repairTitle }))
    fireEvent.click(b.getByRole('button', { name: zh.repairTitle }))
    fireEvent.click(a.getByRole('button', { name: zh.actionConfirm }))
    fireEvent.click(b.getByRole('button', { name: zh.actionConfirm }))
    expect(send).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(60) })
    expect(a.getByText(zh.actionUncertain)).toBeDefined()
    first.unmount()
    second.unmount()
    await mount(BROKEN, host)
    expect(button(zh.repairTitle).disabled).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not consume the repair allowance on local denial or on a definite rejection', async () => {
    const send = vi.fn<(text: string) => Promise<void>>().mockRejectedValueOnce(new Error('not admitted')).mockResolvedValue(undefined)
    const { host } = harness(send)
    const prepare = vi.spyOn(host, 'prepareSend').mockReturnValueOnce({ reason: 'actionReadOnly' })
    await mount(BROKEN, host)
    open(zh.repairTitle)
    fireEvent.click(confirm())
    expect(screen.getByText(zh.actionReadOnly)).toBeDefined()
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(confirm())
    await settle()
    expect(screen.getByText(zh.actionSendFailed)).toBeDefined()
    expect(confirm().disabled).toBe(false)
    fireEvent.click(confirm())
    await settle()
    expect(prepare).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenCalledTimes(2)
    expect(button(zh.repairTitle).disabled).toBe(true)
  })
})

async function product() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      [SLOT]: { kind: 'hoc', scope: 'session' },
      [CLEAR_SLOT]: { kind: 'list', scope: 'root' },
    },
  }, (_props: PropsRenderSlots<typeof SLOT | typeof CLEAR_SLOT>) => null)
  const locale = new LocaleRuntime(ctx)
  const registerLocale = vi.spyOn(locale, 'register')
  ctx.provide('locale', locale)
  const send = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  const rootSend = vi.fn()
  ctx.provide('conversation', { send: rootSend } as never)
  const binding = createSnapshotStore<{
    removed: boolean
    subagent?: { address: { mode: string; parentSessionId: string } }
    promptError?: { op: 'send'; error: { code: string } }
  }>({
    removed: false,
  })
  const readOnly = createSnapshotStore(true)
  const access = vi.fn(() => readOnly)
  const list = createSnapshotStore<{ byId: Record<string, { retainedBy: { mainView: number } }> }>({
    byId: { [SESSION]: { retainedBy: { mainView: 1 } } },
  })
  const draft = { draft: '', attachmentIds: ['attached'] }
  const input = {
    get draftSnapshot() { return { text: draft.draft } },
    get snapshot() { return draft },
  }
  const scope = vi.fn(() => ({ get: (name: string) => name === 'conversation'
    ? { send, input: { for: () => input } } : undefined }))
  const bound = vi.fn(() => ({ session: binding }))
  ctx.provide('sessions', { list, scope, binding: bound } as never)
  ctx.provide('remoteAccess', { source: access } as never)
  const status = createSnapshotStore('connected')
  const generation = createSnapshotStore<{ id: number } | undefined>({ id: 4 })
  const listeners = new Set<() => void>()
  function tracked<T>(store: { subscribe(listener: () => void): () => void; getSnapshot(): T }) {
    return {
      getSnapshot: store.getSnapshot,
      subscribe(listener: () => void) {
        const handle = () => { listener() }
        listeners.add(handle)
        const stop = store.subscribe(handle)
        return () => { listeners.delete(handle); stop() }
      },
    }
  }
  ctx.provide('connection', { state: tracked(status), generation: tracked(generation) } as never)
  const setDraft = vi.fn()
  const insertText = vi.fn()
  function fence(source: string) {
    const entry = ctx.slots.entries(SLOT)[0]
    const inject: unknown = entry?.inject
    if (!entry || typeof inject !== 'function' || typeof entry.component !== 'function') throw new Error('Missing fence entry')
    type Occurrences = ReadonlyMap<string, unknown>
    const injected: { hooks: { occurrences: { subscribe(listener: () => void): () => void; getSnapshot(): Occurrences } } } =
      inject(SESSION)
    const { subscribe, getSnapshot } = injected.hooks.occurrences
    const useOccurrences = (select: (entries: Occurrences) => unknown) => select(useSyncExternalStore(subscribe, getSnapshot))
    const Component = entry.component as ComponentType<Record<string, unknown>>
    return createElement(Component, {
      lang: owner.lang, sessionId: SESSION, ...injected, code: source, streaming: false, useOccurrences,
      inputActions: { setDraft, insertText },
    })
  }
  return { ctx, registerLocale, send, rootSend, binding, list, scope, bound, access, readOnly, status, generation,
    listeners, draft, setDraft, insertText, fence }
}

describe('product session seat and T19 plugin lifecycle', () => {
  it('re-reads live binding, main view, session snapshot, access and connection before using only scoped send', async () => {
    const p = await product()
    const fiber = p.ctx.plugin({ apply })
    await fiber.await()
    try {
      render(p.fence(SINGLE))
      await settle()
      open()
      const words = BUILT_IN.en
      const submit = () => fireEvent.click(button(words.actionConfirm))
      const text = preview()
      expect(screen.getByText(words.actionDraft)).toBeDefined()
      const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'))
      stubClipboard(writeText)
      const fallback = vi.fn(() => false)
      Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback })
      try {
        await act(async () => { fireEvent.click(button(words.actionCopy)) })
        expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
        expect(fallback).toHaveBeenCalledExactlyOnceWith('copy')
        expect(screen.getByText(words.actionCopyFailed)).toBeDefined()
      } finally {
        Reflect.deleteProperty(document, 'execCommand')
      }
      p.draft.draft = 'keep this draft'
      p.draft.attachmentIds.length = 0
      const attached = p.list.getSnapshot()
      p.list.set({ byId: {} })
      submit()
      expect(screen.getByText(words.actionSessionMissing)).toBeDefined()
      p.list.set(attached)
      p.scope.mockReturnValueOnce(undefined as never)
      submit()
      expect(screen.getByText(words.actionSessionMissing)).toBeDefined()
      p.bound.mockReturnValueOnce(undefined as never)
      submit()
      expect(screen.getByText(words.actionSessionMissing)).toBeDefined()
      p.list.set({ byId: { [SESSION]: { retainedBy: { mainView: 0 } }, other: { retainedBy: { mainView: 1 } } } })
      submit()
      expect(screen.getByText(words.actionSessionChanged)).toBeDefined()
      p.list.set(attached)
      p.binding.set({ removed: true })
      submit()
      expect(screen.getByText(words.actionSessionClosed)).toBeDefined()
      p.binding.set({ removed: false, subagent: { address: { mode: 'continuable', parentSessionId: 'parent' } } })
      submit()
      expect(screen.getByText(words.actionSessionClosed)).toBeDefined()
      p.list.set({ byId: { ...attached.byId, parent: { retainedBy: { mainView: 1 } } } })
      p.readOnly.set(false)
      submit()
      expect(p.access).toHaveBeenCalledWith('session', SESSION, 'session/prompt')
      expect(screen.getByText(words.actionReadOnly)).toBeDefined()
      p.readOnly.set(true)
      p.status.set('disconnected')
      submit()
      expect(screen.getByText(words.actionOffline)).toBeDefined()
      p.status.set('connected')
      p.generation.set(undefined)
      submit()
      expect(screen.getByText(words.actionOffline)).toBeDefined()
      expect(preview()).toBe(text)
      expect(p.send).not.toHaveBeenCalled()
      p.generation.set({ id: 4 })
      submit()
      await settle()
      expect(p.scope).toHaveBeenLastCalledWith(SESSION)
      expect(p.send).toHaveBeenCalledExactlyOnceWith(text)
      expect(p.rootSend).not.toHaveBeenCalled()
      expect(p.setDraft).not.toHaveBeenCalled()
      expect(p.insertText).not.toHaveBeenCalled()
      expect(p.draft.draft).toBe('keep this draft')
      expect(p.listeners.size).toBe(0)
    } finally {
      cleanup()
      await fiber.dispose()
    }
  })

  it('classifies folded transport errors as unknown and tears down an in-flight dispatch on fiber disposal', async () => {
    const p = await product()
    const fiber = p.ctx.plugin({ apply })
    await fiber.await()
    try {
      const words = BUILT_IN.en
      const view = render(p.fence(SINGLE))
      await settle()
      open()
      p.send.mockImplementationOnce(async () => {
        p.binding.set({ removed: false, promptError: { op: 'send', error: { code: 'gateway/internal' } } })
        throw new Error('folded failure')
      })
      fireEvent.click(button(words.actionConfirm))
      await settle()
      expect(screen.getByText(words.actionUncertain)).toBeDefined()
      expect(p.listeners.size).toBe(0)
      fireEvent.click(button(words.actionClose))
      const pending = deferred()
      p.send.mockImplementationOnce(() => pending.promise)
      open()
      fireEvent.click(button(words.actionConfirm))
      expect(p.listeners.size).toBe(2)
      await act(async () => { await fiber.dispose() })
      expect(p.listeners.size).toBe(0)
      expect(screen.getByText(zh.actionUncertain)).toBeDefined()
      pending.resolve(undefined)
      await settle()
      expect(p.send).toHaveBeenCalledTimes(2)
      view.unmount()
    } finally {
      cleanup()
      if (p.ctx.slots.entries(SLOT).length > 0) await fiber.dispose()
    }
  })

  it('applies and disposes 20 times without duplicate entries, listener growth or automatic dispatch', async () => {
    const p = await product()
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const styleCount = document.querySelectorAll('style').length
    for (let i = 0; i < 20; i++) {
      const fiber = p.ctx.plugin({ apply })
      await fiber.await()
      expect(p.ctx.slots.entries(SLOT)).toHaveLength(1)
      expect(p.ctx.slots.entries(CLEAR_SLOT)).toHaveLength(1)
      const action = render(p.fence(SINGLE))
      const failed = render(p.fence(BROKEN))
      await settle()
      expect(within(action.container).queryByRole('region')).toBeNull()
      expect(within(failed.container).queryByRole('region')).toBeNull()
      expect(p.listeners.size).toBe(0)
      action.unmount()
      failed.unmount()
      await fiber.dispose()
      expect(p.ctx.slots.entries(SLOT)).toHaveLength(0)
      expect(p.ctx.slots.entries(CLEAR_SLOT)).toHaveLength(0)
      expect(p.listeners.size).toBe(0)
      expect(document.querySelectorAll('style')).toHaveLength(styleCount)
    }
    expect(p.registerLocale).toHaveBeenCalledTimes(20)
    expect(remove.mock.calls.filter(([event]) => event === 'offline'))
      .toEqual(add.mock.calls.filter(([event]) => event === 'offline'))
    expect(p.send).not.toHaveBeenCalled()
    expect(p.rootSend).not.toHaveBeenCalled()
  })
})
