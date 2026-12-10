/** Host prompt lifecycle, catalog conformance, and durable model request history. */

import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  buildCatalogDocument,
  CATALOG_VERSION,
  catalogHash,
  FORBIDDEN_CALLABLES,
  FORBIDDEN_PROPERTIES,
  getComponent,
  LIMITS,
  PROTOCOL_MARKER,
  PROTOCOL_VERSION,
  renderCatalogPrompt,
  validateComponentCall,
  type CatalogDocument,
} from '../../src/spec/index.ts'
import {
  createUserMessage, LlmAdapter,
  type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk, type SystemPromptUpdate, type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as plugin from '../../src/index.ts'

const SECTION = plugin.INTELLIGENT_UI_PROMPT_SECTION
const DEFAULT_TRIGGER = '请用交互视图'
const MANUAL = { mode: 'manual', manualTriggerPhrase: DEFAULT_TRIGGER } as const
const ROUTE = { provider: 'recording', model: 'test' }

async function promptContext(includeHarnessIdentity = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeHarnessIdentity } })
  return ctx
}

describe('native volatile configuration', () => {
  it('defaults to manual and exposes five live settings', () => {
    expect(plugin.Config.type).toBe('object')
    expect(Object.entries(plugin.Config.dict ?? {}).map(([key, schema]) => [key, schema.meta.volatile]))
      .toEqual([['mode', true], ['resumeMode', true], ['manualTriggerPhrase', true], ['streamUpdateMs', true], ['persistence', true]])
    const live = plugin.Config()
    expect(Object.keys(live)).toEqual(Object.keys(plugin.Config.dict ?? {}))
    expect(live.mode.get()).toBe('manual')
    expect(live.manualTriggerPhrase.get()).toBe(DEFAULT_TRIGGER)
    expect(live.resumeMode.get()).toBe('manual')
    expect(live.streamUpdateMs.get()).toBe(100)
    expect(live.persistence.get()).toEqual({
      maxEntries: 100, maxBytes: 5_242_880, ttlDays: 30, persistenceTimeoutMs: 3000,
    })
  })

  it.each(['视', '视'.repeat(120)])('trims the phrase at its length boundaries', async (phrase) => {
    const result = await plugin.Config['~standard'].validate({ manualTriggerPhrase: '  ' + phrase + '  ' })
    if (!('value' in result)) throw new Error('Missing resolved config')
    expect((result.value as ReturnType<typeof plugin.Config>).manualTriggerPhrase.get()).toBe(phrase)
  })

  it.each([
    [null, /config must be an object/u],
    [[], /config must be an object/u],
    [{ mode: 'invalid' }, /mode must be/u],
    [{ mode: 4 }, /mode must be/u],
    [{ mode: null }, /mode must be/u],
    [{ manualTriggerPhrase: '  ' }, /1\.\.120/u],
    [{ manualTriggerPhrase: 'a\nb' }, /single line/u],
    [{ manualTriggerPhrase: 'a\rb' }, /single line/u],
    [{ manualTriggerPhrase: 'a\u2028b' }, /single line/u],
    [{ manualTriggerPhrase: 'a\u2029b' }, /single line/u],
    [{ manualTriggerPhrase: 'a\u007fb' }, /control/u],
    [{ manualTriggerPhrase: 'x'.repeat(121) }, /1\.\.120/u],
    [{ manualTriggerPhrase: 4 }, /single line/u],
    [{ manualTriggerPhrase: null }, /single line/u],
    [{ streamUpdateMs: 15 }, /streamUpdateMs/u],
    [{ streamUpdateMs: 1001 }, /streamUpdateMs/u],
    [{ streamUpdateMs: 16.5 }, /streamUpdateMs/u],
    [{ streamUpdateMs: '100' }, /streamUpdateMs/u],
    [{ streamUpdateMs: null }, /integer/u],
    [{ persistence: null }, /persistence must be an object/u],
    [{ persistence: { maxEntries: 101 } }, /maxEntries/u],
    [{ persistence: { maxBytes: 1 } }, /maxBytes/u],
    [{ persistence: { ttlDays: 0 } }, /ttlDays/u],
    [{ persistence: { persistenceTimeoutMs: 100 } }, /persistenceTimeoutMs/u],
    [{ persistence: { maxEntries: null } }, /integer/u],
    [{ resumeMode: 'off' }, /resumeMode must be/u],
  ])('rejects invalid config %j through the standard validator', async (raw, diagnostic) => {
    const result = await plugin.Config['~standard'].validate(raw)
    expect(result.issues?.[0]?.message).toMatch(diagnostic)
  })

  it('rejects malformed config during real Cordis activation', async () => {
    const ctx = await promptContext()
    const baseline = (await ctx.systemPrompt.assemble()).sections
    const raw = { mode: 'manual', manualTriggerPhrase: '\n' } as const
    await expect(Promise.resolve(ctx.plugin(plugin, raw))).rejects.toThrow(/manualTriggerPhrase.*single line/u)
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(baseline)
  })
})

