/** Browser entry and opt-in contribution to the assistant Markdown fence chain. */
import { createElement, Fragment, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRuntime, PropsLocale, InjectFace, HocShare, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  CONFIG_ID, PERSISTENCE_LIMITS, STREAM_UPDATE_DEFAULT, STREAM_UPDATE_MIN, STREAM_UPDATE_MAX,
  type RuntimeConfig, type PersistencePolicy,
} from '@a-pei-lun/intelligent-ui-core/runtime-config'
import {
  browserPersistence, BUILT_IN, createOccurrenceRepository, createRepairLedger, FenceSurface, IUI_NS, setHostTranslate,
  type ActionHost, type DocumentFrame, type IuiKey, type PreferenceEdit, type Translate,
} from '@a-pei-lun/intelligent-ui-core/client'
import { ClearOccurrenceStateRow } from './ClearOccurrenceStateRow.tsx'
import { PluginSettings, useConfigForm } from './PluginSettings.tsx'
import coreCss from '@a-pei-lun/intelligent-ui-core/styles.css?inline'
import settingsCss from './dsh-settings.css?inline'

export const name = CONFIG_ID
export {
  FenceSurface, FenceWaiting, RejectedFence, planFence, IMPLEMENTED, BUILT_IN, IUI_NS, makeCopy, setHostTranslate,
  computeBound, readBind, roundHalfAwayFromZero, controlKey, createRepairLedger, createOccurrenceRepository, browserPersistence,
  type ActionHost, type RepairLedger, type FencePlan, type FenceSurfaceProps, type Copy, type IuiDictionary,
  type IuiKey, type Translate, type BindFailure, type BindResult, type BindSpec, type ControlStateAdapter,
  type ControlValue, type FenceIdentity, type DocumentFrame, type PreferenceEdit, type PersistenceStatus,
} from '@a-pei-lun/intelligent-ui-core/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'intelligent-ui': IuiKey
  }
}

type Repository = ReturnType<typeof createOccurrenceRepository>
const PACKAGE_ID = '@a-pei-lun/dsh-intelligent-ui'
const FENCE_SLOT = 'conversation.chat.markdown.fence'
const SETTINGS_SLOT = 'plugins.bundle.config'
const CLEAR_SLOT = 'settings.general.group.data.item'

type SettingsForm = ConfigForm<RuntimeConfig>
type FenceProps = PropsRuntime<typeof FENCE_SLOT> & HocShare<SlotMap[typeof FENCE_SLOT]> & PropsLocale<'intelligent-ui'> &
  InjectFace<Pick<Repository, 'commit' | 'edit' | 'attach' | 'settle'> & {
    hooks: Repository['hooks'] & { settingsForm: ObservableSnapshot<SettingsForm | undefined> }
    actionHost: ActionHost
    input: () => unknown
  }>

const noSubscription = () => () => {}
const selectSettings = (form: SettingsForm | undefined) => form

function boundedInteger(value: number | undefined, min: number, max: number, initial: number): number {
  return value !== undefined && Number.isInteger(value) && value >= min && value <= max ? value : initial
}

function persistencePolicy(settingsSource: ObservableSnapshot<SettingsForm | undefined>): PersistencePolicy {
  const policy = {} as PersistencePolicy
  for (const [key, limits] of Object.entries(PERSISTENCE_LIMITS)) {
    Object.defineProperty(policy, key, {
      get: () => boundedInteger(settingsSource.getSnapshot()?.getSnapshot().value?.persistence?.[key as keyof PersistencePolicy],
        limits.min, limits.max, limits.default),
    })
  }
  return policy
}

