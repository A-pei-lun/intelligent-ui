import { useCallback, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { Button, Input, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEFAULT_MANUAL_TRIGGER_PHRASE, phraseIssue, type RuntimeConfig } from '@a-pei-lun/intelligent-ui-core/runtime-config'
import { ClearOccurrenceStateRow, type ClearStateFace } from './ClearOccurrenceStateRow.tsx'
import type { IuiKey } from '@a-pei-lun/intelligent-ui-core/client'

type SettingsForm = ConfigForm<RuntimeConfig>
type Editable = Pick<RuntimeConfig, 'mode' | 'resumeMode' | 'manualTriggerPhrase'>
type Draft = Editable & { revision: number | undefined }
type Props = PropsLocale<'intelligent-ui'> & ClearStateFace & { settings?: SettingsForm | undefined }
type SettingsFormFace = InjectFace<{ hooks: { settingsForm: ObservableSnapshot<SettingsForm | undefined> } }>

const modeLabel = { manual: 'modeManual', auto: 'modeAuto', off: 'modeOff' } as const

/** Observe the accepted Host value, with no dependency on the service before it is present. */
export function useConfigForm(settings: SettingsForm | undefined) {
  const subscribe = useCallback((listener: () => void) => settings?.subscribe(listener) ?? (() => {}), [settings])
  const snapshot = useCallback(() => settings?.getSnapshot(), [settings])
  return useSyncExternalStore(subscribe, snapshot)
}

/** Edit the active profile's prompt mode and its manual trigger. */
export function PluginSettings({ useSettingsForm, settings, ...props }: Props & Partial<SettingsFormFace>) {
  const useCurrentForm = useSettingsForm ?? (() => settings)
  const form = useCurrentForm(value => value)
  const [binding, setBinding] = useState({ form, generation: 0 })
  if (binding.form !== form) {
    setBinding({ form, generation: binding.generation + 1 })
  }
  return <SettingsEditor key={binding.generation} settings={form} {...props} />
}

function SettingsEditor({ settings, t, ...clearState }: Props) {
  const id = useId()
  const source = useConfigForm(settings)
  const live = source?.value
  const mode = live?.mode ?? 'manual'
  const accepted: Draft = {
    mode,
    resumeMode: mode === 'off' ? live?.resumeMode ?? 'manual' : mode,
    manualTriggerPhrase: live?.manualTriggerPhrase ?? DEFAULT_MANUAL_TRIGGER_PHRASE,
    revision: source?.revision,
  }
  const [draft, setDraft] = useState<Draft>()
  const [invalidPaste, setInvalidPaste] = useState(false)
  const [message, setMessage] = useState<IuiKey>()
  const saving = useRef(false)
  const value = draft ?? accepted
  const paused = value.mode === 'off'
  const issue = invalidPaste ? 'line' : phraseIssue(value.manualTriggerPhrase)
  const ready = source?.status === 'ready' && source.writable === true
  const disabled = message === 'settingsSaving' || !ready

  function edit(patch: Partial<Editable>): void {
    setDraft(current => ({ ...(current ?? accepted), ...patch }))
    setMessage(undefined)
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!draft || issue || saving.current || !settings || !ready) return
    saving.current = true
    setMessage('settingsSaving')
    try {
      const saved = await settings.mutate([
        { op: 'set', path: ['mode'], value: draft.mode },
        { op: 'set', path: ['resumeMode'], value: draft.resumeMode },
        { op: 'set', path: ['manualTriggerPhrase'], value: draft.manualTriggerPhrase.trim() },
      ], draft.revision)
      if (saved) setDraft(undefined)
      setMessage(saved ? 'settingsSaved' : 'settingsSaveFailed')
    } catch {
      setMessage('settingsSaveFailed')
    } finally {
      saving.current = false
    }
  }

  return <div className="iui-settings">
    <form className="iui-settings-form" onSubmit={event => { void save(event) }}>
      <div className="iui-settings-row">
        <strong>{t('settingsActiveMode')}</strong>
        <Tag tone={mode === 'auto' ? 'info' : 'neutral'}>{t(modeLabel[mode])}</Tag>
      </div>
      <div className="iui-settings-row">
        <div><strong>{t('settingsAuto')}</strong><p id={id + '-auto'}>{t('settingsAutoHelp')}</p></div>
        <Switch label={t('settingsAuto')} describedBy={id + '-auto'} checked={!paused && value.mode === 'auto'}
          disabled={disabled || paused} onChange={checked => {
            const next = checked ? 'auto' : 'manual'
            edit({ mode: next, resumeMode: next })
          }} />
      </div>
      <div className="iui-settings-row">
        <div><strong>{t('settingsPause')}</strong><p id={id + '-pause'}>{t('settingsPauseHelp')}</p></div>
        <Switch label={t('settingsPause')} describedBy={id + '-pause'} checked={paused} disabled={disabled}
          onChange={checked => edit({ mode: checked ? 'off' : value.resumeMode })} />
      </div>
      <div className="iui-settings-phrase">
        <label htmlFor={id + '-phrase'}>{t('settingsPhrase')}</label>
        <div className="iui-settings-actions">
          <Input id={id + '-phrase'} value={value.manualTriggerPhrase} disabled={disabled} aria-invalid={Boolean(issue)}
            aria-describedby={id + '-phrase-help'} onChange={event => {
              setInvalidPaste(false)
              edit({ manualTriggerPhrase: event.currentTarget.value })
            }} onPaste={event => {
              if (phraseIssue(event.clipboardData.getData('text/plain')) === 'line') {
                event.preventDefault()
                setInvalidPaste(true)
              }
            }} />
          <Button variant="outline" disabled={disabled || (!invalidPaste && value.manualTriggerPhrase === DEFAULT_MANUAL_TRIGGER_PHRASE)}
            onClick={() => {
              setInvalidPaste(false)
              edit({ manualTriggerPhrase: DEFAULT_MANUAL_TRIGGER_PHRASE })
            }}>{t('settingsDefault')}</Button>
        </div>
        <p id={id + '-phrase-help'} data-invalid={Boolean(issue)}>
          {t(issue === 'line' ? 'settingsPhraseLine' : issue === 'length' ? 'settingsPhraseLength' : 'settingsPhraseHelp')}
        </p>
      </div>
      <div className="iui-settings-actions">
        <Button type="submit" variant="primary" disabled={!draft || Boolean(issue) || disabled}>{t('settingsSave')}</Button>
        <Button disabled={(!draft && !invalidPaste) || disabled} onClick={() => {
          setDraft(undefined)
          setInvalidPaste(false)
          setMessage(undefined)
        }}>{t('settingsDiscard')}</Button>
        <span role="status">{message ? t(message) : source?.status === 'loading' ? t('settingsLoading')
          : !ready ? t('settingsUnavailable') : null}</span>
      </div>
    </form>
    <ClearOccurrenceStateRow {...clearState} t={t} />
  </div>
}