describe('Host prompt lifecycle', () => {
  it('mounts one manual section by default and disposes it with the fiber', async () => {
    const ctx = await promptContext()
    const baseline = (await ctx.systemPrompt.assemble()).sections
    const fiber = await ctx.plugin(plugin, {})
    expect((await ctx.systemPrompt.assemble()).sections.filter(section => section.name === SECTION))
      .toEqual([{ name: SECTION, order: 9100, interpolate: false, text: manualPrompt().text }])
    await fiber.dispose()
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(baseline)
  })

  it('keeps the registry and rendered text identical to baseline on an off mount', async () => {
    const ctx = await promptContext()
    const baseline = await ctx.systemPrompt.assemble()
    const changes = vi.fn()
    ctx.on('system-prompt/change', changes)
    const fiber = await ctx.plugin(plugin, { mode: 'off' })
    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.sections).toEqual(baseline.sections)
    expect(renderPrompt(assembly)).toBe(renderPrompt(baseline))
    expect(plugin.buildIntelligentUiPrompt({ ...MANUAL, mode: 'off' })).toBeNull()
    await fiber.dispose()
    expect(changes).not.toHaveBeenCalled()
  })

  it('commits manual, auto and off updates on the same Loader fiber', async () => {
    const ctx = await promptContext()
    await ctx.plugin(Loader)
    ctx.loader.builtins['intelligent-ui'] = plugin
    const baseline = await ctx.systemPrompt.assemble()
    const id = await ctx.loader.create({ name: 'cordis:intelligent-ui', config: {} })
    const entry = ctx.loader.resolve(id)
    const fiber = entry.fiber!
    await fiber.await()

    const live = fiber.effectiveConfig as plugin.LiveConfig
    const notifications = vi.fn()
    fiber.ctx.on('loader/volatile-update', notifications)
    const sections = async () => (await ctx.systemPrompt.assemble()).sections.filter(section => section.name === SECTION)

    expect((await sections()).map(section => section.text)).toEqual([manualPrompt().text])
    await entry.update({ config: { mode: 'manual', manualTriggerPhrase: '  新口令  ' } })
    expect((await sections()).map(section => section.text))
      .toEqual([manualPrompt({ mode: 'manual', manualTriggerPhrase: '新口令' }).text])
    expect(live.manualTriggerPhrase.get()).toBe('新口令')

    await entry.update({ config: { mode: 'off', manualTriggerPhrase: 'bad\nphrase' } })
    expect(live.mode.get()).toBe('manual')
    expect(notifications).toHaveBeenCalledTimes(1)
    expect(await sections()).toHaveLength(1)

    await entry.update({ config: { mode: 'auto', streamUpdateMs: 16, persistence: { maxEntries: 4 } } })
    expect((await sections()).map(section => section.text)).toEqual([
      plugin.buildIntelligentUiPrompt({ ...MANUAL, mode: 'auto' })?.text,
    ])
    expect(live.streamUpdateMs.get()).toBe(16)
    expect(live.persistence.get().maxEntries).toBe(4)
    expect(live.persistence.get().ttlDays).toBe(30)
    expect(notifications).toHaveBeenLastCalledWith([
      ['mode'], ['manualTriggerPhrase'], ['streamUpdateMs'], ['persistence'],
    ])

    await entry.update({ config: { mode: 'off' } })
    const off = await ctx.systemPrompt.assemble()
    expect(off.sections).toEqual(baseline.sections)
    expect(renderPrompt(off)).toBe(renderPrompt(baseline))
    expect(live.streamUpdateMs.get()).toBe(100)
    expect(live.persistence.get().maxEntries).toBe(100)

    await entry.update({ config: { mode: 'manual' } })
    expect((await sections()).map(section => section.text)).toEqual([manualPrompt().text])
    expect(entry.fiber).toBe(fiber)
    expect(fiber.effectiveConfig).toBe(live)
    await fiber.dispose()
    expect(await sections()).toEqual([])
  })
})

