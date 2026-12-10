/** Explicit confirmation and submission for one fence occurrence. */
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { readText, type DocumentIndex } from './adapt.ts'
import type { Copy, IuiKey } from './locale.ts'
import type { ControlValue } from './occurrence-state.ts'

type GateReason = 'actionUnavailable' | 'actionSessionMissing' | 'actionSessionChanged' |
  'actionSessionClosed' | 'actionReadOnly' | 'actionOffline' | 'actionConnectionChanged'
type SendSeat = { reason: GateReason } | { send(text: string): Promise<void> }
type Transport = { reason: 'actionUnavailable' | 'actionOffline' } | { generation: number | undefined }

/** Memory-only reservations shared by the failure cards in one plugin activation. */
export interface RepairLedger {
  /** Observe reservations and completed requests. */
  subscribe(listener: () => void): () => void
  /** Read whether a given failure already has a reservation or completed request. */
  has(key: string): boolean
  /** Reserve the request before sending, returning a release function for a definite failure. */
  reserve(key: string): (() => void) | undefined
}

/** Host services scoped to the viewing session, with no composer mutation capability. */
export interface ActionHost {
  /** Resolve the current session, main view, availability and write permission before sending. */
  prepareSend(): SendSeat
  /** Write plain text through the current host clipboard, if available. */
  writeClipboard?(text: string): Promise<boolean>
  /** Read current connection readiness and generation, including host disposal. */
  transport(): Transport
  /** Observe changes to the transport while an operation is in flight. */
  watchTransport?(listener: () => void): () => void
  /** Host-provided send acknowledgement budget in milliseconds. Defaults to 15000. */
  readonly timeoutMs?: number
  /** Plugin-owned, non-persistent repair reservations. */
  readonly repairs: RepairLedger
}

/**
 * Create the repair reservations for one plugin lifetime.
 * @returns The ledger and its lifetime disposer.
 */
export function createRepairLedger(): RepairLedger & { dispose(): void } {
  const claims = new Map<string, symbol>()
  const listeners = new Set<() => void>()
  let disposed = false
  function notify(): void {
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    has: key => claims.has(key),
    reserve(key) {
      if (disposed || claims.has(key)) return undefined
      const token = Symbol()
      claims.set(key, token)
      notify()
      return () => {
        if (claims.get(key) !== token) return
        claims.delete(key)
        notify()
      }
    },
    dispose() {
      disposed = true
      claims.clear()
      notify()
      listeners.clear()
    },
  }
}

type Action = 'continue' | 'compare' | 'refine' | 'show-details'
/** One user-selectable ActionButton in a validated fence. */
export interface FollowupAction {
  /** Validated ActionButton statement id. */
  id: string
  /** Protocol action type. */
  action: Action
  /** Visible model-supplied button label. */
  label: string
}
/** Action controls shared by the components in one fence. */
export interface FenceActionButtons {
  /** Whether the rendered document is the settled owner revision. */
  ready: boolean
  /** Whether a confirmation is submitting or awaiting acknowledgement. */
  busy: boolean
  /** Confirming this occurrence, used for aria-expanded. */
  activePath: string | undefined
  /** Identifier of the single inline confirmation region. */
  panelId: string
  /** Stage one action with only the current public control values. */
  open(action: FollowupAction, path: string, read: (name: string) => ControlValue | undefined): void
}

const ACTION_NAMES: Record<Action, IuiKey> = {
  continue: 'actionContinue',
  compare: 'actionCompare',
  refine: 'actionRefine',
  'show-details': 'actionDetails',
}
const CONTROL_SUMMARY_LIMIT = 1200
const FIELD_PART_LIMIT = 160
const REPAIR_SOURCE_LIMIT = 900
const DEFAULT_TIMEOUT_MS = 15000

function bounded(value: string, limit: number, copy: Copy): string {
  if (value.length <= limit) return value
  const marker = ' ' + copy('actionTruncated')
  const end = Math.max(0, limit - marker.length)
  const last = value.charCodeAt(end - 1)
  return (value.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end) + marker).slice(0, limit)
}

