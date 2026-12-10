/**
 * The official fence render path.
 *
 * source -> preflight -> validated document -> constrained adaptation -> components.
 *
 * Nothing else may mount these components: FenceSurface runs the real
 * preflight, so an unvalidated fence can never reach the tree. Every failure
 * keeps the complete fence source visible instead of assuming the host will.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isProtocolMarker, preflight } from '../preflight.ts'
import { IMPLEMENTED, indexDocument, type DocumentIndex } from './adapt.ts'
import { renderStatement, Unsupported, type RenderContext } from './components.tsx'
import { repairFingerprint, useFenceActions, type ActionHost, type FenceActionButtons } from './actions.tsx'
import { ControlProvider, controlKey, type ControlStateAdapter, type FenceIdentity, type SharedControls } from './control-store.tsx'
import { makeCopy, type Copy, type Translate } from './locale.ts'
import { FenceErrorBoundary } from './FenceErrorBoundary.tsx'
import { useFenceSource } from './fence-stream.ts'
import {
  acceptFrame, changePreference, documentControls, editFrame, occurrenceKey, reconcile,
  type CommittedFence, type DocumentFrame, type PreferenceEdit,
} from './occurrence-state.ts'

/** What the fence slot hands the renderer. */
export interface FenceSurfaceProps extends FenceIdentity {
  /** Selected occurrence and its committed-document callback from the slot. */
  readonly shared?: SharedControls
  /** Grammar id from the info line. */
  readonly lang: string | undefined
  /** Raw fence body exactly as authored. */
  readonly source: string
  readonly streaming?: boolean | undefined
  readonly interrupted?: boolean | undefined
  readonly interval?: number | undefined
  /** The host translate seat, when the caller has one. */
  readonly translate?: Translate
  /**
   * The viewing session, from the session-scoped standard props.
   *
   * `conversation.chat.markdown.fence` is a session-scoped HOC slot, so the
   * registered renderer receives `sessionId` as a top-level standard prop next
   * to the owner props. A caller forwards that value unchanged; it is never
   * read from model text, from the DOM, or from a guess.
   */
  readonly sessionId?: string
  /** Stable identity of the assistant step that owns this fence. */
  readonly stepKey?: string
  /** Index of the owning Markdown body inside the step. */
  readonly bodyIndex?: number
  /** Source offset inside the owning body. */
  readonly offset?: number
  /** Optional persistence seat; B05 supplies one, this batch only reads/writes it. */
  readonly controlState?: ControlStateAdapter
  /** Explicit scoped sender. When absent, follow-ups can only be previewed and copied. */
  readonly actionHost?: ActionHost
  /** Whether the read-only composer snapshot already has text or attachments. */
  readonly hasDraft?: boolean
}

/** Result of planning one fence, exposed for tests and diagnostics. */
export type FencePlan =
  | { readonly kind: 'not-ours' }
  | { readonly kind: 'rejected'; readonly code: string; readonly message: string }
  | { readonly kind: 'rendered'; readonly index: DocumentIndex }

/**
 * Plan one fence without rendering it.
 * @param props - Fence owner data.
 * @returns A protocol decision or the validated index.
 */
export function planFence(props: FenceSurfaceProps): FencePlan {
  if (!isProtocolMarker(props.lang)) return { kind: 'not-ours' }
  const outcome = preflight(props.source)
  if (!outcome.ok) return { kind: 'rejected', code: outcome.rejection.code, message: outcome.rejection.message }
  return { kind: 'rendered', index: indexDocument(outcome.document) }
}

/**
 * Render a refused fence.
 *
 * The code and message say why, and the complete source stays on screen: a
 * refused fence must never look like an empty answer.
 * @param props - Diagnostic, exact source, localized text and optional repair state.
 * @returns The refused fence and its inline repair trigger, when available.
 */
export function RejectedFence({ code, message, source, copy, repair }: {
  code: string
  message: string
  source: string
  copy: Copy
  repair?: { open(): void; used: boolean; busy: boolean } | undefined
}): ReactNode {
  return (
    <div className="iui-rejected" data-iui-state="rejected" role={repair ? undefined : 'status'}>
      <div role={repair ? 'status' : undefined}>
        <p className="iui-rejected-title">{copy('errorTitle')}</p>
        <p className="iui-rejected-meta"><code>{code}</code>: {message}</p>
        <pre className="iui-unsupported-source" data-iui-role="source">{source}</pre>
      </div>
      {repair && <div className="iui-action">
        <button type="button" className="iui-action-button" disabled={repair.used || repair.busy} onClick={repair.open}>
          {copy('repairTitle')}
        </button>
        {repair.used && <span className="iui-control-hint">{copy('repairUsed')}</span>}
      </div>}
    </div>
  )
}

type Candidate =
  | { kind: 'pending' }
  | { kind: 'usable'; frame: DocumentFrame; partial: boolean }
  | { kind: 'rejected'; code: string; message?: string }