describe('section placement and interpolation', () => {
  it('keeps the same section for equivalent and unrelated live updates and clears it on disposal', async () => {
    const ctx = await promptContext()
    await ctx.plugin(Loader)
    ctx.loader.builtins['intelligent-ui'] = plugin
    const baseline = await ctx.systemPrompt.assemble()
    const id = await ctx.loader.create({ name: 'cordis:intelligent-ui', config: {} })
    const entry = ctx.loader.resolve(id)
    const fiber = entry.fiber!
    await fiber.await()

    const mounted = await ctx.systemPrompt.assemble()
    expect(mounted.sections.filter(section => section.name === SECTION)).toHaveLength(1)
    const register = vi.spyOn(ctx.systemPrompt, 'section')
    onTestFinished(() => { register.mockRestore() })
    const changes = vi.fn()
    ctx.on('system-prompt/change', changes)
    const updates = vi.fn()
    fiber.ctx.on('loader/volatile-update', updates)

    await entry.update({ config: {
      mode: 'manual', manualTriggerPhrase: '  ' + DEFAULT_TRIGGER + '  ',
      streamUpdateMs: 200, persistence: { maxEntries: 25 },
    } })
    expect(updates).toHaveBeenCalledExactlyOnceWith([['streamUpdateMs'], ['persistence']])
    fiber.ctx.emit('loader/volatile-update', [['mode']])
    expect(updates).toHaveBeenLastCalledWith([['mode']])
    expect(register).not.toHaveBeenCalled()
    expect(changes).not.toHaveBeenCalled()
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(mounted.sections)

    await fiber.dispose()
    const disposed = await ctx.systemPrompt.assemble()
    expect(disposed.sections).toEqual(baseline.sections)
    expect(renderPrompt(disposed)).toBe(renderPrompt(baseline))
    expect(changes).toHaveBeenCalledOnce()
  })

  it('registers once at 9100, keeps literal braces, and removes the section when the fiber unloads', async () => {
    const ctx = await promptContext()
    const anchors = ['DELIVERABLE_FILE_REFERENCES', 'STRUCTURED_OUTPUT', 'HARNESS_SOURCE'] as const
    for (const name of anchors) {
      ctx.systemPrompt.section({ name, order: ctx.systemPrompt.getSectionOrder(name), text: name })
    }
    ctx.systemPrompt.section({ name: 'before-ui', order: 9099, text: 'Before UI' })
    ctx.systemPrompt.section({ name: 'after-ui', order: 9101, text: 'After UI' })
    const baseline = await ctx.systemPrompt.assemble()
    const phrase = '交互演示 {{not_a_var}}'
    const expected = manualPrompt({ mode: 'manual', manualTriggerPhrase: phrase })
    const initialFiber = await ctx.plugin(plugin, { mode: 'manual', manualTriggerPhrase: phrase })
    const assembly = await ctx.systemPrompt.assemble()
    const placements: readonly string[] = [anchors[0], 'before-ui', SECTION, 'after-ui', anchors[1], anchors[2]]
    expect(assembly.sections.filter(section => placements.includes(section.name)).map(section => section.name))
      .toEqual(placements)
    expect(assembly.sections.find(section => section.name === SECTION))
      .toEqual({ name: SECTION, order: 9100, interpolate: false, text: expected.text })
    expect(renderPrompt(assembly)).toContain(phrase)

    await initialFiber.dispose()
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(baseline.sections)
    const remounted = await ctx.plugin(plugin, { mode: 'manual', manualTriggerPhrase: phrase })
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(assembly.sections)
    await remounted.dispose()
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(baseline.sections)
  })
})

