import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PersistenceStatus } from './occurrence-storage.ts'
import type { IuiKey } from './locale.ts'

export type ClearStateFace = InjectFace<{
  hooks: { persistence: ObservableSnapshot<PersistenceStatus> }
  clear(): Promise<void>
}>

const message: Partial<Record<PersistenceStatus, IuiKey>> = {
  opening: 'persistenceOpening', unavailable: 'persistenceUnavailable', blocked: 'persistenceBlocked',
  clearing: 'persistenceClearing', cleared: 'persistenceCleared', clearFailed: 'persistenceClearFailed',
}

/**
 * Clear the active connection's local Intelligent UI state.
 * @param props - The settings Slot's locale and owner actions.
 * @returns The settings control and its current outcome.
 */
export function ClearOccurrenceStateRow({ usePersistence, clear, t }: PropsLocale<'intelligent-ui'> & ClearStateFace) {
  const state = usePersistence(value => value)
  const label = message[state]
  return <section className="iui-local-state">
    <p>{t('clearLocalDescription')}</p>
    <Button variant="outline" disabled={state === 'clearing' || state === 'opening'}
      onClick={() => { void clear() }}>{t('clearLocal')}</Button>
    <p role="status">{label ? t(label) : null}</p>
  </section>
}