function SharedFence({ owner }: { owner: FenceProps }) {
  const instance = useId()
  const domain = JSON.stringify([owner.sessionId, instance])
  const input = useMemo(() => owner.input(), [owner.input])
  const inputState = record(input) && observable(input.state) ? input.state : undefined
  const hasDraft = useSyncExternalStore(
    inputState?.subscribe ?? noSubscription,
    () => {
      if (!record(input)) return false
      const draft = input.draftSnapshot
      return (typeof draft === 'string' && draft.length > 0) ||
        (record(draft) && (hasComposerDraft({ draft: draft.text }) || draft.command !== undefined)) ||
        hasComposerDraft(input.snapshot ?? inputState?.getSnapshot())
    },
  )
  // Direct renderers may supply only the occurrence hook.
  const useSettingsForm = owner.useSettingsForm ?? (() => undefined)
  const settings = useConfigForm(useSettingsForm(selectSettings))
  const interval = boundedInteger(settings?.value?.streamUpdateMs, STREAM_UPDATE_MIN, STREAM_UPDATE_MAX, STREAM_UPDATE_DEFAULT)
  const value = owner.useOccurrences(entries => entries.get(domain))
  const attach = owner.attach
  const settle = owner.settle
  useLayoutEffect(() => attach(domain), [attach, domain])
  const settled = useCallback((frame: DocumentFrame) => settle(domain, frame, owner.sessionId), [domain, owner.sessionId, settle])
  const publish = owner.commit
  const update = owner.edit
  const commit = useCallback((frame: DocumentFrame) => publish(domain, frame), [domain, publish])
  const edit = useCallback((frame: DocumentFrame, change: PreferenceEdit) => update(domain, frame, change), [domain, update])
  return createElement(FenceSurface, {
    lang: owner.lang, source: owner.code, streaming: owner.streaming,
    sessionId: owner.sessionId, interval, hasDraft, actionHost: owner.actionHost,
    translate: owner.t as Translate,
    shared: { value, commit, edit, settled },
  })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function observable(value: unknown): value is { getSnapshot(): unknown; subscribe(listener: () => void): () => void } {
  return record(value) && typeof value.getSnapshot === 'function' && typeof value.subscribe === 'function'
}

function snapshot(value: unknown): unknown {
  if (record(value) && typeof value.getSnapshot === 'function') return value.getSnapshot()
  return undefined
}

function hasComposerDraft(value: unknown): boolean {
  return record(value) && ((typeof value.draft === 'string' && value.draft.length > 0) ||
    (Array.isArray(value.attachmentIds) && value.attachmentIds.length > 0))
}

function GuardedFence({ owner }: { owner: FenceProps }) {
  const location = useRef<HTMLSpanElement>(null)
  const [allowed, setAllowed] = useState(false)
  // The official owner carries no Markdown ancestry. Check the real mount before activating controls.
  useLayoutEffect(() => {
    setAllowed(location.current?.closest('blockquote, [data-variant="think"], [data-reasoning]') === null)
  })
  return createElement(Fragment, null,
    createElement('span', { ref: location, hidden: true }),
    allowed ? createElement(SharedFence, { owner }) : owner.children,
  )
}

function ProductFence(owner: FenceProps) {
  return owner.meta !== undefined ? owner.children : createElement(GuardedFence, { owner })
}

function sessionInput(ctx: Context, sessionId: string): unknown {
  try {
    // The Host also declares a different service under the sessions name.
    const sessions: unknown = ctx.get('sessions')
    if (!record(sessions) || typeof sessions.scope !== 'function') return undefined
    const scopedCtx: unknown = sessions.scope(sessionId)
    if (!record(scopedCtx) || typeof scopedCtx.get !== 'function') return undefined
    const conversation: unknown = scopedCtx.get('conversation')
    if (!record(conversation) || !record(conversation.input) || typeof conversation.input.for !== 'function') return undefined
    return conversation.input.for(scopedCtx)
  } catch {
    // The session may have just retired. Actions still recheck the scoped sender on confirmation.
    return undefined
  }
}

function actionServices(ctx: Context) {
  const repairs = createRepairLedger()
  const pending = new Set<() => void>()
  let disposed = false
  ctx.effect(() => () => {
    disposed = true
    for (const onDispose of pending) onDispose()
    pending.clear()
    repairs.dispose()
  })

  return (sessionId: string): ActionHost => ({
    repairs,
    writeClipboard,
    prepareSend() {
      if (disposed) return { reason: 'actionUnavailable' }
      const sessions: unknown = ctx.get('sessions')
      if (!sessionId || !record(sessions) || typeof sessions.binding !== 'function' ||
        typeof sessions.scope !== 'function') return { reason: 'actionSessionMissing' }
      const binding: unknown = sessions.binding(sessionId)
      const scopedCtx: unknown = sessions.scope(sessionId)
      const list = snapshot(sessions.list)
      const row = record(list) && record(list.byId) && Object.hasOwn(list.byId, sessionId)
        ? list.byId[sessionId] : undefined
      if (!record(binding) || !record(scopedCtx) || typeof scopedCtx.get !== 'function' || !record(row)) {
        return { reason: 'actionSessionMissing' }
      }
      if (!record(row.retainedBy) || typeof row.retainedBy.mainView !== 'number' || !(row.retainedBy.mainView > 0)) {
        return { reason: 'actionSessionChanged' }
      }
      const snap = snapshot(binding.session)
      if (!record(snap) || typeof snap.removed !== 'boolean') return { reason: 'actionSessionMissing' }
      const child = snap.subagent
      if (snap.removed) return { reason: 'actionSessionClosed' }
      if (record(child)) {
        const address = child.address
        if (!record(address) || address.mode !== 'continuable' || typeof address.parentSessionId !== 'string' ||
          !record(list) || !record(list.byId) || !Object.hasOwn(list.byId, address.parentSessionId)) {
          return { reason: 'actionSessionClosed' }
        }
      }
      const access: unknown = ctx.get('remoteAccess')
      if (access !== undefined && (!record(access) || typeof access.source !== 'function' ||
        snapshot(access.source('session', sessionId, 'session/prompt')) !== true)) return { reason: 'actionReadOnly' }
      const conversation: unknown = scopedCtx.get('conversation')
      if (!record(conversation) || typeof conversation.send !== 'function') return { reason: 'actionUnavailable' }
      const send = conversation.send.bind(conversation)
      return {
        async send(text) {
          try {
            await send(text)
          } catch (error) {
            // Conversation.send wraps folded RPC failures in Error. The session
            // snapshot keeps the structured failure without displaying its payload.
            const latest = snapshot(binding.session)
            const failure = record(latest) ? latest.promptError : undefined
            const remoteError = record(failure) && failure.op === 'send' ? failure.error : undefined
            if (record(remoteError) && (remoteError.code === 'gateway/cancelled' || remoteError.code === 'gateway/internal')) {
              throw Object.assign(new Error('Prompt acknowledgement unavailable', { cause: error }), { name: 'AbortError' })
            }
            throw error
          }
        },
      }
    },
    transport() {
      if (disposed) return { reason: 'actionUnavailable' }
      const connection: unknown = ctx.get('connection')
      if (connection === undefined) return { generation: undefined }
      if (!record(connection) || snapshot(connection.state) !== 'connected') return { reason: 'actionOffline' }
      const generation = snapshot(connection.generation)
      if (!record(generation) || typeof generation.id !== 'number' || !Number.isSafeInteger(generation.id)) {
        return { reason: 'actionOffline' }
      }
      return { generation: generation.id }
    },
    watchTransport(listener) {
      const stops: (() => void)[] = []
      const onDispose = () => {
        stop()
        listener()
      }
      function stop(): void {
        pending.delete(onDispose)
        for (const unwatch of stops.splice(0)) unwatch()
      }
      pending.add(onDispose)
      try {
        const connection: unknown = ctx.get('connection')
        if (record(connection)) {
          for (const source of [connection.state, connection.generation]) {
            if (observable(source)) stops.push(source.subscribe(listener))
          }
        }
        return stop
      } catch (error) {
        stop()
        throw error
      }
    },
  })
}

/**
 * Bind localized copy and install the configured document's fence contribution.
 * @param ctx - The Client plugin fiber that owns the occurrence repository.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = PACKAGE_ID
    style.textContent = coreCss + settingsCss
    document.head.append(style)
    return () => style.remove()
  })
  ctx.inject(['locale'], (scope) => {
    scope.effect(() => scope.locale.register(IUI_NS, BUILT_IN))
    setHostTranslate(scope.locale.bind(String(IUI_NS)))
    scope.effect(() => () => { setHostTranslate(undefined) })
  })
  const namespace = CONFIG_ID
  const settingsSource = createSnapshotStore<SettingsForm | undefined>(undefined)
  ctx.inject(['configForms'], (scope) => {
    const form = scope.configForms.get<RuntimeConfig>(CONFIG_ID)
    scope.effect(() => {
      settingsSource.set(form)
      return () => { settingsSource.set(undefined) }
    })
  })
  const policy = persistencePolicy(settingsSource)
  const repository = createOccurrenceRepository({ namespace, policy, environment: browserPersistence(window, namespace, policy) })
  ctx.effect(() => repository.dispose)
  const forSession = actionServices(ctx)
  ctx.inject(['slots'], (scope) => {
    const clearFace = { hooks: { persistence: repository.hooks.persistence }, clear: repository.clear }
    scope.slots.inject(CLEAR_SLOT, () => scope.slots.register({
      name: CLEAR_SLOT, id: 'intelligent-ui-local-state', order: 92, locale: IUI_NS,
      inject: () => clearFace,
    }, ClearOccurrenceStateRow))
    scope.slots.inject(SETTINGS_SLOT, () => scope.slots.register({
      name: SETTINGS_SLOT, key: PACKAGE_ID, locale: IUI_NS,
      inject: () => ({ ...clearFace, hooks: { ...clearFace.hooks, settingsForm: settingsSource } }),
    }, PluginSettings))
    scope.slots.inject(FENCE_SLOT, () => scope.slots.register({
      name: FENCE_SLOT, key: 'dsh-ui-v1', id: '@a-pei-lun/dsh-intelligent-ui/fence', locale: IUI_NS,
      inject: sessionId => ({
        hooks: { ...repository.hooks, settingsForm: settingsSource }, commit: repository.commit, edit: repository.edit,
        attach: repository.attach, settle: repository.settle, actionHost: forSession(sessionId),
        input: () => sessionInput(ctx, sessionId),
      }),
    }, ProductFence))
  })
}