function manualPrompt(config: plugin.ResolvedConfig = MANUAL, doc?: CatalogDocument) {
  const prompt = plugin.buildIntelligentUiPrompt(config, doc)
  if (prompt === null) throw new Error('Expected a manual prompt snapshot')
  return prompt
}

/** Lower the canonical examples' literals and record their unquoted reference tokens. */
function exampleArguments(text: string) {
  const references: string[] = []
  const properties: string[] = []
  const json = text.replaceAll(/("(?:[^"\\]|\\.)*")(\s*:)?|([a-z][A-Za-z0-9_]*)/gu,
    (match: string, quoted: string | undefined, colon: string | undefined, identifier: string | undefined) => {
      if (quoted !== undefined && colon !== undefined) {
        const key: unknown = JSON.parse(quoted)
        if (typeof key !== 'string') throw new Error('Expected a string property name')
        properties.push(key)
      }
      if (identifier === undefined || ['true', 'false', 'null'].includes(identifier)) return match
      references.push(identifier)
      return JSON.stringify(identifier)
    })
  const args: unknown = JSON.parse('[' + json + ']')
  if (!Array.isArray(args)) throw new Error('Expected a positional array')
  return { args, references, properties }
}

function assertCanonicalExample(source: string, expectedCalls: readonly string[]): void {
  const edges = new Map<string, string[]>()
  const calls: string[] = []
  for (const [index, line] of source.split('\n').entries()) {
    const match = /^([a-z][A-Za-z0-9_]*) = ([A-Za-z]+)\((.*)\)$/u.exec(line)
    const [, id, component, input] = match ?? []
    if (id === undefined || component === undefined || input === undefined) {
      throw new Error('Invalid canonical statement: ' + line)
    }
    if (index === 0) expect(id).toBe('root')
    expect(edges.has(id)).toBe(false)
    const { args, references, properties } = exampleArguments(input)
    expect(FORBIDDEN_CALLABLES).not.toContain(component)
    expect(getComponent(component)).toBeDefined()
    for (const property of properties) expect(FORBIDDEN_PROPERTIES).not.toContain(property)
    for (const ref of references) expect(FORBIDDEN_PROPERTIES).not.toContain(ref)
    expect(validateComponentCall(component, args), line).toEqual({ ok: true })
    edges.set(id, references)
    calls.push(component)
  }
  expect(calls).toEqual(expectedCalls)
  expect(edges.size).toBeLessThanOrEqual(LIMITS.maxNodes)
  expect(Buffer.byteLength(source)).toBeLessThanOrEqual(LIMITS.maxFenceBytes)

  const checked = new Set<string>()
  function visit(id: string, path: readonly string[]): void {
    expect(path).not.toContain(id)
    if (checked.has(id)) return
    const refs = edges.get(id)
    if (refs === undefined) throw new Error('Undeclared reference: ' + id)
    for (const ref of refs) visit(ref, [...path, id])
    checked.add(id)
  }
  visit('root', [])
  expect(checked.size).toBe(edges.size)
}