function fieldText(value: string, copy: Copy): string {
  return bounded(JSON.stringify(value), FIELD_PART_LIMIT, copy)
}

function summary(index: DocumentIndex, read: (name: string) => ControlValue | undefined, copy: Copy): string {
  const lines: string[] = []
  for (const { component, args } of index.values()) {
    if (component !== 'Slider' && component !== 'Select' && component !== 'Checkbox') continue
    const name = readText(args[0])
    const label = readText(args[1])
    const value = name === undefined ? undefined : read(name)
    if (label === undefined || value === undefined) continue
    const displayed = typeof value === 'string' ? fieldText(value, copy)
      : typeof value === 'boolean' ? copy(value ? 'actionOn' : 'actionOff') : String(value)
    lines.push(fieldText(label, copy) + ': ' + displayed)
  }
  return bounded(lines.join('\n'), CONTROL_SUMMARY_LIMIT, copy)
}

/**
 * Limit a repair against the full source, including characters outside the preview.
 * A hash collision conservatively joins two allowances rather than allowing a repeat.
 * @param scope - The occurrence key, or the viewing session when coordinates are incomplete.
 * @param source - Exact failed fence source.
 * @returns A memory-only reservation key.
 */
export function repairFingerprint(scope: string, source: string): string {
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < source.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(source.charCodeAt(i))) * 0x100000001b3n)
  }
  return JSON.stringify([scope, hash.toString(16)])
}

interface Repair {
  key: string
  code: string
  message: string
}
interface Revision {
  source: string
  ready: boolean
  index: DocumentIndex | undefined
  repair: Repair | undefined
}
type Target = { kind: 'followup'; action: FollowupAction; path: string } | { kind: 'repair'; key: string }
type Stage = 'ready' | 'sending' | 'failed' | 'uncertain'
interface Card {
  target: Target
  revision: Revision
  openedSource: string
  generation: number | undefined
  title: string
  text: string
  stage: Stage
  notice?: IuiKey | undefined
  clipboard?: IuiKey | undefined
}

function valid(revision: Revision, card: Card): boolean {
  if (revision !== card.revision || revision.source !== card.openedSource) return false
  if (card.target.kind === 'repair') return revision.repair?.key === card.target.key
  const { id, action, label } = card.target.action
  const node = revision.index?.get(id)
  return revision.ready && node?.component === 'ActionButton' &&
    readText(node.args[0]) === action && readText(node.args[1]) === label
}

function readTransport(host: ActionHost): Transport {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { reason: 'actionOffline' }
  return host.transport()
}