function resolveCandidate(source: string | undefined, streaming: boolean): Candidate {
  if (source === undefined) return { kind: 'pending' }
  try {
    const result = preflight(source, streaming)
    if (!result.ok) {
      return 'incomplete' in result
        ? { kind: 'pending' }
        : { kind: 'rejected', code: result.rejection.code, message: result.rejection.message }
    }
    const { document, prefixEnd } = result
    return {
      kind: 'usable', partial: prefixEnd !== undefined,
      frame: { source: source.slice(0, prefixEnd), validatedDocument: document,
        docControls: documentControls(indexDocument(document)) },
    }
  } catch {
    return { kind: 'rejected', code: 'PREFLIGHT_FAILED' }
  }
}

type FrameFailure = 'RENDER_FAILED' | 'COMMIT_FAILED' | 'EDIT_FAILED'

function FenceDocument({ frame, record, commit, settled, edit, report, copy, read, index, actions }: {
  frame: DocumentFrame
  record: CommittedFence | undefined
  commit(frame: DocumentFrame): void
  settled?: ((frame: DocumentFrame) => () => void) | undefined
  edit(frame: DocumentFrame, change: PreferenceEdit): void
  report(frame: DocumentFrame, code: FrameFailure): void
  index: DocumentIndex
  actions: FenceActionButtons
  copy: Copy
  read?: ((name: string) => string | number | boolean | undefined) | undefined
}): ReactNode {
  const accepted = record?.frame === frame
  const ticket = useRef<{ edits: PreferenceEdit[] }>(undefined)
  const [draft, setDraft] = useState<{ frame: DocumentFrame; edits: PreferenceEdit[] }>()
  useLayoutEffect(() => {
    if (accepted && !settled) return
    const receipt = { edits: [] as PreferenceEdit[] }
    ticket.current = receipt
    let revokeSettled: (() => void) | undefined
    queueMicrotask(() => {
      if (ticket.current !== receipt) return
      ticket.current = undefined
      try {
        commit(frame)
        for (const change of receipt.edits) edit(frame, change)
        revokeSettled = settled?.(frame)
      } catch {
        report(frame, 'COMMIT_FAILED')
      }
    })
    return () => {
      if (ticket.current === receipt) ticket.current = undefined
      revokeSettled?.()
    }
  }, [accepted, commit, edit, frame, report, settled])

  const root = index.get(frame.validatedDocument.root)
  const context: RenderContext = { index, depth: 0, path: frame.validatedDocument.root, copy, source: frame.source, actions }
  const view = accepted ? record.view : reconcile(record?.view, frame.docControls, read)
  const preview = !accepted && draft?.frame === frame
    ? draft.edits.reduce((next, change) => changePreference(next, frame.docControls, change), view)
    : view
  function changePreferenceInView(change: PreferenceEdit): void {
    try {
      if (ticket.current) {
        ticket.current.edits.push(change)
        setDraft({ frame, edits: [...ticket.current.edits] })
      } else {
        edit(frame, change)
      }
    } catch {
      report(frame, 'EDIT_FAILED')
    }
  }

  return <ControlProvider view={preview} change={changePreferenceInView} resetMessage={copy('controlReset')}>
    {root && (IMPLEMENTED.has(root.component)
      ? renderStatement(context, root)
      : <Unsupported component={root.component} context={context} />)}
  </ControlProvider>
}