describe('generated prompt', () => {
  it('embeds the complete shared catalog and its metadata', () => {
    const snapshot = manualPrompt()
    expect(snapshot).toMatchObject({
      mode: 'manual',
      protocolMarker: PROTOCOL_MARKER,
      protocolVersion: PROTOCOL_VERSION,
      catalogVersion: CATALOG_VERSION,
      catalogHash: catalogHash(),
    })
    expect(snapshot.text).toContain([
      SECTION,
      'mode=manual',
      'protocol=' + PROTOCOL_MARKER,
      'protocolVersion=' + String(PROTOCOL_VERSION),
      'catalogVersion=' + CATALOG_VERSION,
      'catalogHash=' + catalogHash(),
    ].join('\n'))
    expect(snapshot.text).toContain('Components (18):')
    expect(snapshot.text).toContain(renderCatalogPrompt())
    expect(snapshot.text).toContain('Bind: m = offset + slider * scale')
    expect(manualPrompt()).toEqual(snapshot)
  })

  it('tracks removed and changed signatures and altered limits on the provided catalog', () => {
    const doc = buildCatalogDocument()
    const changedSummary = 'A distinct Surface summary for the catalog test.'
    const mutated: CatalogDocument = {
      ...doc,
      limits: { ...doc.limits, maxNodes: LIMITS.maxNodes - 1 },
      components: doc.components.filter(component => component.name !== 'Stack').map(component =>
        component.name === 'Surface' ? { ...component, summary: changedSummary } : component),
    }
    const previous = manualPrompt()
    const current = manualPrompt(MANUAL, mutated)
    expect(current.catalogHash).toBe(catalogHash(mutated))
    expect(current.catalogHash).not.toBe(previous.catalogHash)
    expect(current.text).toContain('catalogHash=' + current.catalogHash)
    expect(current.text).not.toContain('catalogHash=' + previous.catalogHash)
    expect(current.text).toContain(renderCatalogPrompt(mutated))
    expect(current.text).toContain('Components (17):')
    expect(current.text).toMatch(/^    Surface\([^\n]+\) - A distinct Surface summary for the catalog test\./mu)
    expect(current.text).not.toMatch(/^    Stack\(/mu)
    expect(current.text).toContain(String(mutated.limits.maxNodes) + ' nodes')
    expect(current.text).not.toContain(String(LIMITS.maxNodes) + ' nodes')
  })

  it('publishes exactly two valid examples and the manual, tutorial, and safety rules', () => {
    const { text } = manualPrompt()
    const blocks = [...text.matchAll(/^```dsh-ui-v1\n([\s\S]*?)\n```$/gmu)]
      .map(match => match[1] ?? '')
    expect(blocks).toHaveLength(2)
    expect(blocks).toEqual(plugin.CANONICAL_PROMPT_EXAMPLES.map(example => example.source))
    const [comparison, calculation] = blocks
    if (comparison === undefined || calculation === undefined) throw new Error('Missing canonical examples')
    assertCanonicalExample(comparison, ['Surface', 'Note', 'Comparison'])
    assertCanonicalExample(calculation, ['Surface', 'Note', 'Slider', 'Metric'])
    expect(calculation).toContain('"slider": seats')
    expect(Buffer.byteLength(comparison) + Buffer.byteLength(calculation)).toBeLessThanOrEqual(LIMITS.maxAnswerBytes)
    expect(blocks.length).toBeLessThanOrEqual(LIMITS.maxFencesPerAnswer)
    expect(text).toContain(DEFAULT_TRIGGER)
    expect(text).toContain('only when the current user request includes the trigger phrase')
    expect(text).toContain('questions without the trigger phrase, answer in plain text or normal Markdown')
    expect(text).toContain('outer four-backtick text code block')
    expect(text).toContain('Label demo data explicitly')
    expect(text).toContain('Never use Query, Mutation, eval')
  })
})

interface RecordedCall {
  readonly request: GenerateOptions
  readonly events: readonly SessionEvent[] | undefined
}

/** Captures the real adapter input and the durable event prefix at that request. */
class RecordingAdapter extends LlmAdapter {
  readonly calls: RecordedCall[] = []
  session?: Session

  constructor(private readonly systemPromptUpdate: SystemPromptUpdate | undefined) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider, id: model, name: model,
      ...this.systemPromptUpdate === undefined ? {} : { systemPromptUpdate: this.systemPromptUpdate },
    })
  }

  async * stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push({ request, events: this.session?.snapshotEvents() })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function createLoop(route: SystemPromptUpdate | undefined, mode?: plugin.IntelligentUiMode) {
  // Suppress the unrelated identity prompt so the off comparison can reuse the same user message id byte for byte.
  const ctx = await promptContext(mode === 'manual')
  const adapter = new RecordingAdapter(route)
  ctx.llm.registerAdapter([ROUTE.provider], adapter)
  if (mode !== undefined) await ctx.plugin(plugin, { mode })
  const harness = await mountAgentLoopTestHarness(ctx)
  return { ctx, harness, adapter }
}

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

