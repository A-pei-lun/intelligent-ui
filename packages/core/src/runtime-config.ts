/** Defaults and limits shared by the Host schema and the browser. */
export const CONFIG_ID = 'intelligent-ui'
export const DEFAULT_MANUAL_TRIGGER_PHRASE = '请用交互视图'
export const INTELLIGENT_UI_MODES = ['off', 'manual', 'auto'] as const
export type IntelligentUiMode = (typeof INTELLIGENT_UI_MODES)[number]

export interface ResolvedConfig {
  readonly mode: IntelligentUiMode
  readonly manualTriggerPhrase: string
}

export const STREAM_UPDATE_DEFAULT = 100
export const STREAM_UPDATE_MIN = 16
export const STREAM_UPDATE_MAX = 1_000

export const PERSISTENCE_LIMITS = {
  maxEntries: { min: 1, max: 100, default: 100 },
  maxBytes: { min: 65_536, max: 5_242_880, default: 5_242_880 },
  ttlDays: { min: 1, max: 30, default: 30 },
  persistenceTimeoutMs: { min: 250, max: 10_000, default: 3000 },
} as const

export type PersistencePolicy = { readonly [K in keyof typeof PERSISTENCE_LIMITS]: number }

export interface RuntimeConfig {
  mode: IntelligentUiMode
  resumeMode: Exclude<IntelligentUiMode, 'off'>
  manualTriggerPhrase: string
  streamUpdateMs: number
  persistence: PersistencePolicy
}

export function phraseIssue(value: unknown): 'line' | 'length' | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return 'line'
  const length = value.trim().length
  if (length === 0 || length > 120) return 'length'
}