function unknownOutcome(error: unknown): boolean {
  try {
    if (typeof error !== 'object' || error === null) return false
    if ('name' in error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return true
    return 'code' in error && (error.code === 'ABORT_ERR' || error.code === 'ETIMEDOUT' || error.code === 'TIMEOUT')
  } catch {
    return true
  }
}

function ActionConfirmation({ card, id, copy, hasDraft, stale, locked, submit, cancel, clipboard }: {
  card: Card
  id: string
  copy: Copy
  hasDraft: boolean
  stale: boolean
  locked: boolean
  submit(): void
  cancel(): void
  clipboard(): void
}): ReactNode {
  const status = card.stage === 'uncertain' ? 'actionUncertain' : stale ? 'actionStale'
    : card.stage === 'sending' ? 'actionSending' : locked ? 'repairUsed' : card.notice
  return (
    <section className="iui-action-confirm" id={id} aria-labelledby={id + '-heading'} data-iui-action={card.stage}>
      <p className="iui-action-heading" id={id + '-heading'}>{card.title}</p>
      <pre className="iui-action-preview" data-iui-role="action-preview">{card.text}</pre>
      {hasDraft && <p className="iui-action-draft">{copy('actionDraft')}</p>}
      {status && <p role="status">{copy(status)}</p>}
      {card.clipboard && <p role="status">{copy(card.clipboard)}</p>}
      <div className="iui-action-tools">
        <button type="button" className="iui-action-button" onClick={clipboard}>{copy('actionCopy')}</button>
        <button type="button" className="iui-action-button" disabled={card.stage === 'sending'} onClick={cancel}>
          {copy(card.stage === 'uncertain' ? 'actionClose' : 'actionCancel')}
        </button>
        <button type="button" className="iui-action-button" data-intent="primary" onClick={submit}
          disabled={stale || locked || card.stage === 'sending' || card.stage === 'uncertain'}>
          {copy('actionConfirm')}
        </button>
      </div>
    </section>
  )
}

const NO_REPAIR_SUBSCRIPTION = () => () => {}

/**
 * Own one inline action card and its single in-flight submission for the mounted occurrence.
 * @param options - Current fence revision, localized copy and optional scoped host.
 * @returns The action button seat, inline panel, and repair button state.
 */
export function useFenceActions(options: {
  revision: Revision
  host: ActionHost | undefined
  copy: Copy
  hasDraft: boolean
  sessionId: string | undefined
}) {
  const { revision, host, copy, hasDraft } = options
  const panelId = useId()
  const [card, setCard] = useState<Card>()
  const [openingError, setOpeningError] = useState<IuiKey>()
  const current = useRef(options)
  const inFlight = useRef<(() => void) | undefined>(undefined)
  const selected = useRef<Card>(undefined)
  const ledger = host?.repairs
  const repairKey = revision.repair?.key
  const used = useSyncExternalStore(ledger?.subscribe ?? NO_REPAIR_SUBSCRIPTION,
    () => repairKey !== undefined && ledger?.has(repairKey) === true,
    () => false)

  useLayoutEffect(() => { current.current = options }, [options])
  useLayoutEffect(() => () => {
    inFlight.current?.()
    selected.current = undefined
  }, [])

  function publish(next: Card | undefined): void {
    selected.current = next
    setCard(next)
  }

  function open(target: Target, pathRead?: (name: string) => ControlValue | undefined): void {
    if (inFlight.current || selected.current?.stage === 'uncertain') return
    const live = current.current
    try {
      const { revision: opened, copy: words } = live
      const transport = live.host ? readTransport(live.host) : undefined
      const generation = transport && 'generation' in transport ? transport.generation : undefined
      let title: string
      let text: string
      if (target.kind === 'followup') {
        if (!opened.ready || !opened.index || !pathRead) return
        const { action, label } = target.action
        title = words(ACTION_NAMES[action]) + ': ' + label
        const fields = summary(opened.index, pathRead, words)
        text = words('actionFollowupText') + '\n' + words(ACTION_NAMES[action]) + ': ' + JSON.stringify(label)
        if (fields !== '') text += '\n\n' + words('actionControlSummary') + '\n' + fields
      } else {
        if (opened.repair?.key !== target.key || live.host?.repairs.has(target.key) !== false) return
        const { code, message } = opened.repair
        title = words('repairTitle')
        text = [
          words('repairText'),
          code + ': ' + bounded(message, 220, words),
          words('repairSource') + '\n' + bounded(opened.source, REPAIR_SOURCE_LIMIT, words),
        ].join('\n\n')
      }
      const next: Card = { target, revision: opened, openedSource: opened.source, generation, title, text, stage: 'ready' }
      if (!valid(opened, next)) return
      setOpeningError(undefined)
      publish(next)
    } catch {
      setOpeningError('actionPreparationFailed')
    }
  }

  function submit(): void {
    const selectedCard = selected.current
    if (!selectedCard || inFlight.current || selectedCard.stage === 'uncertain') return
    const pending: Card = selectedCard
    const live = current.current
    const actionHost = live.host
    const notice = (key: IuiKey) => publish({ ...pending, notice: key })
    let release: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    let dispatched = false

    function dispose(): void {
      inFlight.current = undefined
      if (timer !== undefined) clearTimeout(timer)
      try {
        stop?.()
      } catch {
        // A host disposer must not propagate through a user event or React unmount.
      }
    }

    function settle(result: 'success' | 'failed' | 'uncertain' | 'unexpected'): void {
      if (inFlight.current !== dispose) return
      dispose()
      if (!dispatched || result === 'failed') release?.()
      if (result === 'success') publish(undefined)
      else publish({ ...pending, stage: result === 'uncertain' ? 'uncertain' : 'failed',
        notice: result === 'unexpected' ? 'actionPreparationFailed' : 'actionSendFailed' })
    }

    try {
      if (!valid(live.revision, pending)) return notice('actionStale')
      if (!actionHost) return notice('actionUnavailable')
      if (!live.sessionId) return notice('actionSessionMissing')
      const seat = actionHost.prepareSend()
      if ('reason' in seat) return notice(seat.reason)
      const transport = readTransport(actionHost)
      if ('reason' in transport) return notice(transport.reason)
      if (transport.generation !== pending.generation) return notice('actionConnectionChanged')
      inFlight.current = dispose
      if (pending.target.kind === 'repair') {
        release = actionHost.repairs.reserve(pending.target.key)
        if (!release) {
          dispose()
          return notice('repairUsed')
        }
      }

      const transportChanged = (): boolean => {
        try {
          const snapshot = readTransport(actionHost)
          return 'reason' in snapshot || snapshot.generation !== pending.generation
        } catch {
          return true
        }
      }

      const onTransport = () => { if (dispatched && transportChanged()) settle('uncertain') }
      window.addEventListener('offline', onTransport)
      stop = () => window.removeEventListener('offline', onTransport)
      const unwatch = actionHost.watchTransport?.(onTransport)
      stop = () => {
        window.removeEventListener('offline', onTransport)
        unwatch?.()
      }
      if (transportChanged()) {
        dispose()
        release?.()
        return notice('actionConnectionChanged')
      }

      publish({ ...pending, stage: 'sending', notice: undefined })
      timer = setTimeout(() => settle('uncertain'), actionHost.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      dispatched = true
      void Promise.resolve(seat.send(pending.text)).then(
        () => settle(transportChanged() ? 'uncertain' : 'success'),
        error => settle(transportChanged() || unknownOutcome(error) ? 'uncertain' : 'failed'),
      )
    } catch (error) {
      if (dispatched) {
        let uncertain = true
        try {
          const snapshot = actionHost && readTransport(actionHost)
          uncertain = !snapshot || 'reason' in snapshot || snapshot.generation !== pending.generation || unknownOutcome(error)
        } catch {
          // Without a usable connection snapshot the result cannot be determined.
        }
        settle(uncertain ? 'uncertain' : 'failed')
      } else if (inFlight.current === dispose) {
        settle('unexpected')
      } else {
        notice('actionPreparationFailed')
      }
    }
  }

  async function copyPreview(): Promise<void> {
    const pending = selected.current
    if (!pending) return
    let result: IuiKey = 'actionCopyFailed'
    try {
      const writeClipboard = current.current.host?.writeClipboard
      if (typeof writeClipboard === 'function') {
        if (await writeClipboard(pending.text)) result = 'actionCopied'
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(pending.text)
        result = 'actionCopied'
      }
    } catch {
      // The complete text remains selectable when browser permission is denied.
    }
    const live = selected.current
    if (live?.target === pending.target) publish({ ...live, clipboard: result })
  }

  const buttons: FenceActionButtons = {
    ready: revision.ready,
    busy: card?.stage === 'sending' || card?.stage === 'uncertain',
    activePath: card?.target.kind === 'followup' ? card.target.path : undefined,
    panelId,
    open: (action, path, read) => open({ kind: 'followup', action, path }, read),
  }
  const openRepair = repairKey === undefined ? undefined : () => open({ kind: 'repair', key: repairKey })
  return {
    buttons,
    used,
    openRepair,
    panel: <>
      {openingError && <p className="iui-action-notice" role="status">{copy(openingError)}</p>}
      {card && <ActionConfirmation card={card} id={panelId} copy={copy} hasDraft={hasDraft}
        stale={!valid(revision, card)} locked={used && card.target.kind === 'repair' &&
          card.target.key === repairKey && card.stage !== 'sending' && card.stage !== 'uncertain'}
        submit={submit} cancel={() => { if (!inFlight.current) publish(undefined) }}
        clipboard={() => { void copyPreview() }} />}
    </>,
  }
}