async function send(agent: Agent, adapter: RecordingAdapter, message: UserMessage) {
  adapter.session = agent.session
  const index = adapter.calls.length
  agent.followup(message)
  await agent.whenIdle()
  expect(adapter.calls).toHaveLength(index + 1)
  const call = adapter.calls[index]
  if (call === undefined || call.events === undefined) throw new Error('Adapter did not record request history')
  expect(Session.create(agent.session.id, call.events).deriveMessages()).toStrictEqual(call.request.messages)
  return call.request
}

function systemEvents(session: Session) {
  return session.snapshotEvents().filter(event => event.type === 'system/message')
}

function expectStrictPrefix(previous: GenerateOptions, current: GenerateOptions): void {
  expect(current.messages.length).toBeGreaterThan(previous.messages.length)
  expect(current.messages.slice(0, previous.messages.length)).toStrictEqual(previous.messages)
}

describe.each([
  { route: 'replace-only', update: undefined },
  { route: 'in-history', update: 'in-history' as const },
])('real AgentLoop with $route prompt updates', ({ update }) => {
  it('keeps the off request byte-identical to a request made without the plugin', async () => {
    const baseline = await createLoop(update)
    const disabled = await createLoop(update, 'off')
    const message = userMessage('普通问答')
    const id = SessionId('off')
    const before = await send(await baseline.harness.create(id, ROUTE), baseline.adapter, message)
    const after = await send(await disabled.harness.create(id, ROUTE), disabled.adapter, message)
    const serialized = JSON.stringify(after.messages)
    expect(serialized).toBe(JSON.stringify(before.messages))
    expect(serialized).not.toContain(PROTOCOL_MARKER)
    expect(serialized).not.toContain('catalogHash')
    expect(after.system).toBeUndefined()
  })

  it('admits one manual system message and keeps the request prefix on follow-up and resume', async () => {
    const running = await createLoop(update, 'manual')
    const id = SessionId('manual')
    const original = await running.harness.create(id, ROUTE)
    const first = await send(original, running.adapter, userMessage(DEFAULT_TRIGGER))
    const [system] = first.messages
    expect(system?.role).toBe('system')
    expect(system?.content).toEqual([
      { type: 'text', text: 'You are an AI agent powered by DeepSeek Harness.' },
      { type: 'text', text: manualPrompt().text },
    ])
    expect(first.system).toBeUndefined()
    const committed = systemEvents(original.session)
    expect(committed).toHaveLength(1)
    const second = await send(original, running.adapter, userMessage('普通续问'))
    expect(second.system).toBeUndefined()
    expect(systemEvents(original.session)).toStrictEqual(committed)
    expectStrictPrefix(first, second)

    const seed = original.session.snapshotEvents()
    const fresh = await createLoop(update, 'manual')
    const resumed = (await fresh.ctx.agents.create({ sessionId: id, agentOptions: ROUTE, seed: [...seed] })).agent
    const third = await send(resumed, fresh.adapter, userMessage('恢复后继续'))
    expect(third.system).toBeUndefined()
    expect(systemEvents(resumed.session)).toStrictEqual(committed)
    expectStrictPrefix(second, third)
  })
})

describe('automatic prompt rules', () => {
  it('carries the B08 trigger, interaction, tutorial and missing-data rules', () => {
    const auto = plugin.buildIntelligentUiPrompt({ ...MANUAL, mode: 'auto' })
    for (const rule of [
      'explicit visual or interactive requests',
      'solution or technology comparisons, numeric trends or rankings, multi-stage flows or conceptual relationships',
      'parameter, allocation, filter, or plan exploration',
      'Slider with Bind, Tabs, or a filterable or sortable DataTable',
      'Static cards cannot satisfy a request for interaction.',
      'greetings, simple arithmetic, a single command, or short translations',
      'outer four-backtick text code block',
      'Never emit a top-level active UI fence in a tutorial.',
      'ask for it or label the view as a demonstration',
      'Never invent measurements.',
      'Answer conceptual and demo questions directly without using workspace files, search, or command tools.',
    ]) expect(auto?.text).toContain(rule)
    expect(auto?.text).toContain(renderCatalogPrompt())
    expect(auto?.text).not.toContain(DEFAULT_TRIGGER)
    expect(auto).toMatchObject({ mode: 'auto', catalogVersion: '1.5.0', catalogHash: 'bf0d06818ad4a6b1' })
  })
})