function FenceInstance(props: FenceSurfaceProps): ReactNode {
  const running = props.streaming === true && props.interrupted !== true
  const sample = useFenceSource(props.source, running, props.interval)
  const copy = makeCopy(props.translate)
  const [local, setLocal] = useState<CommittedFence>()
  const localRecord = useRef<CommittedFence>(undefined)
  const adapter = occurrenceKey(props) ? props.controlState : undefined
  const identity = useMemo(() => ({
    namespace: props.namespace, sessionId: props.sessionId, turn: props.turn, step: props.step,
    bodyIndex: props.bodyIndex, offset: props.offset,
  }), [props.namespace, props.sessionId, props.turn, props.step, props.bodyIndex, props.offset])
  const read = useMemo(() => adapter && ((name: string) => adapter.read(controlKey(identity, name))), [adapter, identity])
  const commitLocal = useCallback((frame: DocumentFrame) => {
    localRecord.current = acceptFrame(localRecord.current, frame, read)
    setLocal(localRecord.current)
  }, [read])
  const editLocal = useCallback((frame: DocumentFrame, change: PreferenceEdit) => {
    const prior = localRecord.current
    if (!prior || prior.frame !== frame) return
    const next = editFrame(prior, frame, change)
    if (change.type === 'field') adapter?.write(controlKey(identity, change.name), change.value)
    localRecord.current = next
    setLocal(next)
  }, [adapter, identity])
  const record = props.shared ? props.shared.value : local
  const commit = props.shared?.commit ?? commitLocal
  const edit = props.shared?.edit ?? editLocal
  const candidate = useMemo(() => resolveCandidate(sample, running), [sample, running])
  const wanted = candidate.kind === 'usable'
    ? record?.frame.source === candidate.frame.source ? record.frame : candidate.frame
    : undefined
  const [failure, setFailure] = useState<{ candidate: Candidate; frames: ReadonlySet<DocumentFrame>; code: FrameFailure }>()
  const currentFailure = failure?.candidate === candidate ? failure : undefined
  const report = useCallback((frame: DocumentFrame, code: FrameFailure) => {
    setFailure(prior => ({
      candidate, frames: new Set([...(prior?.candidate === candidate ? prior.frames : []),
        ...(code === 'EDIT_FAILED' ? [] : [frame])]), code,
    }))
  }, [candidate])
  const captureRender = useCallback((frame: DocumentFrame) => report(frame, 'RENDER_FAILED'), [report])
  const problem = currentFailure?.code ?? (candidate.kind === 'rejected' ? candidate.code : undefined)
  const allowRecovery = running || props.interrupted === true || currentFailure?.code === 'EDIT_FAILED'
  const fallback = record?.frame
  const usable = wanted && !currentFailure?.frames.has(wanted) ? wanted
    : allowRecovery && fallback && !currentFailure?.frames.has(fallback) ? fallback : undefined
  const phase = props.interrupted === true ? 'interrupted' : problem ? 'failed'
    : candidate.kind === 'pending' ? 'pending' : running ? 'rendering' : 'settled'

  const index = useMemo(() => usable && indexDocument(usable.validatedDocument), [usable])
  const ready = phase === 'settled' && usable !== undefined && usable.source === props.source && record?.frame === usable
  const repairScope = occurrenceKey(props) ?? props.sessionId
  const repairable = phase === 'failed' && !running && props.actionHost !== undefined
  const message = problem ? (candidate.kind === 'rejected' ? candidate.message : undefined) ?? copy('updateFailed') : ''
  const repairKey = useMemo(() => repairable && repairScope
    ? repairFingerprint(repairScope, props.source)
    : undefined, [props.source, repairScope, repairable])
  const revision = useMemo(() => ({
    source: usable?.source ?? props.source, index, ready,
    repair: repairKey && problem ? { key: repairKey, code: problem, message } : undefined,
  }), [index, message, phase, problem, props.source, ready, repairKey, usable])
  const actions = useFenceActions({
    revision, host: props.actionHost, copy, hasDraft: props.hasDraft === true, sessionId: props.sessionId,
  })

  return <div className="iui-fence-phase" data-iui-phase={phase}>
    {usable && index && <FenceErrorBoundary frame={usable} report={captureRender}>
      <FenceDocument frame={usable} record={record} copy={copy} commit={commit} edit={edit} report={report} read={read}
        index={index} actions={actions.buttons}
        settled={phase === 'settled' && wanted === usable && candidate.kind === 'usable'
          && !candidate.partial && usable.source === props.source ? props.shared?.settled : undefined} />
    </FenceErrorBoundary>}
    {phase === 'interrupted' && <div className="iui-control-hint" role="status">{copy('interrupted')}</div>}
    {problem && <RejectedFence code={problem} source={sample ?? props.source} copy={copy}
      message={message} repair={actions.openRepair && {
        open: actions.openRepair, used: actions.used, busy: actions.buttons.busy,
      }} />}
    {!problem && running && usable && sample !== undefined &&
      (candidate.kind === 'pending' || candidate.kind === 'usable' && candidate.partial) &&
      <details className="iui-unsupported" data-iui-role="pending-source">
        <summary>{copy('currentSource')}</summary>
        <pre className="iui-unsupported-source" data-iui-role="source">{sample}</pre>
      </details>}
    {!problem && phase === 'pending' && <FenceWaiting translate={props.translate} />}
    {!problem && !usable && phase === 'interrupted' &&
      <pre className="iui-unsupported-source" data-iui-role="source">{sample}</pre>}
    {actions.panel}
  </div>
}

/**
 * Render an exact dsh-ui-v1 occurrence.
 * @param props The owner sample and coordinates.
 * @returns A local fence surface, or null for other languages.
 */
export function FenceSurface(props: FenceSurfaceProps): ReactNode {
  if (!isProtocolMarker(props.lang)) return null
  const { namespace, sessionId, turn, step, bodyIndex, offset, stepKey } = props
  return <FenceInstance key={JSON.stringify([namespace, sessionId, turn, step, bodyIndex, offset, stepKey])} {...props} />
}

/**
 * Streaming placeholder before the first usable sample.
 * @param props - Optional host translate seat.
 * @returns A localized live status.
 */
export function FenceWaiting({ translate }: { translate?: Translate | undefined } = {}): ReactNode {
  const copy = makeCopy(translate)
  return (
    <div className="iui-waiting" data-iui-state="waiting" role="status" aria-live="polite">
      {copy('waiting')}
    </div>
  )
}
