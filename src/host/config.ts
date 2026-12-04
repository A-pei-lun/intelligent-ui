import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_MANUAL_TRIGGER_PHRASE, INTELLIGENT_UI_MODES, PERSISTENCE_LIMITS,
  STREAM_UPDATE_DEFAULT, STREAM_UPDATE_MIN, STREAM_UPDATE_MAX, phraseIssue, type IntelligentUiMode,
} from '../runtime-config.ts'
export { DEFAULT_MANUAL_TRIGGER_PHRASE, INTELLIGENT_UI_MODES, type IntelligentUiMode } from '../runtime-config.ts'

function policyField({ min, max, default: initial }: typeof PERSISTENCE_LIMITS[keyof typeof PERSISTENCE_LIMITS]) {
  return z.number().step(1).min(min).max(max).default(initial)
}
const persistenceFields = {
  maxEntries: policyField(PERSISTENCE_LIMITS.maxEntries),
  maxBytes: policyField(PERSISTENCE_LIMITS.maxBytes),
  ttlDays: policyField(PERSISTENCE_LIMITS.ttlDays),
  persistenceTimeoutMs: policyField(PERSISTENCE_LIMITS.persistenceTimeoutMs),
}

/** Native Schemastery config with Loader-owned live references. */
export const Config = z.object({
  mode: z.union([...INTELLIGENT_UI_MODES]).default('manual').volatile(),
  resumeMode: z.union(['manual', 'auto'] as const).default('manual').volatile(),
  manualTriggerPhrase: z.string().default(DEFAULT_MANUAL_TRIGGER_PHRASE).volatile(),
  streamUpdateMs: z.number().step(1).min(STREAM_UPDATE_MIN).max(STREAM_UPDATE_MAX).default(STREAM_UPDATE_DEFAULT).volatile(),
  persistence: z.object(persistenceFields).default({}).volatile(),
}).default({})

/** The live config passed into the running Cordis plugin. */
export type LiveConfig = ReturnType<typeof Config>

/** A snapshot of the fields that affect Host prompt text. */
export interface ResolvedConfig {
  readonly mode: IntelligentUiMode
  readonly manualTriggerPhrase: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Check the raw values that Schemastery would otherwise treat as missing, then
// delegate to its validator so Loader retains its native volatile references.
const standard = Config['~standard']
Object.defineProperty(Config, '~standard', {
  value: {
    ...standard,
    validate(input: unknown) {
      if (input === undefined) return standard.validate(input)
      if (!isRecord(input)) return { issues: [{ message: 'Intelligent UI config must be an object' }] }
      if (input.mode !== undefined && !INTELLIGENT_UI_MODES.some(mode => mode === input.mode)) {
        return { issues: [{ path: ['mode'], message: "mode must be 'off', 'manual', or 'auto'" }] }
      }
      if (input.resumeMode !== undefined && input.resumeMode !== 'manual' && input.resumeMode !== 'auto') {
        return { issues: [{ path: ['resumeMode'], message: "resumeMode must be 'manual' or 'auto'" }] }
      }
      if (input.streamUpdateMs === null) {
        return { issues: [{ path: ['streamUpdateMs'], message: 'streamUpdateMs must be an integer' }] }
      }
      if (input.persistence !== undefined) {
        if (!isRecord(input.persistence)) {
          return { issues: [{ path: ['persistence'], message: 'persistence must be an object' }] }
        }
        const persistence = input.persistence
        const nullField = Object.keys(persistenceFields).find(key => persistence[key] === null)
        if (nullField !== undefined) {
          return { issues: [{ path: ['persistence', nullField], message: nullField + ' must be an integer' }] }
        }
      }

      const phrase = input.manualTriggerPhrase
      if (phrase === undefined) return standard.validate(input)
      const issue = phraseIssue(phrase)
      if (typeof phrase !== 'string' || issue === 'line') {
        return { issues: [{ path: ['manualTriggerPhrase'], message: 'manualTriggerPhrase must be a single line without control characters' }] }
      }
      if (issue === 'length') {
        return { issues: [{ path: ['manualTriggerPhrase'], message: 'manualTriggerPhrase must be 1..120 characters after trimming' }] }
      }
      return standard.validate({ ...input, manualTriggerPhrase: phrase.trim() })
    },
  },
})
