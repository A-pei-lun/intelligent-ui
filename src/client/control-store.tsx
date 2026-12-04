/** The existing fence context projects committed view state to inputs and Bind readers. */
import { createContext, useContext, useState, type ReactNode } from 'react'
import { occurrenceKey, type CommittedFence, type DocumentFrame, type OccurrenceCoordinates,
  type ControlValue, type Occurrence, type PreferenceEdit,
} from './occurrence-state.ts'
export type { ControlValue } from './occurrence-state.ts'

/** Optional coordinates for a directly rendered fence. */
export interface FenceIdentity extends OccurrenceCoordinates { stepKey?: string | undefined }

/** An explicit primitive-value adapter for a caller with complete coordinates. */
export interface ControlStateAdapter {
  read(key: string): ControlValue | undefined
  write(key: string, value: ControlValue): void
}

/** Encode a field under its complete occurrence. */
export function controlKey(identity: FenceIdentity, name: string): string {
  const key = occurrenceKey(identity)
  if (!key) throw new Error('An adapter field requires complete occurrence coordinates')
  return JSON.stringify([key, name])
}

/** The subscribable store stays in the plugin fiber. Only its selected occurrence enters the renderer. */
export interface SharedControls {
  value: CommittedFence | undefined
  commit(frame: DocumentFrame): void
  edit(frame: DocumentFrame, edit: PreferenceEdit): void
  settled?(frame: DocumentFrame): () => void
}

const ControlContext = createContext<{ view: Occurrence; change(edit: PreferenceEdit): void } | null>(null)

/** Make the current document's tab and table preferences available to its components. */
export function usePreferences() {
  const preferences = useContext(ControlContext)
  if (preferences === null) throw new Error('usePreferences requires a ControlContext provider')
  return preferences
}

/** Project the visible frame's controls and bindings. */
export function ControlProvider({ view, change, resetMessage, children }: {
  view: Occurrence
  change(edit: PreferenceEdit): void
  resetMessage: string
  children: ReactNode
}): ReactNode {
  return <ControlContext.Provider value={{ view, change }}>
    <div className="iui-root" data-iui-marker="dsh-ui-v1">
      {children}
      {view.reset && <span role="status" className="iui-control-hint">{resetMessage}</span>}
    </div>
  </ControlContext.Provider>
}

/** Read one field in inputs and their binding consumers; standalone views retain a private fallback. */
export function useControl<T extends ControlValue>(name: string, fallback: T): readonly [T, (value: T) => void] {
  const controls = useContext(ControlContext)
  const [local, setLocal] = useState<T>(fallback)
  const field = controls?.view.fields.get(name)
  const value = field?.value ?? (controls ? fallback : local)
  return [value as T, next => controls ? controls.change({ type: 'field', name, value: next }) : setLocal(next)]
}
