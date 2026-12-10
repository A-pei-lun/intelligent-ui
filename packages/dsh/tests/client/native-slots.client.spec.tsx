// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { MarkdownDelegateProvider, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { apply as applyRenderer, type ScopedStandardSourceBinding } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { BUILT_IN } from '../../src/client/index.ts'
import { loadPlatformClient } from './platform.ts'
import { DEFAULT_MANUAL_TRIGGER_PHRASE, type RuntimeConfig } from '@a-pei-lun/intelligent-ui-core/runtime-config'

const fenceSlot = 'conversation.chat.markdown.fence'
const settingsSlot = 'plugins.bundle.config'
const dataSlot = 'settings.general.group.data.item'
const packageId = '@a-pei-lun/dsh-intelligent-ui'
const slider = 'root = Slider("rate", "Rate", 0, 10, 1, 2)'
const en = BUILT_IN.en

type Client = { name: string; apply(ctx: Context): void; IMPLEMENTED: ReadonlySet<string> }
const script = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../lib/client.js'), 'utf8')
function loadClient() {
  const load = vi.fn<(row: { id: string; factory(require: typeof loadPlatformClient): Client }) => void>()
  const previous = Object.getOwnPropertyDescriptor(window, '__ModuleLoader__')
  Object.defineProperty(window, '__ModuleLoader__', { configurable: true, value: { load } })
  try {
    new Function('window', script)(window)
  } finally {
    if (previous) Object.defineProperty(window, '__ModuleLoader__', previous)
    else Reflect.deleteProperty(window, '__ModuleLoader__')
  }
  expect(load).toHaveBeenCalledExactlyOnceWith({ id: packageId, factory: expect.any(Function) })
  const require = vi.fn(loadPlatformClient)
  const client = load.mock.calls[0][0].factory(require)
  return { client, requests: require.mock.calls.map(([id]) => id).sort() }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  sessionStorage.clear()
})