describe('built package entry points', () => {
  it.each(['manual', 'auto', 'off'] as const)('matches source Host output in %s mode', async (mode) => {
    const built = await import('@a-pei-lun/dsh-intelligent-ui')
    const config = { ...MANUAL, mode }
    expect(built.buildIntelligentUiPrompt(config)).toEqual(plugin.buildIntelligentUiPrompt(config))
    expect(built.Config().mode.get()).toBe(plugin.Config().mode.get())
    const ctx = await promptContext()
    const baseline = (await ctx.systemPrompt.assemble()).sections
    const mounted = await ctx.plugin(built, config)
    const builtSections = (await ctx.systemPrompt.assemble()).sections
    await mounted.dispose()
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(baseline)
    await ctx.plugin(plugin, config)
    expect((await ctx.systemPrompt.assemble()).sections).toEqual(builtSections)
  })

  it('matches the frozen catalog in the standalone ESM export', async () => {
    const built = await import('@a-pei-lun/dsh-intelligent-ui/spec')
    expect(built.PROTOCOL_VERSION).toBe(1)
    expect(built.CATALOG_VERSION).toBe(CATALOG_VERSION)
    expect(built.catalogHash()).toBe(catalogHash())
    expect(built.renderCatalogPrompt()).toBe(renderCatalogPrompt())
    expect(Buffer.byteLength(built.renderCatalogPrompt())).toBe(6_268)
  })

  it('ships TypeScript declarations for each public JavaScript entry', () => {
    for (const file of ['index', 'client/index', 'spec/index']) {
      const declaration = readFileSync(new URL('../../lib/types/' + file + '.d.ts', import.meta.url), 'utf8')
      expect(declaration).toContain('export ')
    }
    const types = new URL('../../lib/types/', import.meta.url)
    for (const file of readdirSync(types, { encoding: 'utf8', recursive: true }).filter(file => file.endsWith('.d.ts'))) {
      expect(readFileSync(new URL(file.replaceAll('\\', '/'), types), 'utf8')).not.toMatch(/@a-pei-lun\/intelligent-ui-core|workspace:/u)
    }
  })

  it('bundles both ESM entries without workspace references', () => {
    for (const file of ['index', 'spec']) {
      const esm = readFileSync(new URL('../../lib/' + file + '.js', import.meta.url), 'utf8')
      expect(esm).toContain('export ')
      expect(esm).not.toMatch(/@a-pei-lun\/intelligent-ui-core|workspace:/u)
    }
  })

  it('keeps Host source and runtime free of browser dependencies and former page injection', () => {
    for (const file of ['config', 'index']) {
      const source = readFileSync(new URL('../../src/host/' + file + '.ts', import.meta.url), 'utf8')
      expect(source).not.toMatch(/webserver\/index-inject|\b(?:window|react|dom)\b|@openuidev\/|@deepseek-ai\/dsh-client-/iu)
    }
    const host = readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8')
    const spec = readFileSync(new URL('../../lib/spec.js', import.meta.url), 'utf8')
    const imports = (source: string) => Array.from(source.matchAll(/^import .* from "([^"]+)";/gmu), match => match[1]).sort()
    expect(imports(host)).toEqual(['@deepseek-ai/schemastery', 'zod'])
    expect(imports(spec)).toEqual(['zod'])
    expect(host).not.toMatch(/webserver\/index-inject|\b(?:react|dom)\b|@openuidev\/|@deepseek-ai\/dsh-client-/iu)
    expect(host).not.toMatch(/\b(?:window|document)\s*(?:\.|\[)/u)
  })
})