it('registers and executes a platform-only Client factory through the DSH Web wrapper', () => {
  expect(script).toMatch(/^window\.__ModuleLoader__\.load\(\{\s+id: "@a-pei-lun\/dsh-intelligent-ui",\s+factory: \(require\) => \{/u)
  expect(script).toMatch(/var module = \{ exports: \{\} \};\s+var exports = module\.exports;/u)
  expect(script.trimEnd()).toMatch(/return module\.exports;\s+\}\s+\}\);$/u)
  const platform = new Set([
    'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod',
    '@tanstack/react-virtual', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit',
  ])
  const requests = Array.from(script.matchAll(/\brequire\((['"\x60])([^'"\x60]+)\1\)/gu), match => match[2]).sort()
  expect(requests.length).toBeGreaterThan(0)
  expect([...new Set(requests)]).toEqual([
    '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives/client', 'react', 'react/jsx-runtime', 'zod',
  ])
  expect(requests).toEqual(requests.filter(request => !isBuiltin(request) && platform.has(request.replace(/\/client$/u, ''))))
  expect(script.match(/\brequire\(/gu)).toHaveLength(requests.length)
  expect(script.match(/@openuidev\/react-lang|webserver\/index-inject|__DSH_INTELLIGENT_UI_|telemetry|postinstall/giu)).toBeNull()
  expect(script).toContain('@openuidev/lang-core')
  expect(script).not.toMatch(/@a-pei-lun\/intelligent-ui-core|workspace:/u)
  const { client, requests: loaded } = loadClient()
  expect(client.name).toBe('intelligent-ui')
  expect(client.apply).toBeTypeOf('function')
  expect(client.IMPLEMENTED.size).toBe(18)
  expect(loaded).toEqual(requests)
})

it('ships a manifest without workspace runtime or peer dependencies', () => {
  const manifest = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'), 'utf8'))
  expect(JSON.stringify([manifest.dependencies, manifest.peerDependencies])).not.toMatch(/workspace:|@a-pei-lun\/intelligent-ui-core/u)
})

async function fixture(settings?: ConfigForm<RuntimeConfig>) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin({ apply: applyRenderer }).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  ctx.slots.installLocale(locale)
  if (settings) ctx.provide('configForms', { get: () => settings } as never)
  const session: ScopedStandardSourceBinding = { ctx, key: 'test-session', hooks: {}, keyedHooks: {}, props: {} }
  const current = createSnapshotStore(session)
  ctx.slots.installScope('session', { current, bindingSource: () => current, renderArea: (_, { children }) => children })
  return ctx
}

it('passes metadata, quotes and reasoning through the official Markdown and fence slot', async () => {
  const ctx = await fixture()
  ctx.slots.register({ name: 'root', children: { [fenceSlot]: { kind: 'hoc', scope: 'session' } } },
    ({ renderSlot }: PropsRenderSlots<typeof fenceSlot>) => (
      <MarkdownDelegateProvider renderCode={fence => renderSlot(fenceSlot, fence, {
        entryKey: fence.lang, children: <code data-testid="original">{fence.code}</code>,
      })}>
        <MarkdownText labels={{} as MarkdownLabels}
          text={'```dsh-ui-v1 extra\n' + slider + '\n```\n\n> ```dsh-ui-v1\n> ' + slider + '\n> ```'} />
        <section data-variant="think">
          <MarkdownText labels={{} as MarkdownLabels} text={'```dsh-ui-v1\n' + slider + '\n```'} />
        </section>
      </MarkdownDelegateProvider>
    ))
  await ctx.plugin(loadClient().client).await()
  const [entry] = ctx.slots.entries(fenceSlot)
  expect(entry.options).toMatchObject({ key: 'dsh-ui-v1', id: packageId + '/fence' })
  render(ctx.slots.renderSlot('root', {}))
  expect(screen.getAllByTestId('original')).toHaveLength(3)
  expect(screen.queryByRole('slider')).toBeNull()
})

it('keeps focus and the same control through native Markdown streaming and settlement', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const ctx = await fixture()
  const opening = '```dsh-ui-v1\n' + slider + '\n'
  let update: (value: { text: string; streaming: boolean }) => void = () => {}
  const labels = {} as MarkdownLabels
  ctx.slots.register({ name: 'root', children: { [fenceSlot]: { kind: 'hoc', scope: 'session' } } },
    function Root({ renderSlot }: PropsRenderSlots<typeof fenceSlot>) {
      const [frame, setFrame] = useState({ text: opening, streaming: true })
      update = setFrame
      return <MarkdownDelegateProvider renderCode={fence => renderSlot(fenceSlot, fence, {
        entryKey: fence.lang, children: <pre>{fence.code}</pre>,
      })}>
        <MarkdownText labels={labels} {...frame} />
      </MarkdownDelegateProvider>
    })
  await ctx.plugin(loadClient().client).await()
  render(ctx.slots.renderSlot('root', {}))
  await act(async () => vi.advanceTimersByTime(100))
  const control = screen.getByRole<HTMLInputElement>('slider')
  control.focus()
  fireEvent.change(control, { target: { value: '7' } })
  const extended = opening + 'caption = Text("updated")\n'
  await act(async () => update({ text: extended, streaming: true }))
  await act(async () => vi.advanceTimersByTime(100))
  expect(screen.getByRole('slider')).toBe(control)
  expect(document.activeElement).toBe(control)
  await act(async () => update({ text: extended + '```', streaming: false }))
  expect(screen.getByRole('slider')).toBe(control)
  expect(document.activeElement).toBe(control)
  expect(control.value).toBe('7')
})

function configForm(overrides: Partial<ConfigFormSnapshot<RuntimeConfig>> = {}) {
  const source = createSnapshotStore<ConfigFormSnapshot<RuntimeConfig>>({
    status: 'ready', revision: 1, writable: true, value: undefined, base: {}, user: {},
    ...overrides,
  })
  const mutate = vi.fn<ConfigForm<RuntimeConfig>['mutate']>(async (ops, revision) => {
    const snapshot = source.getSnapshot()
    if (revision === undefined || revision !== snapshot.revision) return false
    const value = { ...snapshot.value, ...Object.fromEntries(ops.flatMap(op =>
      op.op === 'set' ? [[op.path[0], op.value]] : [])) } as RuntimeConfig
    source.set({ ...snapshot, value, revision: revision + 1 })
    return true
  })
  return { ...source, mutate, set: async () => false, unset: async () => false }
}

function registerSettingsPage(ctx: Context) {
  ctx.slots.register({ name: 'root', children: { [settingsSlot]: { kind: 'keyed', scope: 'root' } } },
    ({ renderSlot }: PropsRenderSlots<typeof settingsSlot>) => renderSlot(settingsSlot, { view: 'page' }, { entryKey: packageId }))
}

function provideSettings(ctx: Context, settings: ConfigForm<RuntimeConfig>) {
  return ctx.plugin({ apply(scope: Context) {
    scope.provide('configForms', { get: () => settings } as never)
  } })
}

it('recovers mounted slots when configForms arrives and is replaced', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const ctx = await fixture()
  let setCode: (code: string) => void = () => {}
  ctx.slots.register({ name: 'root', children: {
    [settingsSlot]: { kind: 'keyed', scope: 'root' },
    [fenceSlot]: { kind: 'hoc', scope: 'session' },
  } }, function Root({ renderSlot }: PropsRenderSlots<typeof settingsSlot | typeof fenceSlot>) {
    const [code, update] = useState(slider)
    setCode = update
    return <>
      {renderSlot(settingsSlot, { view: 'page' }, { entryKey: packageId })}
      {renderSlot(fenceSlot, { lang: 'dsh-ui-v1', code, streaming: true }, { entryKey: 'dsh-ui-v1' })}
    </>
  })
  await ctx.plugin(loadClient().client).await()
  render(ctx.slots.renderSlot('root', {}))
  const auto = () => screen.getByRole<HTMLButtonElement>('switch', { name: en.settingsAuto })
  const save = () => screen.getByRole<HTMLButtonElement>('button', { name: en.settingsSave })
  expect(screen.getByText(en.settingsUnavailable)).toBeDefined()
  expect(auto().disabled).toBe(true)
  await act(async () => vi.advanceTimersByTime(100))
  const control = screen.getByRole('slider')

  const runtime = (streamUpdateMs: number): RuntimeConfig => ({
    mode: 'manual', resumeMode: 'manual', manualTriggerPhrase: DEFAULT_MANUAL_TRIGGER_PHRASE, streamUpdateMs,
    persistence: { maxEntries: 100, maxBytes: 5_242_880, ttlDays: 30, persistenceTimeoutMs: 3000 },
  })
  const first = configForm({ value: runtime(25) })
  const get = vi.fn(() => first)
  const provider = ctx.plugin({ apply(scope: Context) { scope.provide('configForms', { get } as never) } })
  await act(async () => { await provider.await() })
  expect(get).toHaveBeenCalledWith('intelligent-ui')
  expect(auto().disabled).toBe(false)
  fireEvent.click(auto())
  await act(async () => { fireEvent.click(save()) })
  expect(first.mutate).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([{ op: 'set', path: ['mode'], value: 'auto' }]), 1)
  await act(async () => setCode(slider.replace('"Rate"', '"First rate"')))
  await act(async () => vi.advanceTimersByTime(24))
  expect(screen.getByRole('slider', { name: 'Rate' })).toBe(control)
  await act(async () => vi.advanceTimersByTime(1))
  expect(screen.getByRole('slider', { name: 'First rate' })).toBe(control)

  fireEvent.click(auto())
  expect(save().disabled).toBe(false)
  await act(async () => { await provider.dispose() })
  expect(auto().disabled).toBe(true)
  const second = configForm({ value: runtime(40), revision: 7 })
  await act(async () => { await provideSettings(ctx, second).await() })
  expect(auto().disabled).toBe(false)
  expect(save().disabled).toBe(true)
  fireEvent.click(auto())
  await act(async () => { fireEvent.click(save()) })
  expect(first.mutate).toHaveBeenCalledTimes(1)
  expect(second.mutate).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([{ op: 'set', path: ['mode'], value: 'auto' }]), 7)
  await act(async () => setCode(slider.replace('"Rate"', '"Second rate"')))
  await act(async () => vi.advanceTimersByTime(39))
  expect(screen.getByRole('slider', { name: 'First rate' })).toBe(control)
  await act(async () => vi.advanceTimersByTime(1))
  expect(screen.getByRole('slider', { name: 'Second rate' })).toBe(control)
})

it('updates an already mounted fence when the active locale changes', async () => {
  const ctx = await fixture()
  ctx.slots.register({ name: 'root', children: { [fenceSlot]: { kind: 'hoc', scope: 'session' } } },
    ({ renderSlot }: PropsRenderSlots<typeof fenceSlot>) => renderSlot(fenceSlot, {
      lang: 'dsh-ui-v1', code: 'root = UnknownWidget()', streaming: false,
    }, { entryKey: 'dsh-ui-v1' }))
  await ctx.plugin(loadClient().client).await()
  ctx.locale.setLocale('en')
  const view = render(ctx.slots.renderSlot('root', {}))
  const fence = view.container.querySelector('[data-iui-phase]')
  const title = screen.getByText(en.errorTitle)
  await act(async () => ctx.locale.setLocale('zh'))
  expect(screen.getByText(BUILT_IN.zh.errorTitle)).toBe(title)
  expect(view.container.querySelector('[data-iui-phase]')).toBe(fence)
  await act(async () => ctx.locale.setLocale('en'))
  expect(screen.getByText(en.errorTitle)).toBe(title)
})

it('disables settings when the namespace is unavailable despite writable being true', async () => {
  const settings = configForm({ status: 'unavailable', writable: true, value: undefined, revision: undefined })
  const ctx = await fixture(settings)
  registerSettingsPage(ctx)
  await ctx.plugin(loadClient().client).await()
  render(ctx.slots.renderSlot('root', {}))
  const auto = screen.getByRole<HTMLButtonElement>('switch', { name: en.settingsAuto })
  const pause = screen.getByRole<HTMLButtonElement>('switch', { name: en.settingsPause })
  const phrase = screen.getByRole<HTMLInputElement>('textbox', { name: en.settingsPhrase })
  const save = screen.getByRole<HTMLButtonElement>('button', { name: en.settingsSave })
  expect([auto.disabled, pause.disabled, phrase.disabled, save.disabled]).toEqual([true, true, true, true])
  expect(screen.getAllByRole('status').map(status => status.textContent)).toContain(en.settingsUnavailable)
  fireEvent.click(auto)
  fireEvent.click(pause)
  fireEvent.click(save)
  fireEvent.submit(save.form!)
  expect(settings.mutate).not.toHaveBeenCalled()
})

it('saves through the plugin details slot, remembers the paused mode, validates and clears', async () => {
  const settings = configForm()
  const ctx = await fixture(settings)
  ctx.slots.register({ name: 'root', children: {
    [settingsSlot]: { kind: 'keyed', scope: 'root' },
    [dataSlot]: { kind: 'list', scope: 'root' },
  } }, ({ renderSlot }: PropsRenderSlots<typeof settingsSlot | typeof dataSlot>) => <>
    <article data-testid="details">{renderSlot(settingsSlot, { view: 'page' }, { entryKey: packageId })}</article>
    <aside>{renderSlot(dataSlot, {})}</aside>
  </>)
  const plugin = ctx.plugin(loadClient().client)
  await plugin.await()
  const view = render(ctx.slots.renderSlot('root', {}))
  const details = () => within(screen.getByTestId('details'))
  const auto = () => details().getByRole('switch', { name: en.settingsAuto })
  const pause = () => details().getByRole('switch', { name: en.settingsPause })
  const phrase = () => details().getByRole<HTMLInputElement>('textbox', { name: en.settingsPhrase })
  const save = async () => act(async () => { fireEvent.click(details().getByRole('button', { name: en.settingsSave })) })
  expect(ctx.slots.entries(dataSlot)[0]?.options.id).toBe('intelligent-ui-local-state')
  expect(auto().getAttribute('aria-checked')).toBe('false')
  expect(phrase().value).toBe(DEFAULT_MANUAL_TRIGGER_PHRASE)
  expect(details().getByText(en.modeManual)).toBeDefined()
  fireEvent.click(auto())
  await save()
  expect(settings.mutate.mock.calls[0]).toEqual([expect.arrayContaining([{ op: 'set', path: ['mode'], value: 'auto' }]), 1])
  expect(details().getByText(en.modeAuto)).toBeDefined()
  fireEvent.click(auto())
  await save()
  expect(settings.getSnapshot().value?.mode).toBe('manual')
  fireEvent.click(auto())
  await save()
  fireEvent.click(pause())
  await save()
  expect(settings.getSnapshot().value?.mode).toBe('off')
  expect(details().getByText(en.modeOff)).toBeDefined()
  view.unmount()
  render(ctx.slots.renderSlot('root', {}))
  fireEvent.click(pause())
  await save()
  expect(settings.getSnapshot().value?.mode).toBe('auto')
  const before = settings.mutate.mock.calls.length
  for (const invalid of [' ', 'x'.repeat(121), 'bad\u007fword']) {
    fireEvent.change(phrase(), { target: { value: invalid } })
    expect(phrase().getAttribute('aria-invalid')).toBe('true')
    await save()
  }
  fireEvent.change(phrase(), { target: { value: 'valid one line' } })
  expect(fireEvent.paste(phrase(), { clipboardData: { getData: () => 'first\nsecond' } })).toBe(false)
  expect(phrase().getAttribute('aria-invalid')).toBe('true')
  await save()
  expect(settings.mutate).toHaveBeenCalledTimes(before)
  fireEvent.click(details().getByRole('button', { name: en.settingsDiscard }))
  expect(phrase().value).toBe(DEFAULT_MANUAL_TRIGGER_PHRASE)
  await act(async () => { fireEvent.click(details().getByRole('button', { name: en.clearLocal })) })
  expect(details().getByText(en.persistenceClearFailed)).toBeDefined()
  const css = document.querySelector(`style[data-plugin="${packageId}"]`)?.textContent
  expect(css).toContain('.iui-settings')
  expect(css).toMatch(/\.iui-table td\s*\{[^}]*overflow-wrap:\s*break-word/u)
  await act(async () => { await plugin.dispose() })
  expect(document.querySelector(`style[data-plugin="${packageId}"]`)).toBeNull()
})
